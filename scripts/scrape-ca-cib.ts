import * as cheerio from 'cheerio'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '../convex/_generated/api'
import { scoreJob } from '../convex/lib/scoring'
import { permanentTitleMatch } from './collection-policy'
import { condense } from './condense'
import { planWrite } from './write-plan'
import { assertCollected, assertNotSuspended, cachedDetail } from './scrape-http'

// Scoring lives in convex/lib/scoring.ts so ingestion, the radar, reports and
// migrations always agree. Re-exported for the connectors.
export { scoreJob }

const SOURCE_KEY = 'ca-cib'
const COMPANY = 'Crédit Agricole CIB'
const BASE_URL = 'https://jobs.ca-cib.com'
const LIST_URL = `${BASE_URL}/offre-de-emploi/liste-offres.aspx`
const USER_AGENT =
  'MarketRadar/1.0 (+personal career research; one weekly crawl; contact: local-only)'


type Listing = {
  externalId: string
  title: string
  href: string
  contractType: string
  location: string
}

export type ScrapedJob = {
  sourceKey: string
  externalId: string
  company: string
  title: string
  service: string
  businessArea: string
  contractType: string
  location: string
  url: string
  description: string
  requiredExperienceYears?: number
  skills: string[]
  categories: string[]
  techScore: number
  marketScore: number
  fitScore: number
  totalScore: number
  priority: string
  relevant: boolean
  /** Given by the site, never guessed. */
  publishedAt?: number
}

export function clean(value: string | undefined) {
  return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

// The site gets slow under load: a page that times out is retried (3 tries,
// growing delay) instead of failing the whole source.
async function fetchHtml(url: string, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': USER_AGENT, accept: 'text/html' },
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) throw new Error(`${response.status} while fetching ${url}`)
      return await response.text()
    } catch (error) {
      if (attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt))
    }
  }
}

function inferService(text: string, fallback: string) {
  const quoted = text.match(
    /Au sein (?:du|de la|des) (?:département|direction|division|équipe|service) [«"]([^»"]{3,100})[»"]/i,
  )
  if (quoted?.[1]) return clean(quoted[1])
  const patterns = [
    /Au sein (?:du|de la|des) (?:département|direction|division|équipe|service) [«"]?([^,.;»]{3,90})/i,
    /vous (?:intégrez|rejoignez) (?:l['’])?équipe [«"]?([^,.;»]{3,90})/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[1]) return clean(match[1]).replace(/[»"]$/, '')
  }
  return fallback || 'Service non précisé'
}

function readBusinessArea(value: string) {
  return [
    ...new Set(
      value
        .split(/Types? de métiers Crédit Agricole S\.A\.\s*-\s*/i)
        .map(clean)
        .filter(Boolean),
    ),
  ].join(' · ')
}

async function readListings() {
  const firstHtml = await fetchHtml(`${LIST_URL}?page=1&LCID=1036`)
  assertNotSuspended('CA-CIB', firstHtml)
  const firstPage = cheerio.load(firstHtml)
  const pageCount = Math.max(
    1,
    ...firstPage('.ts-ol-pagination-list-item__link')
      .map((_, element) => Number.parseInt(clean(firstPage(element).text()), 10) || 1)
      .get(),
  )
  const pages = [firstHtml]
  for (let page = 2; page <= pageCount; page += 1) {
    pages.push(await fetchHtml(`${LIST_URL}?page=${page}&LCID=1036`))
  }

  const listings: Listing[] = []
  let listed = 0
  for (const html of pages) {
    const $ = cheerio.load(html)
    $('.ts-offer-card').each((_, card) => {
      listed += 1
      const link = $(card).find('.ts-offer-card__title-link').first()
      const details = $(card)
        .find('.ts-offer-card-content__list li')
        .map((__, element) => clean($(element).text()))
        .get()
      const contractType = details[0] ?? ''
      const title = clean(link.text())
      // Student offers as before, plus CDI whose title matches a CDI profile.
      const student = /stage|alternance|apprentissage/i.test(contractType)
      if (!student && !(/\bcdi\b/i.test(contractType) && permanentTitleMatch(title))) return
      const href = link.attr('href') ?? ''
      const externalId = link.attr('title') ?? href.match(/_(\d+)\.aspx/)?.[1] ?? href
      listings.push({
        externalId,
        title,
        href,
        contractType,
        location: clean(details.slice(1).join(', ')),
      })
    })
  }
  return { listings, listed }
}

async function readDetails(listing: Listing): Promise<ScrapedJob> {
  const url = new URL(listing.href, BASE_URL).toString()
  const $ = cheerio.load(await fetchHtml(url))
  const missions = clean($('#fldjobdescription_description1').text())
  const education = clean($('#fldapplicantcriteria_longtext2').text())
  const experience = clean($('#fldapplicantcriteria_longtext1').text())
  const description = clean(`${missions} ${education} ${experience}`)
  const primaryArea = readBusinessArea(clean($('#fldjobdescription_primaryprofile').text()))
  const secondaryArea = readBusinessArea(clean($('#fldjobdescription_profilecollection').text()))
  const businessArea = clean([primaryArea, secondaryArea].filter(Boolean).join(' · '))
  const service = inferService(missions, businessArea)
  const scoring = scoreJob(listing.title, service, businessArea, description)

  return {
    sourceKey: SOURCE_KEY,
    externalId: listing.externalId,
    company: COMPANY,
    title: listing.title,
    service,
    businessArea,
    contractType: clean($('#fldjobdescription_contract').text()) || listing.contractType,
    location: clean($('#fldlocation_joblocation').text()) || listing.location,
    url,
    description,
    ...scoring,
  }
}

export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = []
  for (let index = 0; index < items.length; index += limit) {
    const batch = items.slice(index, index + limit)
    results.push(...(await Promise.all(batch.map(fn))))
  }
  return results
}

export function isStudentOpportunity(value: string) {
  return /stage|stagiaire|alternance|apprenti|\bintern(?:ship)?\b|off[ -]cycle|summer analyst|graduate|new analyst|campus/i.test(
    value,
  )
}

/** The site answered, but our database could not store the offers in time. */
export class DatabaseBusyError extends Error {}

const TIMED_OUT = /timed out|timeout/i
const BUSY =
  /timed out|timeout|TooManyWrites|Too many writes|OptimisticConcurrency|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|other side closed|fetch failed|InternalServerError|Service Unavailable|ServiceUnavailable|Overloaded/i

/**
 * Self-hosted Convex caps writes at 4 MiB/s and functions at one second, and the server is
 * shared: back off and retry instead of losing a whole source. A function that fails has
 * written nothing, so calling it again is safe.
 */
export async function withWriteRetry<T>(call: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!BUSY.test(message)) throw error
      if (attempt >= attempts) throw new DatabaseBusyError(`Base de données trop occupée : ${message}`)
      await new Promise((resolve) => setTimeout(resolve, (1500 * attempt + Math.random() * 1000) * retryPace))
    }
  }
}

/** Tests do not wait. */
let retryPace = 1
export const withoutRetryDelay = () => {
  retryPace = 0
}

/** Writes in small batches, smaller still when one does not fit in the time allowed. */
export async function inBatches<T>(items: T[], size: number, write: (batch: T[]) => Promise<unknown>): Promise<void> {
  for (let index = 0; index < items.length; index += size) {
    const batch = items.slice(index, index + size)
    try {
      await withWriteRetry(() => write(batch), batch.length > 1 ? 2 : 5)
    } catch (error) {
      if (!(error instanceof DatabaseBusyError) || batch.length === 1) throw error
      if (TIMED_OUT.test(error.message)) await inBatches(batch, Math.ceil(batch.length / 2), write)
      // Not a question of size: insist.
      else await withWriteRetry(() => write(batch))
    }
  }
}

export function htmlToText(value: string | null | undefined) {
  return clean(cheerio.load(value ?? '').text())
}

/**
 * `listed`: French offers the site returned before our filters, for the sources that may
 * legitimately end up with none for us. Without it, an empty collection is an error.
 */
export async function persistJobs(
  sourceKey: string,
  label: string,
  jobs: ScrapedJob[],
  listed = jobs.length,
) {
  assertCollected(sourceKey, label, jobs.length, listed)
  const convexUrl = process.env.CONVEX_URL
  if (!convexUrl) throw new Error('CONVEX_URL is required')
  const client = new ConvexHttpClient(convexUrl)
  const runId = await withWriteRetry(() => client.mutation(api.jobs.startRun, { sourceKey }))
  const seenAt = Date.now()
  const { toSend, gone, commit } = planWrite(sourceKey, jobs.map((job) => ({ ...job, description: condense(job.description) })))
  try {
    await inBatches(toSend, 10, (batch) => client.mutation(api.jobs.upsertBatch, { jobs: batch, seenAt }))
    // Offers that left are closed in small steps too: one large transaction would not fit in a second.
    if (gone) await inBatches(gone, 25, (batch) => client.mutation(api.jobs.closeOffers, { sourceKey, externalIds: batch }))
    else {
      let cursor: string | null = null
      do {
        cursor = await withWriteRetry(() => client.mutation(api.jobs.closeMissing, { sourceKey, seenAt, cursor }))
      } while (cursor)
    }
    await withWriteRetry(() =>
      client.mutation(api.jobs.finishRun, {
        runId,
        sourceKey,
        discovered: jobs.length,
        relevant: jobs.filter((job) => job.relevant).length,
      }),
    )
    commit()
    console.log(
      `${label}: ${jobs.length} offres collectées, ${jobs.filter((job) => job.relevant).length} pertinentes${gone ? ` (${toSend.length} nouvelles ou modifiées, ${gone.length} retirées)` : ''}`,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Never let this hide the first error.
    await withWriteRetry(() => client.mutation(api.jobs.failRun, { runId, error: message }), 2).catch(() => undefined)
    throw error
  }
}

export async function scrapeCaCib() {
  const { listings, listed } = await readListings()
  const jobs = await mapWithConcurrency(listings, 3, (listing) => cachedDetail(JSON.stringify(listing), () => readDetails(listing)))
  await persistJobs(SOURCE_KEY, 'CA-CIB', jobs, listed)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  scrapeCaCib().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
