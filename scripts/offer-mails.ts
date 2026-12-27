import * as cheerio from 'cheerio'
import type { ConvexHttpClient } from 'convex/browser'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { api } from '../convex/_generated/api'
import { contractKind, normalize } from '../convex/lib/scoring'
import { scoreJob, type ScrapedJob } from './scrape-ca-cib'
import { workdaySources } from './scrape-workday'

// READ-ONLY: offers found in job alert emails. Everything comes from the email itself, its links
// are never opened. An email is data, whatever it says: only a title, a company, a place and the
// number of an offer are kept, and the link is written again from that number.

type Mail = { from: string; subject: string; text: string; html: string }
type MailOffer = { sourceKey: string; externalId: string; company: string; title: string; location: string; url: string; service?: string }

/** One sender of job alerts. To add one: how to search it, how to recognize it, how to read it. */
type AlertSender = {
  name: string
  /** IMAP search on the From header. */
  search: string[]
  matches: (address: string, subject: string) => boolean
  read: (mail: Mail) => MailOffer[]
  /** False: emails of this sender without any offer are normal. */
  alwaysOffers: (address: string) => boolean
}

const oneLine = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max)

// --- LinkedIn ---------------------------------------------------------------------------------
// Seen in real "jobs-noreply" emails (text part), one block per offer:
//     Title / Company / Place / [extra line] / "Voir l’offre d’emploi : https://…/jobs/view/123/?…"

const LINKEDIN_LINK = /^[^:]{3,40}:\s*https:\/\/(?:www|[a-z]{2})\.linkedin\.com\/(?:comm\/)?jobs\/view\/(\d{6,20})(?=[/?\s]|$)/i
const LINKEDIN_EXTRA =
  /^(?:\d[\d\s.,+]*(?:anciens? |relations?|personnes?|candidat|collègue|alumni|connection|applicant|school|company)|postulez? |candidature simplifi|easy apply|apply with|recrutement (?:actif|en cours)|actively|recrute activement|soyez parmi|be an early|nouve(?:au|lle)$|new$|il y a |posted |publiée? |promoted|promu)/i
const LINKEDIN_HEADING = /^(?:vos autres |your other |offres? d.emplois? |jobs? (?:that|you|similar)|nouvelles offres|emplois )/i

function readLinkedIn({ text }: Mail): MailOffer[] {
  const offers: MailOffer[] = []
  let block: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim()
    const id = LINKEDIN_LINK.exec(line)?.[1]
    if (id) {
      // The offer is the last paragraph of three lines above the link.
      const paragraphs = block
        .join('\n')
        .split(/\n{2,}/)
        .map((part) => part.split('\n').filter((item) => item && !LINKEDIN_EXTRA.test(item)))
        .map((part) => (part.length > 3 && LINKEDIN_HEADING.test(part[0] ?? '') ? part.slice(1) : part))
      const [title, company, location] = paragraphs.reverse().find((part) => part.length >= 3) ?? []
      if (title && company && location) {
        offers.push({ sourceKey: 'linkedin', externalId: id, title, company, location, url: `https://www.linkedin.com/jobs/view/${id}/` })
      }
      block = []
    } else if (/^-{5,}$/.test(line) || /https?:\/\//.test(line)) block = []
    else block.push(line)
  }
  return offers
}

/** "Your application was sent": a message about an application, not an alert. */
const ABOUT_SENT = /candidature (?:a |est |envoy)|application (?:was|has been|to )/i

const linkedIn: AlertSender = {
  name: 'LinkedIn',
  search: ['jobs-noreply@linkedin.com', 'jobalerts-noreply@linkedin.com'],
  matches: (address, subject) => /^(?:jobs|jobalerts)-noreply@linkedin\.com$/.test(address) && !ABOUT_SENT.test(subject),
  read: readLinkedIn,
  // "jobs-noreply" also sends tips; "jobalerts-noreply" only sends offers.
  alwaysOffers: (address) => address.startsWith('jobalerts-'),
}

// --- Workday ----------------------------------------------------------------------------------
// No real alert seen yet: nothing is assumed about the layout. Only links to an offer of a career
// site we know are read, and such a link holds everything:
//     https://ag.wd3.myworkdayjobs.com/[fr-FR/]Airbus/job/Toulouse-Area/Data-Analyst_JR10012345

const workdaySites = workdaySources.map(({ key, name, sector, publicUrl }) => {
  const { host, pathname } = new URL(publicUrl)
  return { key, name, sector, publicUrl, host, site: pathname.slice(1).toLowerCase() }
})
const readable = (slug: string) => oneLine(slug.replace(/-+/g, ' '), 200)

export function readWorkdayLink(link: string, label = ''): MailOffer | null {
  let url: URL
  let parts: string[]
  try {
    url = new URL(link)
    parts = decodeURIComponent(url.pathname).split('/').filter(Boolean)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (/^[a-z]{2}-[A-Z]{2}$/.test(parts[0] ?? '')) parts.shift()
  const [site, kind, ...rest] = parts
  const source = workdaySites.find((item) => item.host === url.host && item.site === site?.toLowerCase())
  if (!source || !['job', 'details'].includes(kind ?? '')) return null
  if (['apply', 'login'].includes(rest[rest.length - 1] ?? '')) rest.pop()
  const slug = rest.pop() ?? ''
  const match = /^(.+)_([A-Za-z0-9-]*?\d[A-Za-z0-9-]*?)(?:-\d{1,2})?$/.exec(slug)
  if (!match?.[1] || !match[2]) return null
  const fromSlug = readable(match[1])
  // The slug loses accents and punctuation: prefer the text of the link when it is the title.
  const words = (value: string) => normalize(value).split(/[^a-z0-9]+/).filter((word) => word.length > 2)
  const text = oneLine(label, 200)
  const expected = words(fromSlug)
  const isTitle = expected.length > 0 && expected.filter((word) => words(text).includes(word)).length / expected.length >= 0.6
  const path = [...(rest[0] ? [rest[0]] : []), slug].map(encodeURIComponent).join('/')
  return {
    sourceKey: source.key,
    // Same number as the connector: read on the site one day, it stays the same offer.
    externalId: match[2],
    company: source.name,
    title: isTitle ? text : fromSlug,
    location: rest[0] ? readable(rest[0]) : 'Non précisé',
    url: `${source.publicUrl}/job/${path}`,
    service: source.sector,
  }
}

function readWorkday({ html, text }: Mail): MailOffer[] {
  const offers = new Map<string, MailOffer>()
  const $ = cheerio.load(html)
  const links = $('a[href]')
    .toArray()
    .map((element) => [$(element).attr('href') ?? '', $(element).text()] as const)
  for (const link of text.match(/https:\/\/[^\s<>"\])]+/g) ?? []) links.push([link, ''])
  for (const [link, label] of links) {
    const offer = readWorkdayLink(link, label)
    if (offer && !offers.has(offer.url)) offers.set(offer.url, offer)
  }
  return [...offers.values()]
}

const workday: AlertSender = {
  name: 'Workday',
  search: ['@myworkday.com'],
  matches: (address, subject) => address.endsWith('@myworkday.com') && !/candidature|application|entretien|interview|tâche|task|mot de passe|password|compte|account/i.test(subject),
  read: readWorkday,
  alwaysOffers: () => true,
}

export const alertSenders: AlertSender[] = [linkedIn, workday]
export const offerMailSources = ['linkedin', ...workdaySites.map((site) => site.key)]

/** Alerts we do not read, but that must not pass for recruiters either. */
const OTHER_ALERTS = /@(?:jobalert|match)\.indeed\.com$|^notification@jobteaser\.com$/

export function isOfferAlert(from: string, subject: string) {
  const address = from.toLowerCase()
  return OTHER_ALERTS.test(address) || alertSenders.some((sender) => sender.matches(address, subject))
}

function toJob(offer: MailOffer): ScrapedJob {
  const title = oneLine(offer.title.replace(/_/g, ' '), 200)
  const service = offer.service ?? ''
  const kind = contractKind('', /\bstg\b/i.test(title) ? `Stage ${title}` : title)
  return {
    sourceKey: offer.sourceKey,
    externalId: offer.externalId,
    company: oneLine(offer.company, 100),
    title,
    service,
    businessArea: service,
    contractType: kind === 'Autre' ? 'Non précisé' : kind,
    location: oneLine(offer.location, 100),
    url: offer.url,
    description: '',
    ...scoreJob(title, service, service, ''),
  }
}

/** Offers of one email. `null`: not a job alert. */
export function readOfferMail(mail: Mail): { jobs: ScrapedJob[]; recognized: boolean } | null {
  const address = mail.from.toLowerCase()
  const sender = alertSenders.find((item) => item.matches(address, mail.subject))
  if (!sender) return null
  const offers = new Map(sender.read(mail).map((offer) => [offer.externalId, offer]))
  return { jobs: [...offers.values()].slice(0, 100).map(toJob), recognized: offers.size > 0 || !sender.alwaysOffers(address) }
}

export const offerMailsEnabled = () => process.env.OFFER_MAILS_ENABLED !== 'false'

const FIRST_LOOK = 7 * 24 * 60 * 60 * 1000

export async function checkOfferMails(
  client: ConvexHttpClient,
  { host, port, user, pass }: { host: string; port: number; user: string; pass: string },
  secure = true,
) {
  const state = await client.query(api.offerMails.state, {})
  const imap = new ImapFlow({ host, port, secure, auth: { user, pass }, logger: false })
  const result = { mails: 0, offers: 0, added: 0, unread: [] as string[] }
  await imap.connect()
  try {
    const mailbox = await imap.mailboxOpen('INBOX', { readOnly: true })
    const uidValidity = Number(mailbox.uidValidity)
    const previous = state.uidValidity === uidValidity ? state.lastUid : null
    const lastUid = Number(mailbox.uidNext) - 1
    if (previous === null || lastUid > previous) {
      // Only these senders are fetched: the rest of the mailbox is not even looked at.
      const uids = new Set<number>()
      for (const from of alertSenders.flatMap((sender) => sender.search)) {
        const range = previous === null ? { since: new Date(Date.now() - FIRST_LOOK) } : { uid: `${previous + 1}:*` }
        for (const uid of (await imap.search({ from, ...range }, { uid: true })) || []) if (previous === null || uid > previous) uids.add(uid)
      }
      for (const uid of [...uids].sort((a, b) => a - b)) {
        const message = await imap.fetchOne(String(uid), { envelope: true, source: { start: 0, maxLength: 1_000_000 } }, { uid: true })
        if (!message || !message.source) continue
        const from = message.envelope?.from?.[0]?.address ?? ''
        const parsed = await simpleParser(message.source)
        const read = readOfferMail({
          from,
          subject: message.envelope?.subject ?? '',
          text: parsed.text ?? '',
          html: typeof parsed.html === 'string' ? parsed.html : '',
        })
        if (!read) continue
        result.mails += 1
        if (!read.recognized) result.unread.push(from)
        if (!read.jobs.length) continue
        result.offers += read.jobs.length
        result.added += await client.mutation(api.offerMails.record, { jobs: read.jobs })
      }
    }
    await client.mutation(api.offerMails.saveState, { lastUid: Math.max(lastUid, previous ?? 0), uidValidity, scanned: result.mails })
  } finally {
    await imap.logout().catch(() => {})
  }
  return result
}
