import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { digestText, offerText, replyText, sortOffers } from './alertText'
import { fromMail, quietOf, sharedSettings } from './alertSettings'
import { isQuiet, nextLoud } from './clock'
import { REVIEW_WAIT, reviewsExpected, withoutAlert } from './reviews'

type Text = { title: string; body: string; url: string | undefined; links: Array<{ label: string; url: string }> }

const MAX_INSTANT = 5

/** In the preferred area and read on a career site. Offers read in emails always wait for the hourly list. */
const ringsAtOnce = (row: Doc<'matches'>) => Boolean(row.nearby) && !fromMail(row)
const MAX_JOB_IDS = 100

/**
 * Writes one alert. `at` always grows, so that a client asking "after X" never misses one;
 * during quiet hours it is set to their end, when it becomes visible and goes to the phone.
 */
export async function insertAlert(
  ctx: MutationCtx,
  alert: { kind: string; text: Text; phone?: Partial<Text>; jobIds?: Id<'jobs'>[]; urgent?: boolean; replies?: number; outOfDates?: boolean; profileId?: string },
) {
  const last = await ctx.db.query('alerts').withIndex('by_at').order('desc').first()
  const at = Math.max(nextLoud(Date.now(), quietOf(await sharedSettings(ctx))), (last?.at ?? 0) + 1)
  const { text } = alert
  const phone = { ...text, ...alert.phone }
  return await ctx.db.insert('alerts', {
    at,
    kind: alert.kind,
    title: text.title,
    body: text.body,
    url: text.url,
    jobIds: (alert.jobIds ?? []).slice(0, MAX_JOB_IDS),
    phone: { title: phone.title, body: phone.body, url: phone.url, urgent: alert.urgent ?? false, links: phone.links },
    push: 'a_envoyer',
    pushAt: at,
    attempts: 0,
    replies: alert.replies,
    ...(alert.outOfDates ? { outOfDates: true } : {}),
    profileId: alert.profileId,
  })
}

/** An offer never triggers two alerts, whatever the profile. */
export async function markAlerted(ctx: MutationCtx, rows: Array<Doc<'matches'>>) {
  const now = Date.now()
  for (const jobId of new Set(rows.map((row) => row.jobId))) {
    for (const row of await ctx.db.query('matches').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) {
      if (row.pending || !row.alertedAt) {
        await ctx.db.patch(row._id, { pending: undefined, waitUntil: undefined, alertedAt: row.alertedAt ?? now, reviewRank: withoutAlert(row.reviewRank) })
      }
    }
  }
}

export function uniqueOffers(rows: Array<Doc<'matches'>>) {
  const byJob = new Map<string, Doc<'matches'>>()
  for (const row of sortOffers(rows)) if (!byJob.has(row.jobId)) byJob.set(row.jobId, row)
  return [...byJob.values()]
}

/** One alert for one offer, one list for several. */
export async function alertOffers(ctx: MutationCtx, rows: Array<Doc<'matches'>>) {
  const offers = uniqueOffers(rows)
  const [first] = offers
  if (!first) return
  if (offers.length === 1) {
    await insertAlert(ctx, {
      kind: 'offre',
      text: offerText(first, Date.now()),
      jobIds: [first.jobId],
      urgent: ringsAtOnce(first),
      outOfDates: first.fit === 'ne_colle_pas',
      profileId: first.profileId,
    })
  } else {
    await insertAlert(ctx, {
      kind: 'groupe',
      text: digestText(offers),
      jobIds: offers.map((offer) => offer.jobId),
      urgent: offers.some(ringsAtOnce),
    })
  }
  await markAlerted(ctx, offers)
}

/** Offers ready to be announced: those of the preferred area ring now, the rest waits for the hourly digest. */
export async function ring(ctx: MutationCtx, rows: Array<Doc<'matches'>>) {
  if (!rows.length) return
  const instant = isQuiet(Date.now(), quietOf(await sharedSettings(ctx))) ? [] : rows.filter(ringsAtOnce)
  for (const row of rows) if (!instant.includes(row)) await ctx.db.patch(row._id, { pending: 'groupe', waitUntil: undefined })
  const offers = uniqueOffers(instant)
  if (offers.length > MAX_INSTANT) await alertOffers(ctx, offers)
  else for (const offer of offers) await alertOffers(ctx, [offer])
}

/**
 * A run of `sourceKey` just succeeded: its new offers ring, or first wait a little for Claude's opinion.
 * `silent` source (first run, or back after 48 h): everything waits for one summary.
 */
export async function settleNewOffers(ctx: MutationCtx, sourceKey: string, silent: boolean) {
  const rows = await ctx.db
    .query('matches')
    .withIndex('by_pending', (q) => q.eq('pending', 'collecte').eq('sourceKey', sourceKey))
    .collect()
  const expected = new Map<string, boolean>()
  const ready = []
  for (const row of rows) {
    if (silent) {
      await ctx.db.patch(row._id, { pending: 'resume' })
      continue
    }
    if (!expected.has(row.profileId)) expected.set(row.profileId, await reviewsExpected(ctx, row.profileId))
    if (row.reviewRank !== undefined && expected.get(row.profileId)) await ctx.db.patch(row._id, { pending: 'avis', waitUntil: Date.now() + REVIEW_WAIT })
    else ready.push(row)
  }
  await ring(ctx, ready)
}

/** A recruiter answered. At night, replies share one alert for the morning. */
export async function insertReplyAlert(ctx: MutationCtx, reply: { company: string; jobTitle: string; category: string }) {
  const text = replyText(reply)
  const last = await ctx.db.query('alerts').withIndex('by_kind_at', (q) => q.eq('kind', 'reponse')).order('desc').first()
  if (last && last.at > Date.now() && last.push === 'a_envoyer') {
    const replies = (last.replies ?? 1) + 1
    const title = `${replies} réponses à tes candidatures`
    await ctx.db.patch(last._id, {
      title,
      body: `${(last.replies ?? 1) === 1 ? `${last.title} : ${last.body}` : last.body}\n${text.title} : ${text.body}`,
      phone: { ...last.phone, title },
      replies,
    })
    return
  }
  // The phone goes through a third party: neither who answered nor what they said.
  await insertAlert(ctx, { kind: 'reponse', text, phone: { title: 'Réponse à une candidature', body: PHONE_REPLY }, urgent: true, replies: 1 })
}

const PHONE_REPLY = 'Ouvre le suivi des candidatures sur ton Mac pour la lire.'
