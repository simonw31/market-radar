import { createHash, randomBytes } from 'node:crypto'

// Notifications on the phone through ntfy (https://ntfy.sh or self-hosted). Whoever runs the
// server and whoever knows the topic can read them: callers only pass what job ads say in public.

export type PhoneAlert = {
  id: string
  kind: string
  title: string
  body: string
  url?: string
  urgent: boolean
  links: Array<{ label: string; url: string }>
}

const TAGS: Record<string, string> = { offre: 'briefcase', groupe: 'briefcase', resume: 'inbox_tray', sante: 'warning', reponse: 'envelope', prete: 'white_check_mark', preparation_erreur: 'warning' }
/** ntfy turns longer messages into attachments. */
const MAX_BYTES = 3_800

const configuration = () => ({ url: process.env.NTFY_URL?.trim() ?? '', topic: process.env.NTFY_TOPIC?.trim() ?? '' })

export function phoneConfigured() {
  const { url, topic } = configuration()
  return Boolean(url && topic)
}

function shorten(text: string) {
  const bytes = Buffer.from(text)
  if (bytes.length <= MAX_BYTES) return text
  return `${bytes.subarray(0, MAX_BYTES).toString().replace(/\uFFFD+$/, '')}…`
}

/** Where the phone reaches the web app. Empty or wrong: the alert opens the job ad. */
export function phoneBase(value = process.env.PHONE_BASE_URL) {
  const text = value?.trim()
  if (!text) return undefined
  if (/^https?:\/\//i.test(text) && URL.canParse(text)) return text.replace(/\/+$/, '')
  console.warn('PHONE_BASE_URL doit commencer par http:// ou https:// : les alertes ouvriront l’annonce')
  return undefined
}

/** 192 random bits. Only the fingerprint goes to the database. */
export function drawToken() {
  const token = randomBytes(24).toString('base64url')
  return { token, hash: createHash('sha256').update(token).digest('hex') }
}

export function phonePayload(alert: PhoneAlert, topic: string) {
  return {
    topic,
    title: alert.title,
    message: shorten(alert.body),
    priority: alert.urgent ? 4 : 3,
    tags: [TAGS[alert.kind] ?? 'bell'],
    ...(alert.url ? { click: alert.url } : {}),
    ...(alert.links.length ? { actions: alert.links.slice(0, 3).map(({ label, url }) => ({ action: 'view', label, url })) } : {}),
    // Sent twice after a cut (ntfy got it, we did not get the answer), it shows only once.
    sequence_id: alert.id,
  }
}

export async function pushToPhone(alert: PhoneAlert) {
  const { url, topic } = configuration()
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(phonePayload(alert, topic)),
    signal: AbortSignal.timeout(15_000),
  })
  // The topic works like a password: never in an error message.
  if (!response.ok) throw new Error(`ntfy a répondu HTTP ${response.status}`)
}
