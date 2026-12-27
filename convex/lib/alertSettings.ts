import type { QueryCtx } from '../_generated/server'
import { loadProfiles } from './profiles'
import type { Quiet } from './clock'

// What deserves an alert, and when. Chosen by the person, applied by the server only: the phone
// and the Mac show the same alerts.

export type AlertSettings = {
  /** For the scores of Claude. */
  minScore: number
  /** For the scores of the rules, which are much more generous: the offer has not been reviewed. */
  unreviewedMinScore: number
  /** An offer outside the dates still alerts when it is very good. */
  outOfDatesEnabled: boolean
  outOfDatesMinScore: number
  /** HH:MM, Paris time. */
  quietStart: string
  quietEnd: string
  phoneEnabled: boolean
  /** Claude, on the Mac, reads the best offers again. */
  reviewEnabled: boolean
}

export const DEFAULT_ALERTS: AlertSettings = {
  minScore: 75,
  unreviewedMinScore: 75,
  outOfDatesEnabled: true,
  outOfDatesMinScore: 85,
  quietStart: '22:00',
  quietEnd: '07:00',
  phoneEnabled: true,
  reviewEnabled: true,
}

export async function storedSettings(ctx: QueryCtx, profileId: string) {
  return await ctx.db.query('alertSettings').withIndex('by_profile', (q) => q.eq('profileId', profileId)).unique()
}

export async function alertSettings(ctx: QueryCtx, profileId: string): Promise<AlertSettings> {
  const stored = await storedSettings(ctx, profileId)
  if (!stored) return DEFAULT_ALERTS
  const { minScore, outOfDatesEnabled, outOfDatesMinScore, quietStart, quietEnd, phoneEnabled } = stored
  // Settings saved before these two existed.
  const { unreviewedMinScore = DEFAULT_ALERTS.unreviewedMinScore, reviewEnabled = DEFAULT_ALERTS.reviewEnabled } = stored
  return { minScore, unreviewedMinScore, outOfDatesEnabled, outOfDatesMinScore, quietStart, quietEnd, phoneEnabled, reviewEnabled }
}

/** Alerts go to one phone and one Mac: the first profile that has dates decides when they may ring. */
export async function sharedSettings(ctx: QueryCtx) {
  const profile = (await loadProfiles(ctx)).find((item) => item.availabilities !== undefined)
  return profile ? await alertSettings(ctx, profile.id) : DEFAULT_ALERTS
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
export const quietOf = (settings: AlertSettings): Quiet => ({ start: minutes(settings.quietStart), end: minutes(settings.quietEnd) })

/** Read in a job alert email: no description, so the title alone gives the score (68 at most on real offers). */
export const fromMail = (offer: { channel: string }) => offer.channel !== 'site'

export function deservesAlert(offer: { fit: string; score: number; channel: string; review?: unknown }, settings: AlertSettings) {
  const minScore = offer.review ? settings.minScore : settings.unreviewedMinScore
  // Only when the dates may fit, and at 60 % of the threshold (75 gives 45) unless Claude gave the score.
  if (fromMail(offer)) return offer.fit !== 'ne_colle_pas' && offer.score * 5 >= minScore * (offer.review ? 5 : 3)
  if (offer.fit !== 'ne_colle_pas') return offer.score >= minScore
  return settings.outOfDatesEnabled && offer.score >= Math.max(minScore, settings.outOfDatesMinScore)
}

/** Could an offer that did not deserve an alert deserve one now? */
export const isLowered = (before: AlertSettings, after: AlertSettings) =>
  after.minScore < before.minScore ||
  after.unreviewedMinScore < before.unreviewedMinScore ||
  after.outOfDatesMinScore < before.outOfDatesMinScore ||
  (after.outOfDatesEnabled && !before.outOfDatesEnabled)

export function checkSettings(settings: AlertSettings) {
  for (const score of [settings.minScore, settings.unreviewedMinScore, settings.outOfDatesMinScore]) {
    if (!(score >= 0 && score <= 100)) throw new Error('Seuil attendu entre 0 et 100')
  }
  for (const time of [settings.quietStart, settings.quietEnd]) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Heure attendue au format HH:MM')
  }
}
