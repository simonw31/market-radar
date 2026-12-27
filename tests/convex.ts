import { convexTest } from 'convex-test'
import schema from '../convex/schema'

// convex-test finds the functions through this map (vitest would build it by itself).
const modules = {
  './convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  './convex/alerts.ts': () => import('../convex/alerts'),
  './convex/applications.ts': () => import('../convex/applications'),
  './convex/candidates.ts': () => import('../convex/candidates'),
  './convex/drafts.ts': () => import('../convex/drafts'),
  './convex/jobs.ts': () => import('../convex/jobs'),
  './convex/offerMails.ts': () => import('../convex/offerMails'),
  './convex/operations.ts': () => import('../convex/operations'),
  './convex/pipeline.ts': () => import('../convex/pipeline'),
  './convex/settings.ts': () => import('../convex/settings'),
  './convex/sources.ts': () => import('../convex/sources'),
  './convex/tracking.ts': () => import('../convex/tracking'),
  './convex/workflows.ts': () => import('../convex/workflows'),
}

export const database = () => convexTest(schema, modules)
export type Database = ReturnType<typeof database>

export const PROFILE = 'etudiant'

/** Saturday 6 March 2027, 10:00 in Paris. */
export const MORNING = Date.parse('2027-03-06T09:00:00Z')
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export const profile = {
  id: PROFILE,
  name: 'Étudiant',
  email: 'etudiant@example.com',
  enabled: true,
  frequency: 'daily',
  weekday: 1,
  hour: 6,
  contractTypes: ['Stage', 'Alternance'],
  targetKeywords: ['data', 'IT'],
  weights: { tech: 50, market: 30, fit: 20 },
}

export const availabilities = [
  { contract: 'Stage', startDate: '2027-06-01', endDate: '2027-08-31' },
  { contract: 'Alternance', startDate: '2027-09-01', months: 12 },
]

/** An offer as a connector sends it. P1 by default, and right on the dates. */
export function offer(externalId: string, values: Record<string, unknown> = {}) {
  return {
    sourceKey: 'natixis',
    externalId,
    company: 'Natixis',
    title: `Stage Data Analyst ${externalId}`,
    service: 'Global Markets',
    businessArea: 'Marchés',
    contractType: 'Stage',
    location: 'Paris',
    url: `https://example.com/offres/${externalId}`,
    description: 'Stage de 3 mois à partir du 1er juin 2027.',
    skills: ['Python', 'SQL'],
    categories: ['Data / IA'],
    techScore: 5,
    marketScore: 5,
    fitScore: 5,
    totalScore: 100,
    priority: 'P1',
    relevant: true,
    ...values,
  }
}

/** Relevant but not urgent. */
export const second = (externalId: string, values = {}) => offer(externalId, { techScore: 3, marketScore: 2, ...values })
