import type { MutationCtx, QueryCtx } from '../_generated/server'

/** The Mac calls every 30 s: three missed calls and it counts as closed. */
const MAC_AWAKE = 90_000
const SEEN_EVERY = 20_000

const macState = (ctx: QueryCtx, profileId: string) =>
  ctx.db.query('macState').withIndex('by_profile', (q) => q.eq('profileId', profileId)).unique()

export async function isMacOnline(ctx: QueryCtx, profileId: string) {
  const state = await macState(ctx, profileId)
  return Boolean(state && Date.now() - state.seenAt < MAC_AWAKE)
}

export async function macSeen(ctx: MutationCtx, profileId: string) {
  const state = await macState(ctx, profileId)
  const now = Date.now()
  if (!state) await ctx.db.insert('macState', { profileId, seenAt: now })
  // Called more often than needed, it only reads.
  else if (now - state.seenAt >= SEEN_EVERY) await ctx.db.patch(state._id, { seenAt: now })
}
