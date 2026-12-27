import { v } from 'convex/values'
import { internalMutation, mutation, query } from './_generated/server'
import { patchState, sourceState } from './lib/sourceHealth'
import { sourceNames } from './lib/sources'

/** What the worker needs to resume its rounds after a restart. */
export const pace = query({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query('sourceStates').collect()).map((state) => ({
      key: state.key,
      nextAttemptAt: state.nextAttemptAt ?? null,
      errors: state.errors ?? 0,
      declared: state.declared ?? null,
      until: state.until ?? null,
    })),
})

/** End of an attempt. A success is already recorded by jobs.finishRun, with its offers. */
export const attempted = mutation({
  args: { key: v.string(), error: v.optional(v.string()), nextAttemptAt: v.optional(v.number()) },
  handler: async (ctx, { key, error, nextAttemptAt }) => {
    const now = Date.now()
    const state = await sourceState(ctx, key)
    await patchState(ctx, key, {
      ...(nextAttemptAt ? { nextAttemptAt } : {}),
      ...(error
        ? { lastAttemptAt: now, failingSince: state?.failingSince ?? now, errors: (state?.errors ?? 0) + 1, error: error.slice(0, 500) }
        : {}),
    })
    // The sources screen reads crawlRuns. One line when a breakdown starts is enough.
    if (error && !state?.failingSince) {
      const last = await ctx.db.query('crawlRuns').withIndex('by_source_started', (q) => q.eq('sourceKey', key)).order('desc').first()
      if (last?.status !== 'error') {
        await ctx.db.insert('crawlRuns', {
          sourceKey: key,
          startedAt: now,
          finishedAt: now,
          status: 'error',
          discovered: last?.discovered ?? 0,
          relevant: last?.relevant ?? 0,
          error: error.slice(0, 500),
        })
      }
    }
    return null
  },
})

/**
 * Known problem, so no health alert (the source is still tried from time to time):
 *   npx convex run sources:declare '{"keys":["ca-cib"],"status":"suspendue","until":"2027-01-05"}'
 * "ok" lifts it. A source that returns offers again lifts it by itself.
 */
export const declare = internalMutation({
  args: {
    keys: v.array(v.string()),
    status: v.union(v.literal('suspendue'), v.literal('bloquee'), v.literal('ok')),
    // YYYY-MM-DD, the day it should be back.
    until: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { keys, status, until, note }) => {
    const back = until === undefined ? undefined : Date.parse(until)
    if (back !== undefined && !(back > 0)) throw new Error('Date attendue au format AAAA-MM-JJ')
    if (status === 'suspendue' && !back) throw new Error('Indique la date de reprise (until)')
    for (const key of keys) if (!sourceNames[key]) throw new Error(`Source inconnue : ${key}`)
    for (const key of keys) {
      await patchState(ctx, key, {
        declared: status === 'ok' ? undefined : status,
        until: status === 'suspendue' ? back : undefined,
        note: status === 'ok' ? undefined : note,
      })
    }
    return keys.length
  },
})
