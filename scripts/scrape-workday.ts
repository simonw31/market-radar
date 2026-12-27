import {
  clean,
  htmlToText,
  isStudentOpportunity,
  mapWithConcurrency,
  persistJobs,
  scoreJob,
  type ScrapedJob,
} from './scrape-ca-cib'
import {
  permanentContractLabel,
  permanentSearchTerms,
  permanentTitleMatch,
  studentContractLabel,
  wantsPermanent,
} from './collection-policy'
import { careerSiteCollectors } from './scrape-career-sites'
import { cachedDetail, fetchJson, SourceError } from './scrape-http'
import { publishedDate } from './published-at'

// Since 16/11/2026 Workday puts a bot challenge in front of most of these sites (HTTP 429 with
// 'cf-mitigated: challenge'). Sources that also publish on their own career site are read there
// (see careerSiteCollectors). The others get one light try, then the host is left alone for hours.
export const workdaySources = [
  {
    key: 'airbus',
    name: 'Airbus',
    sector: 'CAC 40 · Aéronautique & Tech',
    baseUrl: 'https://ag.wd3.myworkdayjobs.com/wday/cxs/ag/Airbus',
    publicUrl: 'https://ag.wd3.myworkdayjobs.com/Airbus',
  },
  {
    key: 'sanofi',
    name: 'Sanofi',
    sector: 'CAC 40 · Santé & Tech',
    baseUrl: 'https://sanofi.wd3.myworkdayjobs.com/wday/cxs/sanofi/SanofiCareers',
    publicUrl: 'https://sanofi.wd3.myworkdayjobs.com/SanofiCareers',
  },
  {
    key: 'eiffage',
    name: 'Eiffage',
    sector: 'Industrie & Tech',
    baseUrl: 'https://eiffage.wd3.myworkdayjobs.com/wday/cxs/eiffage/Eiffage_Careers',
    publicUrl: 'https://eiffage.wd3.myworkdayjobs.com/Eiffage_Careers',
  },
  {
    key: 'nvidia',
    name: 'NVIDIA',
    sector: 'Big Tech',
    baseUrl: 'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite',
    publicUrl: 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite',
  },
  {
    key: 'salesforce',
    name: 'Salesforce',
    sector: 'Big Tech',
    baseUrl: 'https://salesforce.wd12.myworkdayjobs.com/wday/cxs/salesforce/External_Career_Site',
    publicUrl: 'https://salesforce.wd12.myworkdayjobs.com/External_Career_Site',
  },
  {
    key: 'adobe',
    name: 'Adobe',
    sector: 'Big Tech',
    baseUrl: 'https://adobe.wd5.myworkdayjobs.com/wday/cxs/adobe/external_experienced',
    publicUrl: 'https://adobe.wd5.myworkdayjobs.com/external_experienced',
  },
  {
    key: 'pwc',
    name: 'PwC',
    sector: 'Big 5 · Conseil',
    baseUrl: 'https://pwc.wd3.myworkdayjobs.com/wday/cxs/pwc/Global_Campus_Careers',
    publicUrl: 'https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers',
  },
  {
    key: 'accenture',
    name: 'Accenture',
    sector: 'Big 5 · Conseil',
    baseUrl: 'https://accenture.wd103.myworkdayjobs.com/wday/cxs/accenture/AccentureCareers',
    publicUrl: 'https://accenture.wd103.myworkdayjobs.com/AccentureCareers',
  },
  {
    key: 'renault',
    name: 'Renault Group',
    sector: 'CAC 40 · Mobilité & Tech',
    baseUrl:
      'https://alliancewd.wd3.myworkdayjobs.com/wday/cxs/alliancewd/renault-group-careers',
    publicUrl: 'https://alliancewd.wd3.myworkdayjobs.com/renault-group-careers',
  },
  {
    key: 'deloitte',
    name: 'Deloitte',
    sector: 'Big 5 · Conseil',
    baseUrl: 'https://fina.wd103.myworkdayjobs.com/wday/cxs/fina/DeloitteRecrute',
    publicUrl: 'https://fina.wd103.myworkdayjobs.com/DeloitteRecrute',
  },
  {
    key: 'thales',
    name: 'Thales',
    sector: 'CAC 40 · Tech',
    baseUrl: 'https://thales.wd3.myworkdayjobs.com/wday/cxs/thales/Careers',
    publicUrl: 'https://thales.wd3.myworkdayjobs.com/Careers',
  },
  {
    key: 'air-liquide',
    name: 'Air Liquide',
    sector: 'CAC 40 · Industrie',
    baseUrl: 'https://airliquidehr.wd3.myworkdayjobs.com/wday/cxs/airliquidehr/AirLiquideExternalCareer',
    publicUrl: 'https://airliquidehr.wd3.myworkdayjobs.com/AirLiquideExternalCareer',
  },
  {
    key: 'edenred',
    name: 'Edenred',
    sector: 'CAC 40 · Services & Fintech',
    baseUrl: 'https://edenpeople.wd3.myworkdayjobs.com/wday/cxs/edenpeople/Edenred_Careers',
    publicUrl: 'https://edenpeople.wd3.myworkdayjobs.com/Edenred_Careers',
  },
  {
    key: 'michelin',
    name: 'Michelin',
    sector: 'CAC 40 · Industrie',
    baseUrl: 'https://michelinhr.wd3.myworkdayjobs.com/wday/cxs/michelinhr/Michelin',
    publicUrl: 'https://michelinhr.wd3.myworkdayjobs.com/Michelin',
  },
  {
    key: 'pernod-ricard',
    name: 'Pernod Ricard',
    sector: 'CAC 40 · Consommation',
    baseUrl: 'https://pernodricard.wd3.myworkdayjobs.com/wday/cxs/pernodricard/pernod-ricard',
    publicUrl: 'https://pernodricard.wd3.myworkdayjobs.com/pernod-ricard',
  },
  {
    key: 'urw',
    name: 'Unibail-Rodamco-Westfield',
    sector: 'CAC 40 · Immobilier',
    baseUrl: 'https://urw.wd3.myworkdayjobs.com/wday/cxs/urw/urw_career_site',
    publicUrl: 'https://urw.wd3.myworkdayjobs.com/urw_career_site',
  },
] as const

type Config = (typeof workdaySources)[number]
type Facet = {
  facetParameter?: string
  descriptor?: string
  id?: string
  count?: number
  values?: Facet[]
}
type Listing = {
  title: string
  externalPath: string
  timeType?: string
  locationsText?: string
  bulletFields?: string[]
}
type SearchResult = { total?: number; jobPostings?: Listing[]; facets?: Facet[] }

/** Gentle on purpose: one request at a time per site, 2 s apart. */
const SPACING = 2_000

async function postSearch(config: Config, body: object) {
  return await fetchJson<SearchResult>(`${config.baseUrl}/jobs`, {
    label: config.name,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'MarketRadar/1.0' },
    body: JSON.stringify(body),
    spacingMs: SPACING,
  })
}

function allFacets(facets: Facet[] | undefined) {
  const result: Facet[] = []
  const visit = (items: Facet[] | undefined) => {
    for (const item of items ?? []) {
      result.push(item)
      visit(item.values)
    }
  }
  visit(facets)
  return result
}

async function readListings(config: Config) {
  // Facet ids are stable: read once, then reused by the following runs.
  const initial = await cachedDetail(`workday-facets|${config.key}`, () =>
    postSearch(config, { appliedFacets: {}, limit: 1, offset: 0, searchText: '' }),
  )
  const facets = allFacets(initial.facets)
  const countryFacet = facets.find(
    (facet) =>
      /country/i.test(`${facet.descriptor} ${facet.facetParameter}`) &&
      facet.values?.some((value) => value.descriptor?.trim() === 'France'),
  )
  const france = countryFacet?.values?.find((value) => value.descriptor?.trim() === 'France')
  const usesDetailCountryFilter = ['renault', 'deloitte'].includes(config.key)
  if ((!countryFacet?.facetParameter || !france?.id) && !usesDetailCountryFilter) {
    throw new SourceError(`${config.name} : filtre France introuvable sur ${initial.total ?? 0} offres`)
  }
  const listed = france?.count ?? initial.total ?? 0

  const typeFacet = facets.find(
    (facet) =>
      /type|subtype/i.test(`${facet.descriptor} ${facet.facetParameter}`) &&
      facet.values?.some((value) =>
        /\bintern(?:ship)?\b|apprentice|student|graduate|stage|alternance/i.test(
          value.descriptor ?? '',
        ),
      ),
  )
  const studentTypes =
    typeFacet?.values
      ?.filter((value) =>
        /\bintern(?:ship)?\b|apprentice|student|graduate|stage|alternance/i.test(
          value.descriptor ?? '',
        ),
      )
      .map((value) => value.id)
      .filter((value): value is string => Boolean(value)) ?? []
  const appliedFacets: Record<string, string[]> = {}
  if (countryFacet?.facetParameter && france?.id) {
    appliedFacets[countryFacet.facetParameter] = [france.id]
  }
  if (typeFacet?.facetParameter && studentTypes.length) {
    appliedFacets[typeFacet.facetParameter] = studentTypes
  }

  const listings = new Map<string, Listing>()
  const searchTexts =
    config.key === 'deloitte'
      ? ['stage', 'alternance', 'internship', 'apprenti']
      : [usesDetailCountryFilter ? 'France' : '']
  for (const searchText of searchTexts) {
    let offset = 0
    let total = 1
    while (offset < total) {
      const page = await postSearch(config, {
        appliedFacets,
        limit: 20,
        offset,
        searchText,
      })
      total = Math.min(page.total ?? 0, 500)
      for (const listing of page.jobPostings ?? []) {
        if (!listing.externalPath) continue
        listings.set(listing.externalPath, listing)
      }
      offset += 20
    }
  }
  const selected = (
    studentTypes.length
      ? [...listings.values()]
      : [...listings.values()].filter((listing) => isStudentOpportunity(listing.title))
  ).map((listing) => ({ listing, permanent: false }))
  // Permanent roles: France facet only (no worker-type facet), one search per CDI-profile
  // keyword, first 40 results, kept only on a title match.
  if (!wantsPermanent()) return { listed, listings: selected }
  const permanentFacets: Record<string, string[]> = {}
  if (countryFacet?.facetParameter && france?.id) {
    permanentFacets[countryFacet.facetParameter] = [france.id]
  }
  const selectedPaths = new Set(selected.map(({ listing }) => listing.externalPath))
  const permanent = new Map<string, Listing>()
  for (const term of permanentSearchTerms()) {
    let offset = 0
    let total = 1
    while (offset < total) {
      const page = await postSearch(config, {
        appliedFacets: permanentFacets,
        limit: 20,
        offset,
        // Full-text search (descriptions included), so most hits fail the title gate. Sources
        // without a France facet are filtered on the detail's country in readDetails.
        searchText: term,
      })
      total = Math.min(page.total ?? 0, 40)
      for (const listing of page.jobPostings ?? []) {
        if (!listing.externalPath || selectedPaths.has(listing.externalPath)) continue
        if (isStudentOpportunity(listing.title) || !permanentTitleMatch(listing.title)) continue
        permanent.set(listing.externalPath, listing)
      }
      offset += 20
    }
  }
  return {
    listed,
    listings: [
      ...selected,
      ...[...permanent.values()].map((listing) => ({ listing, permanent: true })),
    ],
  }
}

async function readDetails(
  config: Config,
  { listing, permanent }: { listing: Listing; permanent: boolean },
): Promise<ScrapedJob | undefined> {
  type Detail = {
    jobPostingInfo?: {
      id?: string
      title?: string
      jobDescription?: string
      startDate?: string
      location?: string
      additionalLocations?: string
      timeType?: string
      jobFamily?: string
      jobRequisitionId?: string
      country?: { descriptor?: string }
    }
  }
  const url = `${config.baseUrl}${listing.externalPath}`
  const result = await cachedDetail(url, () =>
    fetchJson<Detail>(url, {
      label: config.name,
      headers: { 'user-agent': 'MarketRadar/1.0' },
      spacingMs: SPACING,
    }),
  )
  const detail = result.jobPostingInfo ?? {}
  if (
    ['renault', 'deloitte'].includes(config.key) &&
    detail.country?.descriptor !== 'France'
  ) {
    return undefined
  }
  const title = clean(detail.title || listing.title)
  const description = htmlToText(detail.jobDescription)
  const service = clean(detail.jobFamily || config.sector)
  const businessArea = config.sector
  return {
    sourceKey: config.key,
    externalId: clean(detail.jobRequisitionId || detail.id || listing.bulletFields?.[0] || listing.externalPath),
    company: config.name,
    title,
    service,
    businessArea,
    // timeType ('Full time', 'Temps plein'…) is not a contract: never use it alone for student
    // offers, the UI's CDI filter matches 'full time'.
    contractType: permanent
      ? permanentContractLabel(clean(detail.timeType || listing.timeType))
      : /full.?time|part.?time|temps (?:plein|partiel|complet)/i.test(detail.timeType || listing.timeType || '')
        ? studentContractLabel(title)
        : clean(detail.timeType || listing.timeType || 'Stage / Alternance'),
    location: clean(detail.location || listing.locationsText || 'France'),
    url: `${config.publicUrl}${listing.externalPath}`,
    description,
    publishedAt: publishedDate(detail.startDate),
    ...scoreJob(title, service, businessArea, description),
  }
}

export async function scrapeWorkday(config: Config) {
  const careerSite = careerSiteCollectors[config.key]
  if (careerSite) {
    const { jobs, listed } = await careerSite()
    await persistJobs(config.key, config.name, jobs, listed)
    return
  }
  const { listings, listed } = await readListings(config)
  const jobs = (await mapWithConcurrency(listings, 1, (listing) => readDetails(config, listing))).filter(
    (job): job is ScrapedJob => Boolean(job),
  )
  await persistJobs(config.key, config.name, jobs, listed)
}
