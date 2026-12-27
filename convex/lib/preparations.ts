import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { insertAlert } from './alerting'
import { failedText, readyText } from './alertText'
import { parisEpoch, parisTime } from './clock'
import { displayCompany } from './sources'

/** The Mac calls every 30 s: three missed calls and it counts as closed. */
const MAC_AWAKE = 90_000
const SEEN_EVERY = 20_000
const PER_DAY = 20
const DAY = 24 * 60 * 60 * 1000

export const isRunning = (status: string) => status === 'demandee' || status === 'en_cours'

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

type Offer = { profileId: string; jobId: Id<'jobs'> }

export async function latestPreparation(ctx: QueryCtx, { profileId, jobId }: Offer) {
  return await ctx.db
    .query('preparations')
    .withIndex('by_offer', (q) => q.eq('profileId', profileId).eq('jobId', jobId))
    .order('desc')
    .first()
}

/** `null` when accepted, else why not. Asking twice is asking once. */
export async function askPreparation(ctx: MutationCtx, offer: Offer): Promise<'mac' | 'limite' | null> {
  const latest = await latestPreparation(ctx, offer)
  if (latest && isRunning(latest.status)) return null
  if (!(await isMacOnline(ctx, offer.profileId))) return 'mac'
  const now = Date.now()
  const today = await ctx.db
    .query('preparations')
    .withIndex('by_requested', (q) => q.eq('profileId', offer.profileId).gte('requestedAt', parisEpoch(parisTime(now).day)))
    .take(PER_DAY)
  if (today.length >= PER_DAY) return 'limite'
  await ctx.db.insert('preparations', { ...offer, status: 'demandee', requestedAt: now, at: now })
  return null
}

export async function cancelPreparation(ctx: MutationCtx, offer: Offer) {
  const latest = await latestPreparation(ctx, offer)
  if (latest && isRunning(latest.status)) await ctx.db.patch(latest._id, { status: 'annulee', at: Date.now(), message: undefined })
}

const withStatus = (ctx: QueryCtx, profileId: string, status: string, since = 0) =>
  ctx.db
    .query('preparations')
    .withIndex('by_status', (q) => q.eq('profileId', profileId).eq('status', status).gte('at', since))
    .take(100)

/** Work for the Mac. What it already took comes again, so that a cut loses nothing. */
export async function macWork(ctx: QueryCtx, profileId: string) {
  const running = [...(await withStatus(ctx, profileId, 'en_cours')), ...(await withStatus(ctx, profileId, 'demandee'))]
  const cancelled = await withStatus(ctx, profileId, 'annulee', Date.now() - 7 * DAY)
  return {
    requests: running.sort((a, b) => a.requestedAt - b.requestedAt).map(({ _id, jobId, requestedAt }) => ({ id: _id, jobId, at: requestedAt })),
    cancelled: cancelled.map(({ _id }) => _id),
  }
}

/** News from the Mac. Finished or cancelled is final: late or repeated news change nothing. */
export async function movePreparation(ctx: MutationCtx, request: Doc<'preparations'>, status: 'en_cours' | 'prete' | 'erreur', said: string | undefined) {
  if (!isRunning(request.status)) return
  const message = said?.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined
  if (request.status === status && (message === undefined || message === request.message)) return
  await ctx.db.patch(request._id, { status, message, at: Date.now() })
  if (status === 'en_cours') return
  const job = await ctx.db.get(request.jobId)
  if (!job) return
  const offer = { company: displayCompany(job), title: job.title, url: job.url }
  const texts = status === 'prete' ? { text: readyText(offer) } : failedText(offer, message)
  await insertAlert(ctx, {
    kind: status === 'prete' ? 'prete' : 'preparation_erreur',
    ...texts,
    jobIds: [request.jobId],
    urgent: true,
    profileId: request.profileId,
  })
}
