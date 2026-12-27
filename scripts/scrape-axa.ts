import { clean, htmlToText, persistJobs, scoreJob } from './scrape-ca-cib'
import { collectionKind, permanentContractLabel, studentContractLabel } from './collection-policy'
import { axaFrance, collectFromSitemap } from './scrape-career-sites'
import { fetchJson } from './scrape-http'
import { publishedDate } from './published-at'

// Main channel: recrutement.axa.fr, AXA France's own career site.
// Complement: the group's site (careers.axa.com), hosted by Jibe, for the other French entities
// (GIE AXA, AXA Partners…). Jibe has been unreachable since 18/12/2026, so its failure is only
// logged. Its JSON API returns the full description with each offer, no detail calls.
// tags2 = contract ("Permanent contract", "Apprenticeship"…), tags3 = entity.
const SOURCE_KEY = 'axa'
const COMPANY = 'AXA'
const API = 'https://axa.jibeapply.com/api/jobs'
const PAGE = 100

type JibeJob = {
  data: {
    req_id: string
    slug: string
    title: string
    description?: string
    city?: string
    country?: string
    tags2?: string[]
    tags3?: string[]
    categories?: Array<{ name?: string }>
    apply_url?: string
    posted_date?: string
    meta_data?: { canonical_url?: string }
  }
}

async function readGroupOffers() {
  const offers: JibeJob['data'][] = []
  for (let page = 1; ; page += 1) {
    const { jobs, totalCount = 0 } = await fetchJson<{ jobs: JibeJob[]; totalCount?: number }>(
      `${API}?page=${page}&limit=${PAGE}&country=France`,
      { label: `${COMPANY} (site du groupe)`, timeoutMs: 10_000, attempts: 1 },
    )
    offers.push(...jobs.map((job) => job.data))
    if (!jobs.length || page * PAGE >= totalCount) return offers
  }
}

export async function scrapeAxa() {
  const { jobs, listed } = await collectFromSitemap(axaFrance)
  const seen = new Set(jobs.map((job) => job.externalId))
  const offers = await readGroupOffers().catch((error) => {
    console.warn(error instanceof Error ? error.message : String(error))
    return []
  })
  for (const offer of offers) {
    const title = clean(offer.title)
    const contract = clean(offer.tags2?.join(' · '))
    const kind = collectionKind({ title, text: contract, contract })
    if (!kind) continue
    const entity = clean(offer.tags3?.join(' · ')) || COMPANY
    if (/axa france/i.test(entity) || seen.has(offer.req_id)) continue
    const area = clean(offer.categories?.map((category) => category.name).join(' · '))
    const description = htmlToText(offer.description)
    jobs.push({
      sourceKey: SOURCE_KEY,
      externalId: offer.req_id || offer.slug,
      company: COMPANY,
      title,
      service: entity,
      businessArea: area,
      contractType:
        kind === 'permanent'
          ? permanentContractLabel(contract)
          : /stage|intern|altern|apprenti/i.test(contract)
            ? contract
            : studentContractLabel(title),
      location: clean([offer.city, offer.country].filter(Boolean).join(', ')),
      url: offer.meta_data?.canonical_url || offer.apply_url || `https://careers.axa.com/jobs/${offer.slug}`,
      description,
      publishedAt: publishedDate(offer.posted_date),
      ...scoreJob(title, entity, area, description),
    })
  }
  await persistJobs(SOURCE_KEY, COMPANY, jobs, listed)
}
