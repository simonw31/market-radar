// Shared HTTP manners for the connectors: spacing per host, retries, Retry-After,
// a cooldown when a site turns robots away, and errors that say what happened.
// No proxy, no disguise, no challenge solving: a refusal is respected and reported.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Longest Retry-After honoured inside a run; beyond that the host is paused and the run fails. */
const MAX_INLINE_WAIT = 60_000
/** A bot challenge will not clear within minutes: leave the host alone for a while. */
const CHALLENGE_COOLDOWN = 6 * 3_600_000
const RATE_LIMIT_COOLDOWN = 15 * 60_000

type HostState = { nextSlot: number; pausedUntil: number; reason: string }
const hosts = new Map<string, HostState>()

function hostState(url: string) {
  const { host } = new URL(url)
  let state = hosts.get(host)
  if (!state) {
    state = { nextSlot: 0, pausedUntil: 0, reason: '' }
    hosts.set(host, state)
  }
  return state
}

const clock = (time: number) =>
  new Date(time).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

/** Errors that no retry inside the same run can fix. */
export class SourceError extends Error {
  constructor(
    message: string,
    /** The site asked to be left alone until then. */
    readonly retryAt?: number,
  ) {
    super(message)
  }
}

export class HttpStatusError extends SourceError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export type PageRequest = {
  label: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  attempts?: number
  /** Minimum delay between two request starts on the same host. */
  spacingMs?: number
}

function retryAfterMs(value: string | null) {
  if (!value) return undefined
  const seconds = Number(value)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined
}

function describe(error: unknown, timeoutMs: number) {
  if (!(error instanceof Error)) return String(error)
  if (error.name === 'TimeoutError') return `pas de réponse en ${Math.round(timeoutMs / 1000)} s`
  const cause = error.cause as { code?: string; message?: string } | undefined
  const detail = cause?.code ?? cause?.message
  return detail ? `connexion impossible (${detail})` : error.message
}

export async function fetchText(url: string, request: PageRequest): Promise<string> {
  const { label, timeoutMs = 30_000, attempts = 3, spacingMs = 0 } = request
  const state = hostState(url)
  for (let attempt = 1; ; attempt += 1) {
    if (state.pausedUntil > Date.now()) {
      throw new SourceError(`${label} : ${state.reason}, prochain essai après le ${clock(state.pausedUntil)}`, state.pausedUntil)
    }
    const start = Math.max(Date.now(), state.nextSlot)
    state.nextSlot = start + spacingMs
    if (start > Date.now()) await wait(start - Date.now())

    let failure: string
    let status = 0
    try {
      const response = await fetch(url, {
        method: request.method,
        body: request.body,
        headers: { 'user-agent': 'Mozilla/5.0 MarketRadar/1.0', ...request.headers },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (response.ok) return await response.text()
      status = response.status
      failure = `réponse HTTP ${status}`
      if (response.headers.get('cf-mitigated') === 'challenge') {
        state.pausedUntil = Date.now() + CHALLENGE_COOLDOWN
        state.reason = `le site refuse les robots (contrôle anti-robot, HTTP ${status})`
        throw new SourceError(`${label} : ${state.reason}, prochain essai après le ${clock(state.pausedUntil)}`, state.pausedUntil)
      }
      if (status === 429) {
        const asked = retryAfterMs(response.headers.get('retry-after'))
        const delay = asked ?? 5_000 * attempt
        if (attempt >= attempts || delay > MAX_INLINE_WAIT) {
          state.pausedUntil = Date.now() + Math.max(asked ?? 0, RATE_LIMIT_COOLDOWN)
          state.reason = 'trop de requêtes (HTTP 429)'
          throw new SourceError(`${label} : ${state.reason}, prochain essai après le ${clock(state.pausedUntil)}`, state.pausedUntil)
        }
        state.nextSlot = Math.max(state.nextSlot, Date.now() + delay)
        continue
      }
    } catch (error) {
      if (error instanceof SourceError) throw error
      failure = describe(error, timeoutMs)
    }
    // Network errors, timeouts, 5xx and stray redirects (302 without a target) may pass on a retry.
    const retryable = status === 0 || status === 408 || status >= 500 || (status >= 300 && status < 400)
    if (!retryable || attempt >= attempts) {
      throw new HttpStatusError(status, `${label} : ${failure} (${new URL(url).host})`)
    }
    await wait(2_000 * attempt)
  }
}

export async function fetchJson<T>(url: string, request: PageRequest): Promise<T> {
  const text = await fetchText(url, {
    ...request,
    headers: { accept: 'application/json', ...request.headers },
  })
  try {
    return JSON.parse(text) as T
  } catch {
    throw new SourceError(`${request.label} : réponse illisible, JSON attendu (${new URL(url).host})`)
  }
}

// Offer pages hardly change once published. The worker is a long-lived process: keeping what was
// read makes every later run fetch the new offers only.
const DETAIL_TTL = 3 * 24 * 3_600_000
const details = new Map<string, { expires: number; value: unknown }>()

export async function cachedDetail<T>(key: string, load: () => Promise<T>, ttl = DETAIL_TTL): Promise<T> {
  const now = Date.now()
  const known = details.get(key)
  if (known && known.expires > now) return known.value as T
  const value = await load()
  if (details.size > 5_000) {
    for (const [entry, { expires }] of details) if (expires <= now) details.delete(entry)
  }
  details.set(key, { expires: now + ttl, value })
  return value
}

/** Some sites close over the holidays and answer 200 with a notice: that is not "0 offers". */
export function assertNotSuspended(label: string, html: string) {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|\s+/g, ' ')
  const notice =
    /<title>\s*Page d['’]attente/i.test(html) ||
    /fermeture temporaire du site|site[^.]{0,60}(?:est|sera) temporairement (?:fermé|suspendu|indisponible)|site (?:en maintenance|suspendu)/i.test(text)
  if (!notice) return
  const period = text.match(/\bdu \d{1,2}(?:er)?(?: \p{L}+)?(?: \d{4})? au \d{1,2}(?:er)? \p{L}+(?: \d{4})?(?: inclus)?/iu)?.[0]
  throw new SourceError(`${label} : site suspendu${period ? ` ${period}` : ''}`)
}

const lastCounts = new Map<string, number>()
const USUALLY_BUSY = 12

/**
 * Refuses an empty collection that nothing explains, so that it never passes for a success
 * (finishRun would also deactivate every offer of the source).
 * `listed` is the number of French offers the site returned before our filters: with listed > 0,
 * zero matching offers is a real answer, unless the source had plenty on the previous run.
 */
export function assertCollected(sourceKey: string, label: string, kept: number, listed = kept) {
  if (kept === 0) {
    if (listed === 0) {
      throw new SourceError(`${label} : aucune offre reçue du site, page ou API sans doute modifiée`)
    }
    const previous = lastCounts.get(sourceKey) ?? 0
    if (previous >= USUALLY_BUSY) {
      throw new SourceError(`${label} : 0 offre retenue sur ${listed} reçues, contre ${previous} au passage précédent`)
    }
  }
  lastCounts.set(sourceKey, kept)
}
