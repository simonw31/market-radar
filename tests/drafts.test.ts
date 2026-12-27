import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { simpleParser } from 'mailparser'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { composeDraft, depositDraft, draftUrl, PermanentError } from '../scripts/mail-draft'
import { database, DAY, MINUTE, MORNING, type Database } from './convex'
import { fakeMailbox } from './imap'

const PDF = Buffer.from('%PDF-1.7 exemple')
const draft = {
  to: 'recrutement@example.com',
  subject: 'Candidature : stage data',
  body: 'Bonjour,\n\nVoici ma candidature. À bientôt.',
  messageId: '<brouillon-1@market-radar.local>',
  attachments: [{ filename: 'CV été.pdf', url: 'https://example.com/cv' }],
}
const read = async () => PDF
const account = (port: number, pass = 'secret') => ({ host: '127.0.0.1', port, user: 'etudiant@example.com', pass })

describe('dépôt du brouillon', () => {
  it('écrit dans le dossier annoncé, avec la marque \\Draft, sans rien envoyer', async () => {
    const mailbox = await fakeMailbox()
    const ports: unknown[] = []
    const connect = net.Socket.prototype.connect
    const spy = mock.method(net.Socket.prototype, 'connect', function (this: net.Socket, ...args: unknown[]) {
      const [first] = args.flat() as Array<{ port?: unknown }>
      ports.push(typeof first === 'object' ? first?.port : first)
      return Reflect.apply(connect, this, args)
    })
    try {
      const { openUrl } = await depositDraft(draft, account(mailbox.port), { secure: false, read })
      assert.equal(openUrl, undefined)
      assert.equal(mailbox.messages.length, 1)
      const [message] = mailbox.messages
      assert.equal(message?.folder, '[Gmail]/Brouillons')
      assert.equal(message?.flags, '\\Draft')
      const parsed = await simpleParser(Buffer.from(message?.source ?? '', 'latin1'))
      assert.equal(parsed.subject, draft.subject)
      assert.equal(parsed.text?.trim(), draft.body)
      assert.equal([parsed.to].flat()[0]?.text, draft.to)
      assert.equal(parsed.from?.text, 'etudiant@example.com')
      assert.equal(parsed.attachments[0]?.filename, 'CV été.pdf')
      assert.deepEqual(parsed.attachments[0]?.content, PDF)

      // The only network connection is the one to the mailbox.
      assert.deepEqual([...new Set(ports.map(Number))], [mailbox.port])
      // The only command that writes is the deposit.
      const writing = mailbox.commands.filter((command) => /^(APPEND|SELECT|(UID )?(STORE|COPY|MOVE|EXPUNGE)|CREATE|DELETE|RENAME|EXPUNGE)\b/i.test(command))
      assert.deepEqual(writing.map((command) => command.split(' ')[0]), ['APPEND'])

      // The answer was lost, the worker tries again: still one draft.
      await depositDraft(draft, account(mailbox.port), { secure: false, read })
      assert.equal(mailbox.messages.length, 1)
    } finally {
      spy.mock.restore()
      await mailbox.close()
    }
  })

  it('n’a aucun chemin vers l’envoi d’un mail', () => {
    // Every file the deposit can reach, and what it imports from outside.
    const seen = new Set<string>()
    const packages = new Set<string>()
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
      assert.doesNotMatch(code, /smtp|createTransport|sendMail|\bimport\(|require\(/i, file)
      for (const [, name = ''] of code.matchAll(/from '([^']+)'/g)) {
        if (!name.startsWith('.')) packages.add(name)
        else visit([`${resolve(dirname(file), name)}.ts`, resolve(dirname(file), name)].find((path) => existsSync(path)) ?? name)
      }
    }
    visit(resolve('scripts/mail-draft.ts'))
    assert.deepEqual([...packages].sort(), ['imapflow', 'nodemailer/lib/mail-composer'])
    assert.doesNotMatch(readFileSync('convex/drafts.ts', 'utf8'), /sending|smtp/i)
    // The library that writes the message does not load its own sending code either.
    const library = new Set<string>()
    const follow = (file: string) => {
      if (library.has(file)) return
      library.add(file)
      for (const [, name = ''] of readFileSync(file, 'utf8').matchAll(/(?:from|import|require\()\s*['"](\.[^'"]+)['"]/g)) follow(resolve(dirname(file), name))
    }
    follow(fileURLToPath(import.meta.resolve('nodemailer/lib/mail-composer')))
    assert.ok(library.size > 5)
    assert.deepEqual([...library].filter((file) => /\/(smtp-[^/]*|sendmail[^/]*|ses-[^/]*|mailer|nodemailer\.js)(\/|$)/.test(file)), [])
  })

  it('dit pourquoi quand ce n’est pas possible', async () => {
    const mailbox = await fakeMailbox({ drafts: false })
    try {
      await assert.rejects(depositDraft(draft, account(mailbox.port), { secure: false, read }), PermanentError)
      await assert.rejects(depositDraft(draft, account(mailbox.port, 'faux'), { secure: false, read }), /mot de passe/)
      assert.equal(mailbox.messages.length, 0)
    } finally {
      await mailbox.close()
    }
    await assert.rejects(composeDraft(draft, 'a@example.com', async () => Buffer.from('<html>')), /pas un PDF/)
    await assert.rejects(composeDraft(draft, 'a@example.com', async () => Buffer.concat([PDF, Buffer.alloc(16 * 1024 * 1024)])), /trop lourdes/)
  })

  it('ouvre le bon brouillon dans Gmail', () => {
    assert.equal(
      draftUrl({ host: 'imap.gmail.com', user: 'etudiant@example.com' }, draft.messageId),
      'https://mail.google.com/mail/u/?authuser=etudiant%40example.com#search/in%3Adrafts%20rfc822msgid%3Abrouillon-1%40market-radar.local',
    )
  })
})

describe('file des brouillons', () => {
  let db: Database
  const at = (time: number) => mock.timers.setTime(time)
  const upload = (content = '%PDF-1.7') => db.run(async (ctx) => await ctx.storage.store(new Blob([content], { type: 'application/pdf' })))
  const files = () => db.run(async (ctx) => (await ctx.db.system.query('_storage').collect()).length)
  const create = (storageIds: Id<'_storage'>[], values = {}) =>
    db.mutation(api.pipeline.createDraft, {
      clientId: 'b-1', trackingClientId: 'mac-1', to: 'rh@example.com', subject: 'Candidature\r\nBcc: autre@example.com', body: 'Bonjour',
      attachments: storageIds.map((storageId, index) => ({ storageId, filename: `../doc${index}.pdf` })), ...values,
    })
  const status = () => db.query(api.pipeline.draft, { clientId: 'b-1' })
  const claim = () => db.mutation(api.drafts.claim, {})

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: MORNING })
    db = database()
  })
  afterEach(() => mock.timers.reset())

  it('dépose une fois, puis efface texte et PDF', async () => {
    const id = await create([await upload(), await upload()])
    assert.deepEqual(await status(), { status: 'en_attente', error: null, openUrl: null })
    // The Mac sends it again with new copies: nothing is duplicated nor left behind.
    assert.equal(await create([await upload()]), id)
    assert.equal(await files(), 2)
    const task = await claim()
    assert.equal(task?.subject, 'Candidature Bcc: autre@example.com')
    assert.equal(task?.attachments[0]?.filename, '..-doc0.pdf')
    assert.equal(await claim(), null)
    await db.mutation(api.drafts.done, { id, openUrl: 'https://mail.google.com/x' })
    assert.deepEqual(await status(), { status: 'pret', error: null, openUrl: 'https://mail.google.com/x' })
    assert.equal(await files(), 0)
    assert.equal(await db.run(async (ctx) => (await ctx.db.get(id))?.body), '')
    assert.equal(await create([await upload()]), id)
    assert.equal(await files(), 0)
    assert.equal(await claim(), null)
  })

  it('réessaie, puis abandonne', async () => {
    const id = await create([await upload()])
    let time = MORNING
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const task = await claim()
      assert.ok(task, `essai ${attempt + 1}`)
      await db.mutation(api.drafts.failed, { id, error: 'coupure', final: false })
      at((time += 181 * MINUTE))
    }
    assert.deepEqual(await status(), { status: 'erreur', error: 'coupure', openUrl: null })
    assert.equal(await files(), 0)
    // The person tries again from the Mac.
    assert.equal(await create([await upload()]), id)
    assert.equal((await status()).status, 'en_attente')
  })

  it('reprend un dépôt interrompu', async () => {
    await create([])
    const first = await claim()
    at(MORNING + 6 * MINUTE)
    assert.equal((await claim())?.messageId, first?.messageId)
  })

  it('nettoie après 7 jours', async () => {
    await create([await upload()])
    at(MORNING + 6 * DAY)
    assert.equal(await db.mutation(api.drafts.clean, {}), 0)
    at(MORNING + 8 * DAY)
    assert.equal(await db.mutation(api.drafts.clean, {}), 1)
    assert.equal(await files(), 0)
    assert.equal((await status()).status, 'erreur')
  })

  it('refuse une adresse fausse, trop de fichiers ou des fichiers trop lourds', async () => {
    await assert.rejects(create([], { to: 'pas une adresse' }), /invalide/)
    const small = await upload()
    await assert.rejects(create([small, small, small, small, small, small]), /5 pièces/)
    const heavy = await upload('%PDF-'.padEnd(16 * 1024 * 1024, 'x'))
    await assert.rejects(create([heavy]), /trop lourdes/)
    await create([], { to: '' })
    assert.equal((await db.query(api.pipeline.draft, { clientId: 'inconnu' })).status, 'erreur')
  })

  it('garde un PDF qui sert encore à une candidature', async () => {
    const file = await upload()
    await db.mutation(api.candidates.attachFile, { email: 'etudiant@example.com', storageId: file, name: 'cv.pdf', size: 8 })
    const id = await create([file])
    await db.mutation(api.drafts.done, { id })
    assert.equal(await files(), 1)
  })
})
