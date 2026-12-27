import * as cheerio from 'cheerio'
import {
  clean,
  htmlToText,
  mapWithConcurrency,
  persistJobs,
  scoreJob,
  type ScrapedJob,
} from './scrape-ca-cib'
import { collectionKind, permanentContractLabel, wantsPermanent } from './collection-policy'
import { assertNotSuspended, cachedDetail, fetchText, SourceError } from './scrape-http'
import { publishedDate } from './published-at'

const BASE_URL = 'https://safran-mobilite.profils.org'
const SEARCH_URL = `${BASE_URL}/offre-de-emploi/liste-toutes-offres.aspx?all=1&mode=layer&LCID=1036`

type Listing = { externalId: string; title: string; url: string; permanent: boolean; published: string }

// The site shows 1,000 offers at most whatever the search, so one search per contract type:
// without it, two thirds of the internships were out of reach.
const STUDENT_CONTRACTS = ['1046', '1047'] // Stage, Alternance
const PERMANENT_CONTRACTS = ['1044', '3470'] // CDI, Permanent

/** The site slows down under load: a few requests at a time. */
async function fetchHtml(url: string) {
  const html = await fetchText(url, { label: 'Safran', spacingMs: 250 })
  assertNotSuspended('Safran', html)
  return html
}

type Card = { url: string; title: string; contract: string; published: string }

function readCards(html: string) {
  const $ = cheerio.load(html)
  const cards: Card[] = []
  $('.ts-offer-card').each((_, element) => {
    const card = $(element)
    const link = card.find('.ts-offer-card__title-link').first()
    const href = link.attr('href')
    if (!href) return
    // Items: reference, publication date, contract ('Stage', 'CDI', 'CDD'…), place.
    const details = card
      .find('.ts-offer-card-content__list li')
      .map((__, item) => clean($(item).text()))
      .get()
    cards.push({ url: new URL(href, BASE_URL).href, title: clean(link.text()), contract: details[2] ?? '', published: details[1] ?? '' })
  })
  const pageCount = Math.max(
    1,
    ...$('.ts-ol-pagination-list-item__link')
      .map((_, element) => Number.parseInt(clean($(element).text()), 10) || 1)
      .get(),
  )
  return { cards, pageCount }
}

// Results come newest first: between two full reads, stop at the first page without a new offer.
const FULL_READ_EVERY = 12 * 3_600_000
const lists = new Map<string, { readAt: number; cards: Map<string, Card> }>()

async function readList(contract: string) {
  const pageUrl = (page: number) => `${SEARCH_URL}&facet_Contract=${contract}&page=${page}`
  const known = lists.get(contract)
  const first = readCards(await fetchHtml(pageUrl(1)))
  if (!first.cards.length) throw new SourceError('Safran : liste des offres vide ou page modifiée')
  if (known && Date.now() - known.readAt < FULL_READ_EVERY) {
    let page = first
    for (let number = 1; ; number += 1) {
      const fresh = page.cards.filter((card) => !known.cards.has(card.url))
      for (const card of fresh) known.cards.set(card.url, card)
      if (!fresh.length || number >= first.pageCount) return [...known.cards.values()]
      page = readCards(await fetchHtml(pageUrl(number + 1)))
    }
  }
  const pages = await mapWithConcurrency(
    Array.from({ length: first.pageCount - 1 }, (_, index) => index + 2),
    3,
    async (page) => readCards(await fetchHtml(pageUrl(page))),
  )
  const cards = new Map([first, ...pages].flatMap((page) => page.cards).map((card) => [card.url, card]))
  lists.set(contract, { readAt: Date.now(), cards })
  return [...cards.values()]
}

async function readDetails(listing: Listing): Promise<ScrapedJob | undefined> {
  // Only the useful block is kept in memory, not the whole page.
  const html = await cachedDetail(listing.url, async () => {
    const page = cheerio.load(await fetchHtml(listing.url))
    const fields = page('[id^="fldjobdescription_"], [id^="fldlocation_"], meta[name="description"]')
    return fields.map((_, element) => page.html(element)).get().join('')
  })
  const $ = cheerio.load(html)
  const description = htmlToText(
    [
      $('#fldjobdescription_description1').html(),
      $('#fldjobdescription_description2').html(),
      $('#fldjobdescription_longtext2').html(),
    ].join(' '),
  )
  const service = clean(
    $('#fldjobdescription_primaryprofile').text() ||
      $('#fldjobdescription_customcodetablevalue1').text() ||
      'Aéronautique & Tech',
  )
  const location = clean($('#fldlocation_location_geographicalareacollection').text()) || 'France'
  // The listing is worldwide and cards carry no country: permanent offers must be located in France.
  if (listing.permanent && !/france/i.test(location)) return undefined
  const contractType = listing.permanent
    ? permanentContractLabel(clean($('#fldjobdescription_contract').text()))
    : clean($('#fldjobdescription_contract').text()) || 'Stage / Alternance'
  const businessArea = clean($('#fldjobdescription_customcodetablevalue1').text()) || service
  const metaDescription = $('meta[name="description"]').attr('content') ?? ''
  const entity = clean(metaDescription.match(/^(Safran.+?)\s+de\s+['’]/i)?.[1])
  return {
    sourceKey: 'safran',
    externalId: listing.externalId,
    company: entity ? `Safran · ${entity.replace(/^Safran\s*/i, '')}` : 'Safran',
    title: listing.title,
    service,
    businessArea,
    contractType,
    location,
    url: listing.url,
    description,
    publishedAt: publishedDate(listing.published),
    ...scoreJob(listing.title, service, businessArea, description),
  }
}

export async function scrapeSafran() {
  const listings = new Map<string, Listing>()
  let listed = 0
  for (const contract of [...STUDENT_CONTRACTS, ...(wantsPermanent() ? PERMANENT_CONTRACTS : [])]) {
    for (const card of await readList(contract)) {
      listed += 1
      const kind = collectionKind({ title: card.title, text: card.contract, contract: card.contract })
      // A permanent offer needs an explicit CDI.
      if (!kind || (kind === 'permanent' && !/\bcdi\b|\bpermanent\b/i.test(card.contract))) continue
      listings.set(card.url, {
        externalId: clean(card.url.match(/_(\d+)\.aspx/)?.[1] || card.url),
        title: card.title,
        url: card.url,
        permanent: kind === 'permanent',
        published: card.published,
      })
    }
  }
  const jobs = (await mapWithConcurrency([...listings.values()], 3, readDetails)).filter(
    (job): job is ScrapedJob => Boolean(job),
  )
  await persistJobs('safran', 'Safran', jobs, listed)
}
