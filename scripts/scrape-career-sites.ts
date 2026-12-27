import * as cheerio from 'cheerio'
import {
  clean,
  htmlToText,
  mapWithConcurrency,
  scoreJob,
  type ScrapedJob,
} from './scrape-ca-cib'
import {
  collectionKind,
  permanentContractLabel,
  permanentSearchTerms,
  permanentTitleMatch,
  studentContractLabel,
  wantsPermanent,
} from './collection-policy'
import { cachedDetail, fetchJson, fetchText, HttpStatusError, SourceError } from './scrape-http'
import { publishedDate } from './published-at'

// Companies whose applicant tracking system turns robots away, but which publish the same
// offers on their own career site. Only pages their robots.txt leaves open are read: the XML
// sitemap lists the offers, and each offer page carries a schema.org JobPosting block.

export type Collected = { jobs: ScrapedJob[]; listed: number }

type SitemapSite = {
  key: string
  name: string
  sector: string
  sitemaps: string[]
  jobUrl: RegExp
  /** The offer URL has no title: every offer page must be read once. */
  opaqueUrls?: boolean
  /** The whole site is about France (its pages may omit the country). */
  franceOnly?: boolean
}

export const axaFrance: SitemapSite = {
  key: 'axa',
  name: 'AXA',
  sector: 'CAC 40 · Assurance',
  sitemaps: ['https://recrutement.axa.fr/sitemap.xml'],
  jobUrl: /\/emploi\/[^/]+\/[^/]+\/\d+\/\d+$/,
  franceOnly: true,
}

export const veolia: SitemapSite = {
  key: 'veolia',
  name: 'Veolia',
  sector: 'CAC 40 · Environnement & Tech',
  sitemaps: ['https://jobs.veolia.com/fr/sitemap.xml'],
  jobUrl: /\/fr\/emploi\/[^/]+\/[^/]+\/\d+\/\d+$/,
}

const sanofi: SitemapSite = {
  key: 'sanofi',
  name: 'Sanofi',
  sector: 'CAC 40 · Santé & Tech',
  sitemaps: ['https://jobs.sanofi.com/sitemap.xml'],
  jobUrl: /\/en\/job\/[^/]+\/[^/]+\/\d+\/\d+$/,
}

const thales: SitemapSite = {
  key: 'thales',
  name: 'Thales',
  sector: 'CAC 40 · Tech',
  sitemaps: ['https://careers.thalesgroup.com/fr/fr/sitemap_index.xml'],
  jobUrl: /\/fr\/fr\/job\/[^/]+\/[^/]+$/,
}

const adobe: SitemapSite = {
  key: 'adobe',
  name: 'Adobe',
  sector: 'Big Tech',
  sitemaps: ['https://careers.adobe.com/us/en/sitemap.xml'],
  jobUrl: /\/us\/en\/job\/[^/]+\/[^/]+$/,
}

const accenture: SitemapSite = {
  key: 'accenture',
  name: 'Accenture',
  sector: 'Big 5 · Conseil',
  sitemaps: ['https://www.accenture.com/fr-fr/jobpostings-sitemap.xml'],
  jobUrl: /\/fr-fr\/careers\/jobdetails\?id=/,
  opaqueUrls: true,
}

type SitemapEntry = { url: string; modified: string }

type OfferPage = {
  id: string
  title: string
  contract: string
  organization: string
  category: string
  locations: string[]
  inFrance: boolean
  description: string
  publishedAt?: number
}

type PostalAddress = {
  addressLocality?: string
  addressRegion?: string
  addressCountry?: string | { name?: string }
}

type JobPosting = {
  '@type'?: string
  title?: string
  description?: string
  qualifications?: string
  employmentType?: string | string[]
  datePosted?: string
  occupationalCategory?: string
  skills?: string | string[]
  identifier?: { value?: string } | string
  hiringOrganization?: { name?: string } | string
  jobLocation?: { address?: PostalAddress } | Array<{ address?: PostalAddress }>
}

const SPACING = 300

async function readSitemap(site: SitemapSite, url: string): Promise<SitemapEntry[]> {
  const $ = cheerio.load(await fetchText(url, { label: site.name, spacingMs: SPACING }), { xmlMode: true })
  const children = $('sitemapindex > sitemap > loc')
    .map((_, element) => clean($(element).text()))
    .get()
  const entries: SitemapEntry[] = $('urlset > url')
    .map((_, element) => ({
      url: clean($(element).children('loc').text()),
      modified: clean($(element).children('lastmod').text()),
    }))
    .get()
  for (const child of children) entries.push(...(await readSitemap(site, child)))
  return entries
}

function titleFromUrl(url: string) {
  const path = new URL(url).pathname.split('/').filter(Boolean)
  // '/job/<city>/<title>/<site>/<id>' (Radancy) or '/job/<reference>/<title>' (Phenom).
  const slug = /^\d+$/.test(path.at(-1) ?? '') ? path.at(-3) : path.at(-1)
  try {
    return clean(decodeURIComponent(slug ?? '').replace(/[-_]+/g, ' '))
  } catch {
    return clean((slug ?? '').replace(/[-_]+/g, ' '))
  }
}

const known = (value: string | undefined) => (value && !/^unavailable$/i.test(value) ? clean(value) : '')

/** Radancy fields: '<span class="job-contract"><b>Contrat :</b> Stage</span>' → 'Stage' */
function fieldValue($: cheerio.CheerioAPI, selector: string) {
  // Scoped to the offer itself: 'similar offers' at the bottom of the page use the same classes.
  const field = $(`.job-description > ${selector}`).first().clone()
  field.find('b').remove()
  return clean(field.text())
}

/** 'MARLY LE ROI - 78' → 'Marly Le Roi (78), France' */
function frenchPlace(value: string) {
  const [, city = '', department = ''] = value.match(/^(.*?)(?:\s+-\s+(\d[\dAB]\d?))?$/) ?? []
  const name = city.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase())
  return name ? `${name}${department ? ` (${department})` : ''}, France` : 'France'
}

function readPosting(html: string) {
  const $ = cheerio.load(html)
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    try {
      const block = JSON.parse(($(element).html() ?? '').replace(/[\u0000-\u001f]+/g, ' ')) as JobPosting
      if (block['@type'] === 'JobPosting') return { $, posting: block }
    } catch {
      // Other blocks of the page may be malformed: only the JobPosting one matters.
    }
  }
  return { $, posting: undefined }
}

function parseOffer(site: SitemapSite, url: string, html: string): OfferPage {
  const { $, posting } = readPosting(html)
  if (!posting?.title) throw new SourceError(`${site.name} : fiche sans données structurées (${url})`)
  const addresses = [posting.jobLocation ?? []].flat().map((place) => place.address ?? {})
  const country = (address: PostalAddress) =>
    known(typeof address.addressCountry === 'string' ? address.addressCountry : address.addressCountry?.name)
  const french = addresses.filter((address) => /^(fr|fra|france)$/i.test(country(address)))
  const locations = french
    .map((address) => [known(address.addressLocality), 'France'].filter(Boolean).join(', '))
    .filter(Boolean)
  if (!locations.length && site.franceOnly) {
    locations.push(frenchPlace(fieldValue($, '.job-location')))
  }
  const identifier = typeof posting.identifier === 'string' ? posting.identifier : posting.identifier?.value
  const organization =
    typeof posting.hiringOrganization === 'string' ? posting.hiringOrganization : posting.hiringOrganization?.name
  const skills = [posting.skills ?? []].flat().map(known).filter(Boolean).join(' · ')
  // Phenom escapes its HTML twice: decode until the tags are gone.
  const text = (value: string | undefined) => htmlToText(htmlToText(value))
  return {
    id: clean(identifier) || url,
    title: clean(posting.title),
    contract:
      fieldValue($, '.job-contract') ||
      clean([posting.employmentType ?? []].flat().join(' · ').replace(/_/g, ' ')),
    organization: known(organization),
    category: known(posting.occupationalCategory) || fieldValue($, '.job-category') || skills,
    locations: [...new Set(locations)],
    inFrance: Boolean(site.franceOnly) || french.length > 0,
    description: clean(`${text(posting.description)} ${text(posting.qualifications)}`),
    publishedAt: publishedDate(posting.datePosted),
  }
}

/** A page withdrawn between the sitemap and our visit is not an error. */
async function readOffer(site: SitemapSite, entry: SitemapEntry): Promise<OfferPage | null> {
  return await cachedDetail(`${entry.url}|${entry.modified}`, async () => {
    try {
      return parseOffer(site, entry.url, await fetchText(entry.url, { label: site.name, spacingMs: SPACING }))
    } catch (error) {
      if (error instanceof HttpStatusError && [404, 410].includes(error.status)) return null
      throw error
    }
  })
}

/** The site's own label when it says which student contract it is, else what the title says. */
function studentContract(offer: OfferPage) {
  const internship = /stagiaire|\bstage\b|\bintern(?:ship)?\b/i.test(offer.contract)
  const apprenticeship = /alternan|apprenti/i.test(offer.contract)
  return internship !== apprenticeship ? offer.contract : studentContractLabel(offer.title)
}

function offerKind(offer: OfferPage) {
  const kind = collectionKind({ title: offer.title, text: offer.contract, contract: offer.contract })
  // 'Late-stage', 'Graduate Manager'… in a permanent position is not a student offer.
  if (kind === 'student' && /\bcdi\b|\bregular\b|\bpermanent\b/i.test(offer.contract)) {
    if (!/stagiaire|alternan|apprenti|\bintern(?:ship)?\b/i.test(offer.title)) {
      return permanentTitleMatch(offer.title) ? ('permanent' as const) : null
    }
  }
  return kind
}

function toJob(site: SitemapSite, url: string, offer: OfferPage): ScrapedJob | undefined {
  if (!offer.inFrance) return undefined
  const kind = offerKind(offer)
  if (!kind) return undefined
  const service = offer.category || site.sector
  const businessArea = site.sector
  return {
    sourceKey: site.key,
    externalId: offer.id,
    company: site.name,
    title: offer.title,
    service,
    businessArea,
    contractType:
      kind === 'permanent'
        ? permanentContractLabel(offer.contract)
        : studentContract(offer),
    location: offer.locations.join(' · ') || 'France',
    url,
    description: offer.description,
    publishedAt: offer.publishedAt,
    ...scoreJob(offer.title, service, businessArea, offer.description),
  }
}

export async function collectFromSitemap(site: SitemapSite): Promise<Collected> {
  const entries = new Map<string, SitemapEntry>()
  for (const sitemap of site.sitemaps) {
    for (const entry of await readSitemap(site, sitemap)) {
      if (site.jobUrl.test(entry.url)) entries.set(entry.url, entry)
    }
  }
  if (!entries.size) return { jobs: [], listed: 0 }
  const candidates = [...entries.values()].filter(
    (entry) => site.opaqueUrls || collectionKind({ title: titleFromUrl(entry.url) }),
  )
  let unread = 0
  let lastError: unknown
  const jobs = await mapWithConcurrency(candidates, 3, async (entry) => {
    try {
      const offer = await readOffer(site, entry)
      return offer ? toJob(site, entry.url, offer) : undefined
    } catch (error) {
      unread += 1
      lastError = error
      // A few broken pages are tolerated; beyond that the source is really in trouble.
      if (unread > Math.max(2, candidates.length * 0.02)) throw error
      return undefined
    }
  })
  if (unread) console.warn(`${site.name}: ${unread} fiche(s) non lue(s), ${String(lastError)}`)
  return { jobs: jobs.filter((job): job is ScrapedJob => Boolean(job)), listed: entries.size }
}

// PwC France prints its whole Workday list, with dates, as a JSON array in two public pages.
type PwcOffer = {
  jobreqid: string
  title: string
  location?: string
  specialism?: string
  los?: string
  company?: string
  jobtype?: string
  iso?: string
  date?: string
  apply?: string
}

async function collectPwc(): Promise<Collected> {
  const offers = new Map<string, PwcOffer>()
  for (const page of ['stage-offres', 'jeunes-diplomes-offres']) {
    const html = await fetchText(`https://carrieres.pwc.fr/fr/${page}.html`, { label: 'PwC', spacingMs: 1_000 })
    const raw = html.match(/var jsondata\s*=\s*(\[.*\])\s*;?\s*(?:\n|<\/script>)/)?.[1]
    if (!raw) throw new SourceError('PwC : liste des offres introuvable dans la page')
    for (const offer of JSON.parse(raw) as PwcOffer[]) offers.set(offer.jobreqid, offer)
  }
  const sector = 'Big 5 · Conseil'
  const jobs = [...offers.values()].flatMap((offer): ScrapedJob[] => {
    if (offer.iso !== 'FRA') return []
    const title = clean(offer.title)
    const contract = clean(offer.jobtype)
    const kind = collectionKind({ title, text: contract, contract })
    if (!kind) return []
    const service = clean(offer.specialism) || sector
    const businessArea = clean([sector, offer.los].filter(Boolean).join(' · '))
    // The pages carry no description: these labels are all there is to score.
    const description = clean([title, offer.specialism, offer.los, contract].filter(Boolean).join(' · '))
    return [{
      sourceKey: 'pwc',
      externalId: offer.jobreqid,
      company: 'PwC',
      title,
      service,
      businessArea,
      contractType: kind === 'permanent' ? permanentContractLabel(contract) : studentContractLabel(title),
      location: clean(`${offer.location ?? ''}, France`).replace(/^, /, ''),
      url: (offer.apply ?? '').replace(/\/apply$/, '') || 'https://carrieres.pwc.fr/fr/stage-offres.html',
      description,
      publishedAt: publishedDate(offer.date),
      ...scoreJob(title, service, businessArea, description),
    }]
  })
  return { jobs, listed: offers.size }
}

// Eiffage's career site answers its own offer search in JSON, 10 offers per page.
const EIFFAGE = 'https://jobs.eiffage.com'
const EIFFAGE_SEARCH = `${EIFFAGE}/cms/render/live/fr/sites/eiffage-carriere/home/toutes-nos-offres/area-content/recherchez-le-poste-qu-il-vous-f.SearchFilterResultsAction.do.xhtml`

type EiffageHit = { title: string; url: string; country?: string; city?: string; jobType?: string; job?: string; group?: string }

async function searchEiffage(jobType: string, query: string, maxPages: number) {
  const hits: EiffageHit[] = []
  for (let page = 0; page < maxPages; page += 1) {
    const params = new URLSearchParams({ returnFilters: 'false', page: String(page), query, jobType })
    const result = await fetchJson<{ total?: number; hits?: EiffageHit[] }>(`${EIFFAGE_SEARCH}?${params}`, {
      label: 'Eiffage',
      spacingMs: SPACING,
    })
    hits.push(...(result.hits ?? []))
    if (!result.hits?.length || hits.length >= (result.total ?? 0)) break
  }
  return hits
}

async function collectEiffage(): Promise<Collected> {
  const sector = 'Industrie & Tech'
  const hits = new Map<string, EiffageHit>()
  for (const hit of await searchEiffage('Stage,Contrat d’apprentissage', '', 50)) hits.set(hit.url, hit)
  if (wantsPermanent()) {
    for (const term of permanentSearchTerms()) {
      for (const hit of await searchEiffage('Contrat à durée indéterminée', term, 2)) hits.set(hit.url, hit)
    }
  }
  const matching = [...hits.values()].flatMap((hit) => {
    if (hit.country !== 'France') return []
    const kind = collectionKind({ title: hit.title, text: hit.jobType, contract: hit.jobType })
    return kind ? [{ hit, kind }] : []
  })
  const jobs = await mapWithConcurrency(matching, 3, async ({ hit, kind }): Promise<ScrapedJob> => {
    const url = `${EIFFAGE}${hit.url}`
    const { description, publishedAt } = await cachedDetail(url, async () => {
      const { posting } = readPosting(await fetchText(url, { label: 'Eiffage', spacingMs: SPACING }))
      return { description: htmlToText(posting?.description), publishedAt: publishedDate(posting?.datePosted) }
    })
    const title = clean(hit.title)
    const service = clean([hit.job, hit.group].filter(Boolean).join(' · ')) || sector
    return {
      sourceKey: 'eiffage',
      externalId: hit.url.match(/jr\d+-\d+$/i)?.[0].toUpperCase() ?? hit.url,
      company: 'Eiffage',
      title,
      service,
      businessArea: sector,
      contractType:
        kind === 'permanent'
          ? permanentContractLabel('CDI')
          : /apprenti/i.test(hit.jobType ?? '')
            ? 'Alternance'
            : 'Stage',
      location: clean([hit.city, 'France'].filter(Boolean).join(', ')),
      url,
      description,
      publishedAt,
      ...scoreJob(title, service, sector, description),
    }
  })
  return { jobs, listed: hits.size }
}

// NVIDIA's own job board: its robots.txt explicitly allows this API.
const NVIDIA = 'https://jobs.nvidia.com'

type NvidiaPosition = {
  id: number
  displayJobId?: string
  name: string
  department?: string
  locations?: string[]
  positionUrl?: string
  jobDescription?: string
  postedTs?: number
}

async function collectNvidia(): Promise<Collected> {
  const request = { label: 'NVIDIA', spacingMs: 1_000 }
  const positions = new Map<number, NvidiaPosition>()
  for (let start = 0, total = 1; start < total; ) {
    const { data } = await fetchJson<{ data?: { count?: number; positions?: NvidiaPosition[] } }>(
      `${NVIDIA}/api/pcsx/search?domain=nvidia.com&query=&location=France&start=${start}`,
      request,
    )
    const page = data?.positions ?? []
    if (!page.length) break
    for (const position of page) positions.set(position.id, position)
    start += page.length
    total = Math.min(data?.count ?? 0, 200)
  }
  const jobs = await mapWithConcurrency([...positions.values()], 2, async (listing): Promise<ScrapedJob[]> => {
    const places = (listing.locations ?? []).filter((location) => /france/i.test(location))
    const kind = collectionKind({ title: listing.name, text: listing.department })
    if (!kind || !places.length) return []
    const detail = await cachedDetail(`nvidia|${listing.id}`, async () => {
      const result = await fetchJson<{ data?: NvidiaPosition }>(
        `${NVIDIA}/api/pcsx/position_details?position_id=${listing.id}&domain=nvidia.com&hl=en`,
        request,
      )
      return result.data ?? listing
    })
    const title = clean(listing.name)
    const service = clean(listing.department) || 'Big Tech'
    const description = htmlToText(detail.jobDescription)
    return [{
      sourceKey: 'nvidia',
      externalId: clean(listing.displayJobId) || String(listing.id),
      company: 'NVIDIA',
      title,
      service,
      businessArea: 'Big Tech',
      contractType: kind === 'permanent' ? permanentContractLabel('') : studentContractLabel(title),
      location: places.join(' · '),
      url: `${NVIDIA}${listing.positionUrl ?? `/careers/job/${listing.id}`}`,
      description,
      publishedAt: publishedDate(listing.postedTs ?? detail.postedTs),
      ...scoreJob(title, service, 'Big Tech', description),
    }]
  })
  return { jobs: jobs.flat(), listed: positions.size }
}

/** Sources of scrape-workday.ts that no longer need Workday, by source key. */
export const careerSiteCollectors: Record<string, () => Promise<Collected>> = {
  accenture: () => collectFromSitemap(accenture),
  adobe: () => collectFromSitemap(adobe),
  sanofi: () => collectFromSitemap(sanofi),
  thales: () => collectFromSitemap(thales),
  eiffage: collectEiffage,
  nvidia: collectNvidia,
  pwc: collectPwc,
}
