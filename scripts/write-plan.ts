import { createHash } from 'node:crypto'
import type { ScrapedJob } from './scrape-ca-cib'

// Priority sources are read every half hour and hardly change in between: once a full run
// has been written, only the differences are sent to the database.

/** Everything is written again now and then, so the database cannot drift for long. */
const FULL_WRITE_EVERY = 20 * 3_600_000

type Written = { fullAt: number; offers: Map<string, string> }
const written = new Map<string, Written>()

const fingerprint = (job: ScrapedJob) => createHash('sha1').update(JSON.stringify(job)).digest('base64')

/**
 * What to send for this run. `gone` is absent for a full run (the database then finds by itself
 * the offers that left). Call `commit` once everything is stored.
 */
export function planWrite(sourceKey: string, collected: ScrapedJob[], now = Date.now()) {
  // The same offer may come out of two searches: the last one read wins, as in the database.
  const jobs = [...new Map(collected.map((job) => [job.externalId, job])).values()]
  const offers = new Map(jobs.map((job) => [job.externalId, fingerprint(job)]))
  const known = written.get(sourceKey)
  const light = known && now - known.fullAt < FULL_WRITE_EVERY ? known : undefined
  return {
    toSend: light ? jobs.filter((job) => light.offers.get(job.externalId) !== offers.get(job.externalId)) : jobs,
    gone: light ? [...light.offers.keys()].filter((id) => !offers.has(id)) : undefined,
    commit: () => {
      written.set(sourceKey, { fullAt: light?.fullAt ?? now, offers })
    },
  }
}
