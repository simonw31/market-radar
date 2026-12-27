import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { mutation, type MutationCtx } from './_generated/server'
import { alertOffers, insertAlert, markAlerted, ring, uniqueOffers } from './lib/alerting'
import { healthText, returnText } from './lib/alertText'
import { quietOf, sharedSettings } from './lib/alertSettings'
import { isQuiet, parisTime } from './lib/clock'
import { resumeRebuilds, syncPipeline } from './lib/matching'
import { addLink } from './lib/phoneLinks'
import { loadProfiles } from './lib/profiles'
import { silentSources } from './lib/sourceHealth'
import { sourceLabel } from './lib/sources'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const HEALTH_HOUR = 8
/** The next tick may be a little late. */
const NEXT_TICK = 75 * 1000
/** Past this age, a notification that never got through is no longer news. */
const PUSH_GIVE_UP = 12 * HOUR

const waiting = (ctx: MutationCtx, pending: string) =>
  ctx.db.query('matches').withIndex('by_pending', (q) => q.eq('pending', pending)).collect()

/** Several sources often come back together (restart, long outage): one summary for all. */
async function summarize(ctx: MutationCtx, now: number) {
  const back = await ctx.db.query('sourceStates').withIndex('by_summary', (q) => q.gt('summaryAt', 0)).collect()
  if (!back.length) return
  const times = back.map((state) => state.summaryAt ?? now)
  if (now - Math.max(...times) < 5 * MINUTE && now - Math.min(...times) < 20 * MINUTE) return
  const rows: Doc<'matches'>[] = await waiting(ctx, 'resume')
  const offers = uniqueOffers(rows)
  if (offers.length) {
    const sources = back
      .map((state) => ({
        name: sourceLabel(state.key),
        count: state.lastCount ?? 0,
        wanted: offers.filter((offer) => offer.sourceKey === state.key).length,
      }))
      .filter((source) => source.wanted)
      .sort((a, b) => b.wanted - a.wanted)
    await insertAlert(ctx, { kind: 'resume', text: returnText(sources, offers), jobIds: offers.map((offer) => offer.jobId) })
    await markAlerted(ctx, rows)
  }
  for (const state of back) await ctx.db.patch(state._id, { summaryAt: undefined })
}

/**
 * Every minute, from the worker: hourly digest, summaries, daily health check, and the
 * notifications to push. `phone`: is ntfy configured?
 */
export const tick = mutation({
  args: { phone: v.boolean() },
  handler: async (ctx, { phone }) => {
    const now = Date.now()
    // Does nothing, except after an update that sorts offers in another way.
    await syncPipeline(ctx, await loadProfiles(ctx))
    await resumeRebuilds(ctx, now)
    // No opinion in time: the rules decide. The next tick would be too late.
    await ring(ctx, (await waiting(ctx, 'avis')).filter((row) => (row.waitUntil ?? 0) - now <= NEXT_TICK))
    const settings = await sharedSettings(ctx)
    const state = await ctx.db.query('alertState').withIndex('by_key', (q) => q.eq('key', 'alerts')).unique()
    const changes: { lastDigestAt?: number; lastHealthDay?: string; phoneConfigured?: boolean } = {}
    if (state?.phoneConfigured !== phone) changes.phoneConfigured = phone
    if (!isQuiet(now, quietOf(settings))) {
      await summarize(ctx, now)

      if (now - (state?.lastDigestAt ?? 0) >= HOUR) {
        const rows = await waiting(ctx, 'groupe')
        if (rows.length) {
          await alertOffers(ctx, rows)
          changes.lastDigestAt = now
        }
      }

      const { day, hour } = parisTime(now)
      if (hour >= HEALTH_HOUR && state?.lastHealthDay !== day) {
        const problems = await silentSources(ctx, now)
        if (problems.length) {
          await insertAlert(ctx, { kind: 'sante', text: healthText(problems) })
          changes.lastHealthDay = day
        }
      }
    }
    if (Object.keys(changes).length) {
      if (state) await ctx.db.patch(state._id, changes)
      else await ctx.db.insert('alertState', { key: 'alerts', ...changes })
    }

    const due = await ctx.db
      .query('alerts')
      .withIndex('by_push', (q) => q.eq('push', 'a_envoyer').lte('pushAt', now))
      .take(10)
    const out = []
    for (const alert of due) {
      if (!phone || !settings.phoneEnabled) await ctx.db.patch(alert._id, { push: 'sans_telephone' })
      else if (now - alert.at > PUSH_GIVE_UP) await ctx.db.patch(alert._id, { push: 'abandonnee' })
      else out.push({ id: alert._id, kind: alert.kind, page: Boolean(alert.profileId && alert.jobIds.length === 1), ...alert.phone })
    }
    return out
  },
})

/**
 * Opens the page of one offer to the phone. The worker draws the token and only gives its
 * fingerprint: no function ever returns a token, and the database does not hold any.
 */
export const openPage = mutation({
  args: { id: v.id('alerts'), hash: v.string() },
  handler: async (ctx, { id, hash }) => {
    const alert = await ctx.db.get(id)
    const jobId = alert?.jobIds[0]
    if (alert?.push !== 'a_envoyer' || !alert.profileId || !jobId || alert.jobIds.length !== 1) throw new Error('Alerte sans fiche')
    await addLink(ctx, { hash, profileId: alert.profileId, jobId })
    return null
  },
})

export const pushed = mutation({
  args: { id: v.id('alerts'), ok: v.boolean() },
  handler: async (ctx, { id, ok }) => {
    const alert = await ctx.db.get(id)
    if (alert?.push !== 'a_envoyer') return null
    const attempts = alert.attempts + 1
    await ctx.db.patch(id, ok ? { push: 'envoyee', attempts } : { attempts, pushAt: Date.now() + Math.min(HOUR, 2 ** attempts * MINUTE) })
    return null
  },
})
