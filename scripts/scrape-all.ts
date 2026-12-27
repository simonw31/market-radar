import { preferredSources } from '../convex/lib/sources'
import { scrapeAmundi } from './scrape-amundi'
import { scrapeAxa } from './scrape-axa'
import { scrapeAmazon } from './scrape-amazon'
import { scrapeBnpParibas } from './scrape-bnp-paribas'
import { avatureSources, scrapeAvature } from './scrape-avature'
import { DatabaseBusyError, scrapeCaCib } from './scrape-ca-cib'
import { scrapeCapgemini } from './scrape-capgemini'
import { scrapeDassault } from './scrape-dassault'
import { scrapeGoldmanSachs } from './scrape-goldman-sachs'
import { scrapeGoogle } from './scrape-google'
import { scrapeJpmorgan } from './scrape-jpmorgan'
import { SourceError } from './scrape-http'
import { scrapeKpmg } from './scrape-kpmg'
import { scrapeLvmh } from './scrape-lvmh'
import { scrapeMicrosoft } from './scrape-microsoft'
import { scrapeNatixis } from './scrape-natixis'
import { oracleSources, scrapeOracle } from './scrape-oracle'
import { scrapeOrange } from './scrape-orange'
import { scrapePublicis } from './scrape-publicis'
import { scrapeSafran } from './scrape-safran'
import { scrapeSchneider } from './scrape-schneider'
import { scrapeSmartRecruiter, smartRecruiterSources } from './scrape-smartrecruiters'
import { scrapeSocieteGenerale } from './scrape-societe-generale'
import { scrapeStellantis } from './scrape-stellantis'
import { scrapeSuccessFactors, successFactorsSources } from './scrape-successfactors'
import { scrapeVinci } from './scrape-vinci'
import { scrapeWorkday, workdaySources } from './scrape-workday'

// [source key of convex/lib/sources.ts, name, connector]
const rawSources = [
  ['ca-cib', 'CA-CIB', scrapeCaCib],
  ['societe-generale', 'Société Générale', scrapeSocieteGenerale],
  ['bnp-paribas', 'BNP Paribas', scrapeBnpParibas],
  ['natixis', 'Natixis', scrapeNatixis],
  ['axa', 'AXA', scrapeAxa],
  ['jpmorgan', 'J.P. Morgan', scrapeJpmorgan],
  ['goldman-sachs', 'Goldman Sachs', scrapeGoldmanSachs],
  ['amundi', 'Amundi', scrapeAmundi],
  ['capgemini', 'Capgemini', scrapeCapgemini],
  ['amazon', 'Amazon / AWS', scrapeAmazon],
  ['kpmg', 'KPMG', scrapeKpmg],
  ['publicis', 'Publicis Groupe', scrapePublicis],
  ['stellantis', 'Stellantis', scrapeStellantis],
  ['google', 'Google', scrapeGoogle],
  ['microsoft', 'Microsoft', scrapeMicrosoft],
  ['orange', 'Orange', scrapeOrange],
  ['dassault-systemes', 'Dassault Systèmes', scrapeDassault],
  ['schneider-electric', 'Schneider Electric', scrapeSchneider],
  ['lvmh', 'LVMH', scrapeLvmh],
  ['safran', 'Safran', scrapeSafran],
  ['vinci', 'VINCI', scrapeVinci],
  ...avatureSources.map((source) => [source.sourceKey, source.name, () => scrapeAvature(source)] as const),
  ...smartRecruiterSources.map(
    (source) => [source.key, source.name, () => scrapeSmartRecruiter(source)] as const,
  ),
  ...workdaySources.map((source) => [source.key, source.name, () => scrapeWorkday(source)] as const),
  ...oracleSources.map((source) => [source.key, source.name, () => scrapeOracle(source)] as const),
  ...successFactorsSources.map(
    (source) => [source.key, source.name, () => scrapeSuccessFactors(source)] as const,
  ),
] as const

export const sources = rawSources.map(([sourceKey, name, scrape], index) => ({
  key: `${index + 1}-${name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-')}`,
  sourceKey,
  name,
  scrape,
}))

export type Source = (typeof sources)[number]

/** Told about every attempt, whoever started it: pace of the rounds and health of the source. */
type Observer = (source: Source, failure: { message: string; retryAt?: number; database?: boolean } | null) => Promise<void>
let observer: Observer | undefined
export function observeRuns(next: Observer) {
  observer = next
}

const inFlight = new Map<string, Promise<void>>()

/** Never two collections of the same source at once: a second caller waits for the first one. */
export function runSource(source: Source): Promise<void> {
  const current = inFlight.get(source.sourceKey)
  if (current) return current
  const run = (async () => {
    try {
      await source.scrape()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await observer?.(source, { message, retryAt: error instanceof SourceError ? error.retryAt : undefined, database: error instanceof DatabaseBusyError }).catch(logObserver)
      throw error
    }
    await observer?.(source, null).catch(logObserver)
  })().finally(() => inFlight.delete(source.sourceKey))
  inFlight.set(source.sourceKey, run)
  return run
}

const logObserver = (error: unknown) => console.error('Suivi de la source en échec', error instanceof Error ? error.message : error)

export type ScrapeProgress = {
  sourceKey: string
  sourceName: string
  status: 'visiting' | 'completed' | 'error'
  completedSources: number
  totalSources: number
  message: string
}

export async function scrapeAll(onProgress?: (progress: ScrapeProgress) => void | Promise<void>) {
  const failures: string[] = []
  let completedSources = 0
  // Priority sources first, and four at a time without waiting for the slowest of a group.
  const waiting = [...sources].sort((a, b) => Number(preferredSources.includes(b.sourceKey)) - Number(preferredSources.includes(a.sourceKey)))
  const readNext = async () => {
    for (let source = waiting.shift(); source; source = waiting.shift()) {
      await onProgress?.({
        sourceKey: source.key, sourceName: source.name, status: 'visiting', completedSources,
        totalSources: sources.length, message: `Ouverture de ${source.name} et lecture des annonces…`,
      })
      try {
        await runSource(source)
        completedSources += 1
        await onProgress?.({
          sourceKey: source.key, sourceName: source.name, status: 'completed', completedSources,
          totalSources: sources.length, message: `${source.name} normalisé et scoré.`,
        })
      } catch (error) {
        completedSources += 1
        const reason = error instanceof Error ? error.message : String(error)
        failures.push(`${source.name}: ${reason}`)
        await onProgress?.({
          sourceKey: source.key, sourceName: source.name, status: 'error', completedSources,
          totalSources: sources.length, message: `${source.name} en erreur : ${reason}`,
        })
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, readNext))
  if (failures.length) console.error(`Sources en erreur — ${failures.join(' | ')}`)
  if (failures.length === sources.length) throw new Error('Toutes les sources ont échoué')
  return { successes: sources.length - failures.length, failures }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  scrapeAll().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
