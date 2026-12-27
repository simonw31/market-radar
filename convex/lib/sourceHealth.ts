import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { settleNewOffers } from './alerting'
import { sourceDirectory } from './sources'

const HOUR = 60 * 60 * 1000
/** Silent longer than this: its new offers come back as one summary. */
const LONG_SILENCE = 48 * HOUR
const PROBLEM_AFTER = 24 * HOUR
/** A source that kept 1 or 2 offers for us may well have none for a while. */
const USUALLY_SOME = 3
/** Zero for a week is the new normal, not a breakdown. */
const FORGET_ZERO = 7 * 24 * HOUR

type State = Doc<'sourceStates'>

export async function sourceState(ctx: QueryCtx, key: string) {
  return await ctx.db.query('sourceStates').withIndex('by_key', (q) => q.eq('key', key)).unique()
}

export async function patchState(ctx: MutationCtx, key: string, values: Partial<Omit<State, '_id' | '_creationTime' | 'key'>>) {
  const existing = await sourceState(ctx, key)
  if (existing) await ctx.db.patch(existing._id, values)
  else await ctx.db.insert('sourceStates', { key, ...values })
}

/** Sources collected before this table existed: their history is in crawlRuns. */
export async function lastSuccessfulRun(ctx: QueryCtx, key: string, except?: Id<'crawlRuns'>) {
  const runs = await ctx.db.query('crawlRuns').withIndex('by_source_started', (q) => q.eq('sourceKey', key)).order('desc').take(20)
  return runs.find((run) => run.status === 'success' && run._id !== except) ?? null
}

/** End of a successful collection: health, then alerts for what is new. */
export async function recordSuccess(ctx: MutationCtx, key: string, count: number, runId?: Id<'crawlRuns'>) {
  const now = Date.now()
  const state = await sourceState(ctx, key)
  const known = state?.lastSuccessAt ? null : await lastSuccessfulRun(ctx, key, runId)
  const previousAt = state?.lastSuccessAt ?? known?.finishedAt
  const previousCount = state?.lastCount ?? known?.discovered
  const silent = !previousAt || now - previousAt > LONG_SILENCE || state?.summaryAt !== undefined
  await patchState(ctx, key, {
    lastAttemptAt: now,
    lastSuccessAt: now,
    lastCount: count,
    usualCount: count || (state?.usualCount ?? previousCount),
    zeroSince: count ? undefined : (state?.zeroSince ?? now),
    failingSince: undefined,
    errors: undefined,
    error: undefined,
    // It answers again: a suspension or a block is over.
    ...(count ? { declared: undefined, until: undefined, note: undefined } : {}),
    ...(silent ? { summaryAt: now } : {}),
  })
  await settleNewOffers(ctx, key, silent)
}

export type SourceStatus = 'ok' | 'erreur' | 'vide' | 'suspendue' | 'bloquee'

export function isDeclared(state: Pick<State, 'declared' | 'until'> | null | undefined, now: number) {
  if (state?.declared === 'bloquee') return true
  return state?.declared === 'suspendue' && (!state.until || state.until > now)
}

export function statusOf(state: State | null, now: number): SourceStatus {
  if (state && isDeclared(state, now)) return state.declared === 'bloquee' ? 'bloquee' : 'suspendue'
  if (state?.failingSince) return 'erreur'
  return state?.lastCount === 0 ? 'vide' : 'ok'
}

/** Sources that used to return offers and have been silent for a day, without a known reason. */
export async function silentSources(ctx: QueryCtx, now: number) {
  const states = new Map((await ctx.db.query('sourceStates').collect()).map((state) => [state.key, state]))
  const problems: Array<{ name: string; since: number; empty: boolean }> = []
  for (const source of sourceDirectory) {
    const state = states.get(source.key)
    if (!state?.usualCount || source.unavailable || isDeclared(state, now)) continue
    if (state.failingSince) {
      // Time spent in a declared suspension does not count.
      const since = Math.max(state.failingSince, state.until ?? 0)
      if (now - since >= PROBLEM_AFTER) problems.push({ name: source.name, since, empty: false })
    } else if (state.zeroSince && state.usualCount >= USUALLY_SOME) {
      const age = now - state.zeroSince
      if (age >= PROBLEM_AFTER && age < FORGET_ZERO) problems.push({ name: source.name, since: state.zeroSince, empty: true })
    }
  }
  return problems.sort((a, b) => a.since - b.since)
}
