import { daysBetween, parisTime } from './clock'

// Words of the alerts. The phone text goes through ntfy, a third party: it only
// ever holds what the job ad already says in public.

export type AlertOffer = {
  company: string
  title: string
  contractKind: string
  location: string
  url: string
  priority: string
  score: number
  fit: string
  fitReason: string
  firstSeenAt: number
  publishedAt?: number
  rank: number
}

const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value)
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count > 1 ? many : one}`
const lower = (value: string) => (/^\p{Lu}\p{Ll}/u.test(value) ? value.charAt(0).toLowerCase() + value.slice(1) : value)

export const webUrl = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : undefined)

export function ageLabel(offer: Pick<AlertOffer, 'publishedAt' | 'firstSeenAt'>, now: number) {
  const from = offer.publishedAt ?? offer.firstSeenAt
  const days = Math.max(0, daysBetween(from, now))
  const verb = offer.publishedAt ? 'parue' : 'repérée'
  // Most sites only give the day.
  if (days === 0 && from % 3_600_000) {
    const minutes = Math.max(1, Math.round((now - from) / 60_000))
    return `${verb} il y a ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}`
  }
  if (days === 0) return `${verb} aujourd’hui`
  if (days === 1) return `${verb} hier`
  return days < 60 ? `${verb} il y a ${days} jours` : `${verb} il y a ${Math.round(days / 30)} mois`
}

const fitLabel = (offer: AlertOffer) =>
  `${offer.fit === 'colle' ? 'Colle à tes dates' : offer.fit === 'ne_colle_pas' ? 'Hors de tes dates' : 'Dates à vérifier'} : ${lower(offer.fitReason)}`

const line = (offer: AlertOffer) =>
  `• ${offer.priority === 'P1' ? 'P1, ' : ''}${cut(offer.company, 40)} : ${cut(offer.title, 80)} (${offer.contractKind}, ${cut(offer.location, 30)}, ${offer.fit === 'colle' ? 'dates OK' : offer.fit === 'ne_colle_pas' ? 'hors dates' : 'dates à vérifier'})`

/** Same order as the list to sort. */
export const sortOffers = <T extends AlertOffer>(offers: T[]) => [...offers].sort((a, b) => b.rank - a.rank)

const links = (offers: AlertOffer[]) =>
  offers
    .filter((offer) => webUrl(offer.url))
    .slice(0, 3)
    .map((offer) => ({ label: cut(offer.company, 30), url: offer.url }))

const adLink = (url: string) => (webUrl(url) ? [{ label: 'Annonce', url }] : [])

/** One offer, alone. Out of the dates, the text says so first. */
export function offerText(offer: AlertOffer, now: number) {
  const about = `${offer.contractKind} · ${cut(offer.location, 80)}`
  const lines = offer.fit === 'ne_colle_pas' ? [fitLabel(offer), about] : [about, fitLabel(offer)]
  return {
    title: cut(`${offer.company} · ${offer.title}`, 160),
    body: [...lines, `${ageLabel(offer, now)}, score ${Math.round(offer.score)}`].map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('\n'),
    url: webUrl(offer.url),
    // Always there: it works even when the page of the server cannot be reached.
    links: adLink(offer.url),
  }
}

function list(offers: AlertOffer[], max = 8) {
  const shown = offers.slice(0, max).map(line)
  const rest = offers.length - shown.length
  return rest > 0 ? [...shown, `et ${plural(rest, 'autre')}`] : shown
}

export function digestText(sorted: AlertOffer[]) {
  const p1 = sorted.filter((offer) => offer.priority === 'P1').length
  return {
    title: `${plural(sorted.length, 'nouvelle offre', 'nouvelles offres')}${p1 ? `, dont ${p1} P1` : ''}`,
    body: list(sorted).join('\n'),
    url: undefined,
    links: links(sorted),
  }
}

/** Sources back (or new): how many offers, and the new ones above the threshold. */
export function returnText(sources: Array<{ name: string; count: number; wanted: number }>, sorted: AlertOffer[]) {
  const wanted = `${sorted.length} à regarder`
  const total = sources.reduce((sum, source) => sum + source.count, 0)
  const names = sources.map((source) => source.name)
  return {
    title: cut(
      names.length <= 3
        ? `${names.join(', ')} : ${plural(total, 'offre')}, ${wanted}`
        : `${names.length} sources de retour : ${plural(total, 'offre')}, ${wanted}`,
      160,
    ),
    body: [
      ...list(sorted),
      ...sources.slice(0, 12).map((source) => `${source.name} : ${plural(source.count, 'offre')}, dont ${plural(source.wanted, 'nouvelle')} à regarder`),
    ].join('\n'),
    url: undefined,
    links: links(sorted),
  }
}

/** Alerts have just been turned on. */
export function activationText(counts: { a_trier: number; hors_dates: number }, sorted: AlertOffer[]) {
  const above = sorted.length
  return {
    title: `Alertes activées : ${plural(counts.a_trier, 'offre')} à trier, dont ${above} au-dessus de ton seuil`,
    body: [...list(sorted), `${plural(counts.hors_dates, 'offre')} hors de tes dates, à part.`].join('\n'),
    url: undefined,
    links: links(sorted),
  }
}

export function healthText(problems: Array<{ name: string; since: number; empty: boolean }>) {
  const day = (at: number) => parisTime(at).day.split('-').reverse().slice(0, 2).join('/')
  return {
    title: problems.length === 1 ? `Source muette : ${problems[0]?.name}` : `${problems.length} sources muettes`,
    body: problems
      .slice(0, 20)
      .map((problem) => `• ${problem.name} : ${problem.empty ? 'aucune offre' : 'en erreur'} depuis le ${day(problem.since)}`)
      .join('\n'),
    url: undefined,
    links: [],
  }
}

type Prepared = { company: string; title: string; url: string }

/** The Mac has finished what the phone asked for. Nothing was sent to the company. */
export function readyText(offer: Prepared) {
  return { title: 'CV et lettre prêts', body: cut(`${offer.company}, ${offer.title}. À relire sur ton Mac.`, 300), url: undefined, links: adLink(offer.url) }
}

/** What went wrong is said on the Mac and on the page, never through ntfy. */
export function failedText(offer: Prepared, message: string | undefined) {
  const about = cut(`${offer.company}, ${offer.title}.`, 260)
  const text = { title: 'La préparation a échoué', url: undefined, links: adLink(offer.url) }
  return { text: { ...text, body: message ? `${about} ${message}` : about }, phone: { body: `${about} Ouvre la fiche pour réessayer.` } }
}

const REPLY_LABELS: Record<string, string> = {
  test: 'Test à passer',
  entretien: 'Proposition d’entretien',
  offre: 'Offre d’embauche',
  refus: 'Réponse négative',
}

/** Shown on the Mac only: the phone gets a neutral sentence. */
export function replyText(reply: { company: string; jobTitle: string; category: string }) {
  return { title: cut(`${REPLY_LABELS[reply.category] ?? 'Réponse'} · ${reply.company}`, 160), body: cut(reply.jobTitle, 160), url: undefined, links: [] }
}
