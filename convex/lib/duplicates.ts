import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { normalize } from './scoring'
import { sourceNames } from './sources'

// The same offer often comes twice: on the company's site and in a LinkedIn email.

type Offer = { company: string; title: string; location: string }

const words = (value: string) => normalize(value).split(/[^a-z0-9+#]+/).filter(Boolean)

const COMPANY_NOISE = new Set(['groupe', 'group', 'france', 'en', 'sa', 'sas', 'se', 'the'])
const companyWords = (value: string) => {
  const all = words(value)
  const useful = all.filter((word) => !COMPANY_NOISE.has(word))
  return useful.length ? useful : all
}

export function sameCompany(a: string, b: string) {
  const [short, long] = [companyWords(a), companyWords(b)].sort((x, y) => x.length - y.length)
  if (!short?.length || !long) return false
  if (short.every((word, index) => long[index] === word)) return true
  // "JPMorganChase" and "J.P. Morgan"
  const [x, y] = [short.join(''), long.join('')].sort((p, q) => p.length - q.length)
  return Boolean(x && y && x.length >= 6 && y.startsWith(x))
}

const TITLE_NOISE = new Set(
  'stage stagiaire stages stg internship intern alternance alternant alternante apprenti apprentie apprentissage apprentice contrat offre h f m x d w hf fh mf fm de du des la le les l d et and of the en a au aux pour chez un une mois months 2026 2027 2028'.split(' '),
)
const titleWords = (value: string) => {
  const all = new Set(words(value))
  const useful = new Set([...all].filter((word) => !TITLE_NOISE.has(word)))
  return useful.size ? useful : all
}

export function sameTitle(a: string, b: string) {
  const [x, y] = [titleWords(a), titleWords(b)]
  const common = [...x].filter((word) => y.has(word)).length
  return common / (x.size + y.size - common) >= 0.75
}

const kind = (title: string) => (/alternan|apprenti|apprentice/.test(normalize(title)) ? 'alternance' : /\bstage|\bstagiaire|\bstg\b|\bintern/.test(normalize(title)) ? 'stage' : null)

const CITIES = 'paris lyon marseille toulouse lille nantes bordeaux nice rennes strasbourg grenoble montpellier london londres'.split(' ')
const cities = (location: string) => CITIES.filter((city) => words(location).includes(city))

/** Same company, close title, and nothing that says they are two jobs. */
export function sameOffer(a: Offer, b: Offer) {
  if (!sameCompany(a.company, b.company) || !sameTitle(a.title, b.title)) return false
  const [kindA, kindB] = [kind(a.title), kind(b.title)]
  if (kindA && kindB && kindA !== kindB) return false
  const [cityA, cityB] = [cities(a.location), cities(b.location)]
  return !cityA.length || !cityB.length || cityA.some((city) => cityB.includes(city))
}

export const LINKEDIN = 'linkedin'
/** Published again much later, it is a new offer. */
const RECENT = 60 * 24 * 60 * 60 * 1000

/** Offers already known that a LinkedIn email may repeat, read once per company. */
export function createTwinFinder(ctx: MutationCtx) {
  const lists = new Map<string, Promise<Doc<'jobs'>[]>>()
  const load = (sourceKey: string) => {
    const known = lists.get(sourceKey)
    if (known) return known
    const read = async () => {
      const list = (active: boolean) =>
        ctx.db.query('jobs').withIndex('by_source_active', (q) => q.eq('sourceKey', sourceKey).eq('active', active)).order('desc')
      // Offers that left the company's site recently are over there too.
      const closed = sourceKey === LINKEDIN ? [] : await list(false).take(300)
      return [...(await list(true).take(1000)), ...closed.filter((job) => job.lastSeenAt > Date.now() - RECENT)]
    }
    const reading = read()
    lists.set(sourceKey, reading)
    return reading
  }
  const same = (offer: Offer, job: Doc<'jobs'>) =>
    sameOffer(offer, job) || sameOffer(offer, { ...job, company: sourceNames[job.sourceKey] ?? job.company })

  return {
    /** The offer on the company's own site, or already seen in another email. */
    async known(offer: Offer & { externalId: string }) {
      const keys = Object.keys(sourceNames).filter((key) => (sourceNames[key] ?? '').split('/').some((name) => sameCompany(name, offer.company)))
      for (const key of [...keys, LINKEDIN]) {
        const twin = (await load(key)).find((job) => !(key === LINKEDIN && job.externalId === offer.externalId) && same(offer, job))
        if (twin) return twin
      }
      return null
    },
    /** The LinkedIn copy of an offer that now appears on the company's site. */
    async copy(job: Doc<'jobs'>) {
      return (await load(LINKEDIN)).find((other) => same(other, job)) ?? null
    },
    forget: () => lists.delete(LINKEDIN),
  }
}

/** The company's site wins: it has the description. What was decided on the copy follows. */
export async function absorbCopy(ctx: MutationCtx, copy: Doc<'jobs'>, job: Doc<'jobs'>) {
  for (const row of await ctx.db.query('matches').withIndex('by_job', (q) => q.eq('jobId', copy._id)).collect()) {
    await ctx.db.patch(row._id, { jobId: job._id })
  }
  for (const application of await ctx.db.query('applications').withIndex('by_job', (q) => q.eq('jobId', copy._id)).collect()) {
    await ctx.db.patch(application._id, { jobId: job._id })
  }
  await ctx.db.patch(copy._id, { active: false, updatedAt: Date.now() })
}
