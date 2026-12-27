import { v } from 'convex/values'
import { mutation, query, type MutationCtx } from './_generated/server'
import { jobInput, storeOffer } from './jobs'
import { settleNewOffers } from './lib/alerting'
import { createTwinFinder, LINKEDIN, sameOffer } from './lib/duplicates'
import { createSorter } from './lib/matching'
import { patchState, sourceState } from './lib/sourceHealth'
import { sourceNames } from './lib/sources'

// Offers read in job alert emails (scripts/offer-mails.ts). They go through the same
// sorting and the same alerts as the career sites.

const DAY = 24 * 60 * 60 * 1000
/** An email never says that an offer is over. */
const OLD = 30 * DAY

export const state = query({
  args: {},
  handler: async (ctx) => {
    const saved = await ctx.db.query('mailState').withIndex('by_key', (q) => q.eq('key', 'offres')).unique()
    return { lastUid: saved?.lastUid ?? null, uidValidity: saved?.uidValidity ?? null }
  },
})

export const saveState = mutation({
  args: { lastUid: v.optional(v.number()), uidValidity: v.optional(v.number()), scanned: v.optional(v.number()), lastError: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const saved = await ctx.db.query('mailState').withIndex('by_key', (q) => q.eq('key', 'offres')).unique()
    const values = { ...args, scanned: (saved?.scanned ?? 0) + (args.scanned ?? 0), lastCheckAt: Date.now(), lastError: args.lastError }
    if (saved) await ctx.db.patch(saved._id, values)
    else await ctx.db.insert('mailState', { key: 'offres', ...values })
    return null
  },
})

/** The offers of one email. Safe to send twice. Returns how many were new. */
export const record = mutation({
  args: { jobs: v.array(jobInput) },
  handler: async (ctx, { jobs }) => {
    const now = Date.now()
    const sorter = await createSorter(ctx)
    const twins = createTwinFinder(ctx)
    const added = new Map<string, number>()
    const stored: typeof jobs = []
    for (const job of jobs) {
      const { sourceKey } = job
      if (sourceKey !== LINKEDIN && !sourceNames[sourceKey]) throw new Error(`Source inconnue : ${sourceKey}`)
      const existing = await ctx.db
        .query('jobs')
        .withIndex('by_source_external', (q) => q.eq('sourceKey', sourceKey).eq('externalId', job.externalId))
        .unique()
      const twin = sourceKey === LINKEDIN ? await twins.known(job) : null
      const shown = twin ?? existing
      if (shown) {
        // Repeated in another email: still there. A site's own offers are left to its connector.
        if (shown.channel && (shown.active || !twin)) {
          await ctx.db.patch(shown._id, { lastSeenAt: now, active: true })
          if (!shown.active && sorter.active) await sorter.sort({ ...shown, active: true })
        }
        continue
      }
      // The same job is often posted twice, with two numbers.
      if (sourceKey === LINKEDIN && stored.some((other) => sameOffer(other, job))) continue
      stored.push(job)
      await storeOffer(ctx, { sorter, twins, job, seenAt: now, channel: sourceKey === LINKEDIN ? LINKEDIN : 'mail' })
      added.set(sourceKey, (added.get(sourceKey) ?? 0) + 1)
    }
    await sorter.flush()
    for (const [key, count] of added) await settle(ctx, key, count, now)
    return [...added.values()].reduce((sum, count) => sum + count, 0)
  },
})

/** Weeks may pass between two emails: only the very first ones are gathered in one summary. */
async function settle(ctx: MutationCtx, key: string, count: number, now: number) {
  if (key !== LINKEDIN) return await settleNewOffers(ctx, key, false)
  const saved = await sourceState(ctx, key)
  const first = !saved?.lastSuccessAt || saved.summaryAt !== undefined
  await patchState(ctx, key, {
    lastSuccessAt: now,
    lastCount: first ? (saved?.lastCount ?? 0) + count : count,
    ...(first ? { summaryAt: now } : {}),
  })
  await settleNewOffers(ctx, key, first)
}

/** Once a day: offers no email has mentioned for a month leave the list. */
export const expire = mutation({
  args: { sourceKeys: v.array(v.string()) },
  handler: async (ctx, { sourceKeys }) => {
    const sorter = await createSorter(ctx)
    let closed = 0
    for (const key of sourceKeys) {
      const active = await ctx.db.query('jobs').withIndex('by_source_active', (q) => q.eq('sourceKey', key).eq('active', true)).take(1000)
      for (const job of active) {
        if (!job.channel || job.lastSeenAt > Date.now() - OLD) continue
        await ctx.db.patch(job._id, { active: false, updatedAt: Date.now() })
        if (sorter.active) await sorter.sort({ ...job, active: false })
        closed += 1
      }
    }
    await sorter.flush()
    return closed
  },
})
