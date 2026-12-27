import {
  clean,
  htmlToText,
  persistJobs,
  scoreJob,
  type ScrapedJob,
} from './scrape-ca-cib'
import {
  collectionKind,
  permanentContractLabel,
  permanentSearchTerms,
  wantsPermanent,
} from './collection-policy'
import { fetchJson } from './scrape-http'

const SOURCE_KEY = 'capgemini'
const COMPANY = 'Capgemini'
const API_URL = 'https://cg-jobstream-api.azurewebsites.net/api/job-search'
const searchTerms = ['stage', 'alternance', 'apprenti', 'apprentissage']

type CapgeminiJob = {
  id: string
  title?: string
  brand?: string
  contract_type?: string
  experience_level?: string
  location?: string
  professional_communities?: string
  department?: string
  description?: string
  description_stripped?: string
  apply_job_url?: string
}

async function fetchJobs(term: string, size = 500) {
  const params = new URLSearchParams({
    page: '1',
    size: String(size),
    country_code: 'fr-fr',
    search: term,
  })
  // Same API as Capgemini's own search page: when it is down, their page is empty too.
  return await fetchJson<{ data?: CapgeminiJob[] }>(`${API_URL}?${params}`, {
    label: COMPANY,
    headers: { 'user-agent': 'MarketRadar/1.0' },
    attempts: 2,
    spacingMs: 1_000,
  })
}

function normalizeJob(job: CapgeminiJob, permanent = false): ScrapedJob {
  const title = clean(job.title)
  const service = clean(job.professional_communities || job.department || job.brand || COMPANY)
  const businessArea = clean([job.brand, job.department].filter(Boolean).join(' · '))
  const description = clean(job.description_stripped || htmlToText(job.description))
  return {
    sourceKey: SOURCE_KEY,
    externalId: job.id,
    company: clean(job.brand || COMPANY),
    title,
    service,
    businessArea,
    contractType: permanent
      ? permanentContractLabel(
          clean([job.contract_type, job.experience_level].filter(Boolean).join(' · ')),
        )
      : clean([job.contract_type, job.experience_level].filter(Boolean).join(' · ')),
    location: clean(job.location || 'France'),
    url: job.apply_job_url || 'https://www.capgemini.com/fr-fr/carrieres/',
    description,
    ...scoreJob(title, service, businessArea, description),
  }
}

export async function scrapeCapgemini() {
  const results: Array<{ data?: CapgeminiJob[] }> = []
  for (const term of searchTerms) results.push(await fetchJobs(term))
  // Permanent roles: one extra search per CDI-profile keyword, capped at 50 results.
  if (wantsPermanent()) {
    for (const term of permanentSearchTerms()) results.push(await fetchJobs(term, 50))
  }
  const listings = new Map<string, CapgeminiJob>()
  for (const result of results) {
    for (const job of result.data ?? []) listings.set(job.id, job)
  }
  const jobs = [...listings.values()].flatMap((job) => {
    const kind = collectionKind({
      title: job.title ?? '',
      text: job.contract_type,
      contract: job.contract_type,
    })
    return kind ? [normalizeJob(job, kind === 'permanent')] : []
  })
  await persistJobs(SOURCE_KEY, COMPANY, jobs, listings.size)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  scrapeCapgemini().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
