import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { alertSettings, fromMail, type AlertSettings } from './alertSettings'
import { parisTime } from './clock'
import { isMacOnline } from './mac'

// Claude reads the best offers again, on the Mac. The rules stay first: they are immediate.

export type Review = NonNullable<Doc<'matches'>['review']>

export const REVIEWS_PER_DAY = 120
export const REVIEW_BATCH = 10
/** How long an alert waits for a review. */
export const REVIEW_WAIT = 3 * 60_000

const MIN_SCORE = 55
/** Judged on its title alone, an offer read in an email never scores high. */
const MIN_MAIL_SCORE = 30

/** Fingerprint of what Claude reads (cyrb53): not a secret, only "did the text change?". */
export function textHash(title: string, description: string) {
  const text = `${title}\n${description}`.replace(/\s+/g, ' ').trim()
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

/** Descriptions used to be stored up to there, plus a few passages about dates. */
const OLD_LENGTH = 3500
const OLD_MAX = 4200

export const wasCut = (description: string) => description.length >= OLD_LENGTH && description.length <= OLD_MAX

/** The same text, of which more is kept now. */
export const isLonger = (before: string, after: string) =>
  wasCut(before) && after.length > before.length && after.startsWith(before.slice(0, OLD_LENGTH))

type Candidate = Pick<Doc<'matches'>, 'active' | 'triage' | 'fit' | 'channel' | 'ruleScore' | 'hash' | 'review' | 'firstSeenAt' | 'pending'>

const ALERT_FIRST = 1e14

/**
 * Place in the queue, written with the offer so that reading the queue only reads the offers it
 * returns: those whose alert waits, then the most recent. Absent: nothing to review.
 */
export function reviewRank(offer: Candidate, settings: AlertSettings) {
  const { ruleScore = 0, hash } = offer
  if (!offer.active || offer.triage !== 'nouveau' || !hash || offer.review?.hash === hash) return undefined
  const wanted =
    offer.fit === 'ne_colle_pas'
      ? settings.outOfDatesEnabled && ruleScore >= settings.outOfDatesMinScore
      : ruleScore >= (fromMail(offer) ? MIN_MAIL_SCORE : MIN_SCORE)
  return wanted ? offer.firstSeenAt + (offer.pending ? ALERT_FIRST : 0) : undefined
}

/** Once announced, an offer has no alert waiting any more. */
export const withoutAlert = (rank: number | undefined) => (rank === undefined ? undefined : rank % ALERT_FIRST)

async function reviewDay(ctx: QueryCtx, profileId: string) {
  return await ctx.db.query('reviewDays').withIndex('by_profile', (q) => q.eq('profileId', profileId)).unique()
}

export async function reviewsToday(ctx: QueryCtx, profileId: string) {
  const saved = await reviewDay(ctx, profileId)
  return saved?.day === parisTime(Date.now()).day ? saved.done : 0
}

export async function countReviews(ctx: MutationCtx, profileId: string, done: number) {
  const saved = await reviewDay(ctx, profileId)
  const values = { day: parisTime(Date.now()).day, done }
  if (saved) await ctx.db.patch(saved._id, values)
  else await ctx.db.insert('reviewDays', { profileId, ...values })
}

/** Can a review still come for this profile? If not, alerts do not wait for one. */
export async function reviewsExpected(ctx: QueryCtx, profileId: string) {
  return (
    (await alertSettings(ctx, profileId)).reviewEnabled &&
    (await isMacOnline(ctx, profileId)) &&
    (await reviewsToday(ctx, profileId)) < REVIEWS_PER_DAY
  )
}

const flat = (value: string) => value.replace(/\s+/g, ' ').trim()

/** The dates Claude read only count with the words of the ad that prove them. */
export function quotedDates(review: { datesFit?: string; datesQuote?: string }, title: string, description: string) {
  const quote = flat(review.datesQuote ?? '')
  if (!review.datesFit || !quote) return null
  if (!flat(`${title}\n${description}`).toLowerCase().includes(quote.toLowerCase())) return null
  return { datesFit: review.datesFit, datesQuote: quote.slice(0, 200) }
}
