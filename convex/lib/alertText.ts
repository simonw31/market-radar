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
  fit: string
  fitReason: string
  firstSeenAt: number
  publishedAt?: number
}

const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value)
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count > 1 ? many : one}`
const lower = (value: string) => (/^\p{Lu}\p{Ll}/u.test(value) ? value.charAt(0).toLowerCase() + value.slice(1) : value)

export const webUrl = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : undefined)

export function ageLabel(offer: Pick<AlertOffer, 'publishedAt' | 'firstSeenAt'>, now: number) {
  const days = Math.max(0, daysBetween(offer.publishedAt ?? offer.firstSeenAt, now))
  const verb = offer.publishedAt ? 'parue' : 'repérée'
  if (days === 0) return `${verb} aujourd’hui`
  if (days === 1) return `${verb} hier`
  return days < 60 ? `${verb} il y a ${days} jours` : `${verb} il y a ${Math.round(days / 30)} mois`
}

const fitLabel = (offer: AlertOffer) =>
  offer.fit === 'colle' ? `Colle à tes dates : ${lower(offer.fitReason)}` : `Dates à vérifier : ${lower(offer.fitReason)}`

const line = (offer: AlertOffer) =>
  `• ${offer.priority === 'P1' ? 'P1, ' : ''}${cut(offer.company, 40)} : ${cut(offer.title, 80)} (${offer.contractKind}, ${cut(offer.location, 30)}, ${offer.fit === 'colle' ? 'dates OK' : 'dates à vérifier'})`

const byPriority = (a: AlertOffer, b: AlertOffer) =>
  a.priority.localeCompare(b.priority) || Number(b.fit === 'colle') - Number(a.fit === 'colle') || (b.publishedAt ?? b.firstSeenAt) - (a.publishedAt ?? a.firstSeenAt)

export const sortOffers = <T extends AlertOffer>(offers: T[]) => [...offers].sort(byPriority)

const links = (offers: AlertOffer[]) =>
  offers
    .filter((offer) => webUrl(offer.url))
    .slice(0, 3)
    .map((offer) => ({ label: cut(offer.company, 30), url: offer.url }))

/** One offer, alone. */
export function offerText(offer: AlertOffer, now: number) {
  return {
    title: cut(`${offer.priority === 'P1' ? 'P1 · ' : ''}${offer.company} · ${offer.title}`, 160),
    body: [`${offer.contractKind} · ${cut(offer.location, 80)}`, fitLabel(offer), ageLabel(offer, now)].map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('\n'),
    url: webUrl(offer.url),
    links: [],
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

/** Sources back (or new): how many offers, the compatible P1 first. `compatible` = new ones that fit. */
export function returnText(sources: Array<{ name: string; count: number; compatible: number }>, sorted: AlertOffer[]) {
  const p1 = sorted.filter((offer) => offer.priority === 'P1').length
  const total = sources.reduce((sum, source) => sum + source.count, 0)
  const names = sources.map((source) => source.name)
  return {
    title: cut(
      names.length <= 3
        ? `${names.join(', ')} : ${plural(total, 'offre')}, ${p1} P1 ${p1 > 1 ? 'compatibles' : 'compatible'}`
        : `${names.length} sources de retour : ${plural(total, 'offre')}, ${p1} P1`,
      160,
    ),
    body: [
      ...list(sorted.filter((offer) => offer.priority === 'P1')),
      ...sources.slice(0, 12).map((source) => `${source.name} : ${plural(source.count, 'offre')}, dont ${plural(source.compatible, 'nouvelle compatible', 'nouvelles compatibles')}`),
    ].join('\n'),
    url: undefined,
    links: links(sorted),
  }
}

/** Alerts have just been turned on. */
export function activationText(counts: { a_trier: number; hors_dates: number }, sorted: AlertOffer[]) {
  const p1 = sorted.length
  return {
    title: `Alertes activées : ${plural(counts.a_trier, 'offre')} à trier, dont ${p1} P1`,
    body: [...list(sorted), `${plural(counts.hors_dates, 'offre')} hors de tes dates, sans alerte.`].join('\n'),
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
