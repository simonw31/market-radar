import { ImapFlow } from 'imapflow'
import MailComposer from 'nodemailer/lib/mail-composer'
import { download } from './download'

// Writes ONE message in the drafts folder of the mailbox, over IMAP, on its own connection (the
// inbox watcher keeps reading only). This file has no way to send an email: it knows neither the
// SMTP settings nor the code that uses them, and tests/drafts.test.ts checks that it stays so.

export type Draft = {
  to: string
  subject: string
  body: string
  messageId: string
  attachments: Array<{ filename: string; url: string | null }>
}
type Account = { host: string; port: number; user: string; pass: string }

/** Trying again would not help. */
export class PermanentError extends Error {}

const MAX_TOTAL_BYTES = 15 * 1024 * 1024

export async function composeDraft(draft: Draft, from: string, read = download) {
  const attachments = []
  let total = 0
  for (const { filename, url } of draft.attachments) {
    if (!url) throw new PermanentError(`Pièce jointe introuvable : ${filename}`)
    const content = await read(url)
    total += content.length
    if (total > MAX_TOTAL_BYTES) throw new PermanentError('Pièces jointes trop lourdes : 15 Mo au plus en tout')
    if (content.subarray(0, 5).toString('latin1') !== '%PDF-') throw new PermanentError(`Ce fichier n’est pas un PDF : ${filename}`)
    attachments.push({ filename, content, contentType: 'application/pdf' })
  }
  return await new MailComposer({
    from,
    ...(draft.to ? { to: draft.to } : {}),
    subject: draft.subject,
    text: draft.body,
    messageId: draft.messageId,
    attachments,
    // Nothing in the message may make the composer read a file or a URL by itself.
    disableFileAccess: true,
    disableUrlAccess: true,
  })
    .compile()
    .build()
}

/** Gmail finds this exact draft from its identifier. Other mailboxes have no web address we know. */
export function draftUrl({ host, user }: Pick<Account, 'host' | 'user'>, messageId: string) {
  if (!/(?:^|\.)(?:gmail|googlemail|google)\.com$/.test(host)) return undefined
  const search = encodeURIComponent(`in:drafts rfc822msgid:${messageId.replace(/[<>]/g, '')}`)
  return `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(user)}#search/${search}`
}

export async function depositDraft(draft: Draft, account: Account, options: { secure?: boolean; read?: typeof download } = {}) {
  const { host, port, user, pass } = account
  if (!host || !user || !pass) throw new PermanentError('Aucune messagerie configurée sur le serveur (IMAP)')
  const source = await composeDraft(draft, user, options.read)
  const secure = options.secure ?? true
  const imap = new ImapFlow({ host, port, secure, ...(secure ? {} : { doSTARTTLS: false }), auth: { user, pass }, logger: false })
  // Without a listener, a connection lost between two commands would stop the worker.
  imap.on('error', () => {})
  try {
    await imap.connect()
  } catch (error) {
    if ((error as { authenticationFailed?: boolean }).authenticationFailed) throw new PermanentError('La messagerie refuse la connexion : mot de passe d’application à vérifier')
    throw error
  }
  try {
    const folder = (await imap.list()).find((box) => box.specialUse === '\\Drafts')
    if (!folder) throw new PermanentError('La messagerie n’annonce aucun dossier de brouillons')
    const box = await imap.mailboxOpen(folder.path, { readOnly: true })
    // Already written by an attempt whose answer was lost?
    const known = box.exists ? await imap.search({ header: { 'message-id': draft.messageId } }, { uid: true }) : []
    if (!known || !known.length) {
      if (!(await imap.append(folder.path, source, ['\\Draft'], new Date()))) throw new Error('La messagerie a refusé le brouillon')
    }
  } finally {
    await imap.logout().catch(() => {})
  }
  return { openUrl: draftUrl(account, draft.messageId) }
}
