import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { deleteFiles, MAX_FILES, MAX_TOTAL_BYTES } from './drafts'
import { insertAlert, markAlerted, ring } from './lib/alerting'
import { alertSettings as settingsOf, checkSettings, deservesAlert, isLowered, storedSettings } from './lib/alertSettings'
import { activationText, webUrl } from './lib/alertText'
import { EMAIL_PATTERN } from './lib/application'
import { isMacOnline, macSeen } from './lib/mac'
import { createSorter, descriptionOf, describeOffer, pipelineState, readText, termsOf } from './lib/matching'
import { missionSummary } from './lib/missionSummary'
import { openLink } from './lib/phoneLinks'
import { askPreparation, cancelPreparation, latestPreparation, macWork, movePreparation } from './lib/preparations'
import { loadProfile, loadProfiles } from './lib/profiles'
import { countReviews, quotedDates, REVIEW_BATCH, reviewRank, reviewsToday, REVIEWS_PER_DAY } from './lib/reviews'
import { isDeclared, lastSuccessfulRun, statusOf as sourceStatus } from './lib/sourceHealth'
import { sourceDirectory } from './lib/sources'
import { timelineOf } from './lib/timeline'
import { followUpFrom, isReply, isStage, OUTCOMES, STAGES } from './lib/tracking'

// What the Mac reads and writes: offers to sort, alerts, health and tracking.
// Names, arguments and shapes are a contract shared with the extension: do not change them.

const NO_COUNTS = { a_trier: 0, gardees: 0, ecartees: 0, hors_dates: 0 }
const viewValidator = v.union(v.literal('a_trier'), v.literal('gardees'), v.literal('ecartees'), v.literal('hors_dates'))
const decisionValidator = v.union(v.literal('nouveau'), v.literal('garde'), v.literal('ecarte'))

const clamp = (value: number | undefined, fallback: number, max: number) => Math.min(max, Math.max(1, Math.floor(value ?? fallback)))

// --- Offers ------------------------------------------------------------------

async function trackingIdFor(ctx: QueryCtx, profileId: string, jobId: Id<'jobs'>) {
  const applications = await ctx.db.query('applications').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()
  return applications.find((item) => item.profileId === profileId && item.status !== 'archived')?._id ?? null
}

type OfferRow = Omit<Doc<'matches'>, '_id' | '_creationTime' | 'view' | 'nearby' | 'pending' | 'waitUntil' | 'known' | 'reviewRank' | 'alertedAt' | 'triagedAt'>

const reviewOf = ({ score, reason, at, datesQuote, fitBefore }: NonNullable<OfferRow['review']>) => ({
  score,
  reason,
  at,
  // Only when Claude corrected the dates.
  datesQuote: datesQuote ?? null,
  fitBefore: fitBefore ?? null,
})

function toOffer(row: OfferRow, trackingId: string | null) {
  return {
    jobId: row.jobId,
    company: row.company,
    title: row.title,
    contractKind: row.contractKind,
    location: row.location,
    url: row.url,
    channel: row.channel,
    sourceName: row.sourceName,
    firstSeenAt: row.firstSeenAt,
    publishedAt: row.publishedAt ?? null,
    priority: row.priority,
    score: row.score,
    ruleScore: row.ruleScore ?? row.score,
    review: row.review ? reviewOf(row.review) : null,
    matches: row.keywords,
    fit: row.fit,
    fitReason: row.fitReason,
    startLabel: row.startLabel ?? null,
    durationLabel: row.durationLabel ?? null,
    active: row.active,
    triage: row.triage,
    trackingId,
  }
}

export const feed = query({
  args: { profileId: v.string(), view: viewValidator, limit: v.optional(v.number()) },
  handler: async (ctx, { profileId, view, limit }) => {
    const state = await pipelineState(ctx, profileId)
    const rows = await ctx.db
      .query('matches')
      .withIndex('by_view', (q) => q.eq('profileId', profileId).eq('view', view))
      .order('desc')
      .take(clamp(limit, 50, 200))
    return {
      now: Date.now(),
      counts: state?.counts ?? NO_COUNTS,
      items: await Promise.all(rows.map(async (row) => toOffer(row, await trackingIdFor(ctx, profileId, row.jobId)))),
    }
  },
})

async function readOffer(ctx: QueryCtx, profileId: string, id: string) {
  const jobId = ctx.db.normalizeId('jobs', id)
  const job = jobId ? await ctx.db.get(jobId) : null
  if (!job) return null
  const row = await ctx.db
    .query('matches')
    .withIndex('by_profile_job', (q) => q.eq('profileId', profileId).eq('jobId', job._id))
    .unique()
  const description = (await descriptionOf(ctx, job._id)) || (job.description ?? '')
  const profile = await loadProfile(ctx, profileId)
  const terms = job.terms ?? termsOf(job, description)
  const values = row ?? ({ ...describeOffer({ ...job, terms }, profile), profileId, triage: 'nouveau' } satisfies OfferRow)
  return { job, profile, terms, description, offer: toOffer(values, await trackingIdFor(ctx, profileId, job._id)) }
}

export const offer = query({
  args: { profileId: v.string(), jobId: v.string() },
  handler: async (ctx, args) => {
    const found = await readOffer(ctx, args.profileId, args.jobId)
    return found && { ...found.offer, description: found.description }
  },
})

async function decide(ctx: MutationCtx, profileId: string, id: string, decision: string) {
  const jobId = ctx.db.normalizeId('jobs', id)
  const job = jobId ? await ctx.db.get(jobId) : null
  if (!job) throw new Error('Offre introuvable')
  const sorter = await createSorter(ctx, profileId)
  if (!sorter.active) throw new Error('Ce profil n’a pas de disponibilités réglées')
  await sorter.sort(job, { decision })
  await sorter.flush()
}

export const triage = mutation({
  args: { profileId: v.string(), jobId: v.string(), decision: decisionValidator },
  handler: async (ctx, args) => {
    await decide(ctx, args.profileId, args.jobId, args.decision)
    return null
  },
})

/** Small: a step must stay far under one second, even when the server is busy. */
const PAGE = 25

/** Sorts the whole active catalogue again, page by page. Never alerts, except one summary the first time. */
export const rebuild = internalMutation({
  args: { profileId: v.string(), rebuildId: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const state = await pipelineState(ctx, args.profileId)
    // Criteria changed again meanwhile: the newer rebuild does the work.
    if (state?.rebuildId !== args.rebuildId) return null
    const page = await ctx.db
      .query('jobs')
      .withIndex('by_active_score', (q) => q.eq('active', true))
      .paginate({ numItems: PAGE, cursor: args.cursor })
    const sorter = await createSorter(ctx, args.profileId)
    for (const job of page.page) {
      const read = readText(job, (await descriptionOf(ctx, job._id)) || (job.description ?? ''))
      if (Object.keys(read).length) await ctx.db.patch(job._id, read)
      await sorter.sort({ ...job, ...read }, { quiet: true })
    }
    await sorter.flush()
    if (!page.isDone) {
      await ctx.db.patch(state._id, { rebuildCursor: page.continueCursor, rebuildStepAt: Date.now() })
      // Small steps with a pause: the server is busy and has a write budget.
      await ctx.scheduler.runAfter(100, internal.pipeline.rebuild, { ...args, cursor: page.continueCursor })
      return null
    }
    await ctx.db.patch(state._id, { rebuildCursor: undefined, rebuildStepAt: undefined })
    if (state.activatedAt) return null
    const now = Date.now()
    await ctx.db.patch(state._id, { activatedAt: now })
    const { counts } = (await ctx.db.get(state._id)) ?? state
    if (!counts.a_trier) return null
    const settings = await settingsOf(ctx, args.profileId)
    const best = await ctx.db
      .query('matches')
      .withIndex('by_view', (q) => q.eq('profileId', args.profileId).eq('view', 'a_trier'))
      .order('desc')
      .take(300)
    const top = best.filter((row) => deservesAlert(row, settings))
    await insertAlert(ctx, { kind: 'resume', text: activationText(counts, top), jobIds: top.map((row) => row.jobId) })
    await markAlerted(ctx, top.filter((row) => !row.alertedAt))
    return null
  },
})

// --- Reviews -----------------------------------------------------------------

/** What Claude has to read, a few offers at a time. Only reads the offers it returns. */
export const reviewQueue = query({
  args: { profileId: v.string(), limit: v.number() },
  handler: async (ctx, { profileId, limit }) => {
    const doneToday = await reviewsToday(ctx, profileId)
    const { reviewEnabled } = await settingsOf(ctx, profileId)
    const count = reviewEnabled ? Math.min(clamp(limit, REVIEW_BATCH, REVIEW_BATCH), REVIEWS_PER_DAY - doneToday) : 0
    const rows =
      count > 0
        ? await ctx.db
            .query('matches')
            .withIndex('by_review', (q) => q.eq('profileId', profileId).gt('reviewRank', 0))
            .order('desc')
            .take(count)
        : []
    return {
      offers: await Promise.all(
        rows.map(async (row) => ({
          jobId: row.jobId,
          hash: row.hash ?? '',
          company: row.company,
          title: row.title,
          location: row.location,
          contractKind: row.contractKind,
          sector: sourceDirectory.find((source) => source.key === row.sourceKey)?.sector ?? null,
          channel: row.channel,
          description: await descriptionOf(ctx, row.jobId),
          ruleScore: row.ruleScore ?? row.score,
          fit: row.fit,
          fitReason: row.fitReason,
        })),
      ),
      waiting: (await pipelineState(ctx, profileId))?.toReview ?? 0,
      doneToday,
      dailyMax: REVIEWS_PER_DAY,
    }
  },
})

/** What Claude said. Safe to send twice: an offer already read, changed or sorted since is left alone. */
export const saveReviews = mutation({
  args: {
    profileId: v.string(),
    reviews: v.array(
      v.object({
        jobId: v.string(),
        hash: v.string(),
        score: v.number(),
        reason: v.string(),
        datesQuote: v.optional(v.string()),
        datesFit: v.optional(v.union(v.literal('colle'), v.literal('ne_colle_pas'))),
      }),
    ),
  },
  handler: async (ctx, { profileId, reviews }) => {
    if (reviews.length > REVIEW_BATCH) throw new Error(`${REVIEW_BATCH} avis au plus à la fois`)
    const sorter = await createSorter(ctx, profileId)
    if (!sorter.active) throw new Error('Ce profil n’a pas de disponibilités réglées')
    const rowOf = async (jobId: Id<'jobs'>) =>
      await ctx.db.query('matches').withIndex('by_profile_job', (q) => q.eq('profileId', profileId).eq('jobId', jobId)).unique()
    const before = await reviewsToday(ctx, profileId)
    const saved: Id<'jobs'>[] = []
    for (const review of reviews) {
      if (before + saved.length >= REVIEWS_PER_DAY) break
      if (!Number.isInteger(review.score) || review.score < 0 || review.score > 100) continue
      const jobId = ctx.db.normalizeId('jobs', review.jobId)
      const job = jobId && (await ctx.db.get(jobId))
      const row = job && (await rowOf(job._id))
      if (!row || row.triage !== 'nouveau' || row.hash !== review.hash || row.review?.hash === review.hash) continue
      const quoted = review.datesFit ? quotedDates(review, job.title, await descriptionOf(ctx, job._id)) : null
      const dates = quoted && { ...quoted, fitBefore: row.fit }
      const { score, hash } = review
      await sorter.sort(job, { review: { score, hash, reason: review.reason.replace(/\s+/g, ' ').trim().slice(0, 160), at: Date.now(), ...dates } })
      saved.push(job._id)
    }
    await sorter.flush()
    if (!saved.length) return { saved: 0 }
    await countReviews(ctx, profileId, before + saved.length)
    const rows = await Promise.all(saved.map(rowOf))
    await ring(ctx, rows.filter((row) => row !== null).filter((row) => row.pending === 'avis'))
    return { saved: saved.length }
  },
})

/**
 * The threshold of offers outside the dates changed: which of them Claude has to read.
 * Read only because of that change, they never ring.
 */
export const refreshReviews = internalMutation({
  args: { profileId: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { profileId, cursor }) => {
    const settings = await settingsOf(ctx, profileId)
    const page = await ctx.db
      .query('matches')
      .withIndex('by_view', (q) => q.eq('profileId', profileId).eq('view', 'hors_dates'))
      .paginate({ numItems: 50, cursor })
    let change = 0
    for (const row of page.page) {
      const rank = reviewRank(row, settings)
      if (rank === row.reviewRank) continue
      change += Number(rank !== undefined) - Number(row.reviewRank !== undefined)
      await ctx.db.patch(row._id, { reviewRank: rank, ...(row.reviewRank === undefined ? { known: true } : {}) })
    }
    const state = change ? await pipelineState(ctx, profileId) : null
    if (state) await ctx.db.patch(state._id, { toReview: Math.max(0, (state.toReview ?? 0) + change) })
    if (!page.isDone) await ctx.scheduler.runAfter(100, internal.pipeline.refreshReviews, { profileId, cursor: page.continueCursor })
    return null
  },
})

// --- Phone and Mac -----------------------------------------------------------

// The page of the phone (src/routes/m.$token.ts) shows one offer. Its token gives no other right.

async function linkOrThrow(ctx: QueryCtx, token: string) {
  const link = await openLink(ctx, token)
  if (!link) throw new ConvexError({ code: 'lien', message: 'Ce lien ne marche plus' })
  return link
}

export const phoneOffer = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const link = await openLink(ctx, token)
    const found = link && (await readOffer(ctx, link.profileId, link.jobId))
    if (!found) return null
    const preparation = await latestPreparation(ctx, link)
    return {
      offer: found.offer,
      summary: missionSummary(found.description),
      macOnline: await isMacOnline(ctx, link.profileId),
      preparation: preparation && { status: preparation.status, at: preparation.at, message: preparation.message ?? null },
      // For the two bars of the page.
      timeline: timelineOf(found.job, found.terms, found.profile),
    }
  },
})

export const phoneTriage = mutation({
  args: { token: v.string(), decision: decisionValidator },
  handler: async (ctx, { token, decision }) => {
    const link = await linkOrThrow(ctx, token)
    await decide(ctx, link.profileId, link.jobId, decision)
    return null
  },
})

const REFUSALS = { mac: 'Ton Mac est fermé', limite: 'Assez de préparations pour aujourd’hui' }

export const phonePrepare = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const refusal = await askPreparation(ctx, await linkOrThrow(ctx, token))
    if (refusal) throw new ConvexError({ code: refusal, message: REFUSALS[refusal] })
    return null
  },
})

export const phoneCancel = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await cancelPreparation(ctx, await linkOrThrow(ctx, token))
    return null
  },
})

/** Every 30 s from the companion: "the Mac is on", and what it has to prepare. */
export const macSync = mutation({
  args: { profileId: v.string() },
  handler: async (ctx, { profileId }) => {
    if (!(await loadProfiles(ctx)).some((profile) => profile.id === profileId)) throw new Error('Profil introuvable')
    await macSeen(ctx, profileId)
    return await macWork(ctx, profileId)
  },
})

export const updatePreparation = mutation({
  args: {
    requestId: v.string(),
    status: v.union(v.literal('en_cours'), v.literal('prete'), v.literal('erreur')),
    message: v.optional(v.string()),
  },
  handler: async (ctx, { requestId, status, message }) => {
    const id = ctx.db.normalizeId('preparations', requestId)
    const request = id ? await ctx.db.get(id) : null
    if (!request) throw new Error('Demande introuvable')
    await movePreparation(ctx, request, status, message)
    return null
  },
})

// --- Alerts and health -------------------------------------------------------

export const alerts = query({
  args: { after: v.number(), limit: v.optional(v.number()) },
  handler: async (ctx, { after, limit }) => {
    const now = Date.now()
    // An alert dated later is waiting for the morning.
    if (after >= now) return []
    const rows = await ctx.db
      .query('alerts')
      .withIndex('by_at', (q) => q.gt('at', after).lte('at', now))
      .take(clamp(limit, 50, 200))
    return rows.map((row) => ({
      id: row._id,
      at: row.at,
      kind: row.kind,
      title: row.title,
      body: row.body,
      jobIds: row.jobIds,
      url: row.url ?? null,
      outOfDates: row.outOfDates ?? false,
    }))
  },
})

export const alertSettings = query({
  args: { profileId: v.string() },
  handler: async (ctx, { profileId }) => {
    const state = await ctx.db.query('alertState').withIndex('by_key', (q) => q.eq('key', 'alerts')).unique()
    return { ...(await settingsOf(ctx, profileId)), phoneConfigured: state?.phoneConfigured ?? false }
  },
})

/** Applies to offers found from now on: those already seen are not news. */
export const saveAlertSettings = mutation({
  args: {
    profileId: v.string(),
    minScore: v.optional(v.number()),
    unreviewedMinScore: v.optional(v.number()),
    outOfDatesEnabled: v.optional(v.boolean()),
    outOfDatesMinScore: v.optional(v.number()),
    quietStart: v.optional(v.string()),
    quietEnd: v.optional(v.string()),
    phoneEnabled: v.optional(v.boolean()),
    reviewEnabled: v.optional(v.boolean()),
  },
  handler: async (ctx, { profileId, ...changes }) => {
    if (!(await loadProfiles(ctx)).some((profile) => profile.id === profileId)) throw new Error('Profil introuvable')
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined))
    const before = await settingsOf(ctx, profileId)
    const settings = { ...before, ...given }
    checkSettings(settings)
    const stored = await storedSettings(ctx, profileId)
    const now = Date.now()
    const values = { ...settings, updatedAt: now, ...(isLowered(before, settings) ? { loweredAt: now } : {}) }
    if (stored) await ctx.db.patch(stored._id, values)
    else await ctx.db.insert('alertSettings', { profileId, ...values })
    if (settings.outOfDatesEnabled !== before.outOfDatesEnabled || settings.outOfDatesMinScore !== before.outOfDatesMinScore) {
      await ctx.scheduler.runAfter(0, internal.pipeline.refreshReviews, { profileId, cursor: null })
    }
    return null
  },
})

export const health = query({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const states = new Map((await ctx.db.query('sourceStates').collect()).map((state) => [state.key, state]))
    const sources = await Promise.all(
      sourceDirectory.map(async (source) => {
        const state = states.get(source.key) ?? null
        const lastSuccessAt = state?.lastSuccessAt ?? (await lastSuccessfulRun(ctx, source.key))?.finishedAt ?? null
        const status = source.unavailable && !isDeclared(state, now) ? 'bloquee' : sourceStatus(state, now)
        return {
          key: source.key,
          name: source.name,
          status,
          lastSuccessAt,
          until: status === 'suspendue' ? (state?.until ?? null) : null,
          message: (status === 'ok' ? null : (state?.note ?? state?.error ?? source.unavailable)) ?? null,
        }
      }),
    )
    const dates = sources.flatMap((source) => source.lastSuccessAt ?? [])
    return { lastCollectionAt: dates.length ? Math.max(...dates) : null, sources }
  },
})

// --- Tracking ----------------------------------------------------------------

type Application = Doc<'applications'>

const NATIVE_STAGE: Record<string, string> = { validated: 'prete', ready: 'prete', sending: 'prete', 'sending-busy': 'prete' }

function trackingStatus(application: Application) {
  if (application.outcome) return application.outcome
  if (application.sentAt) return 'envoyee'
  return application.stage ?? NATIVE_STAGE[application.status] ?? 'a_preparer'
}

/** When the current status was decided, whoever decided it. */
const statusDate = (application: Application) => Math.max(application.statusAt ?? 0, application.outcomeAt ?? application.sentAt ?? 0)

/** The inbox showed an answer: the person's click may add to it, not erase it. */
const repliedByMail = (application: Application) =>
  isReply(application.outcome ?? '') && (application.events ?? []).some((event) => event.source === 'email' && isReply(event.type))

export const trackingList = query({
  args: { profileId: v.string() },
  handler: async (ctx, { profileId }) => {
    const applications = await ctx.db
      .query('applications')
      .withIndex('by_profile_updated', (q) => q.eq('profileId', profileId))
      .order('desc')
      .take(500)
    return await Promise.all(
      applications
        .filter((application) => application.status !== 'archived')
        .map(async (application) => ({
          id: application._id,
          clientId: application.clientId ?? null,
          type: application.kind ?? 'offre',
          company: application.company,
          jobTitle: application.jobTitle,
          url: application.manualUrl ?? (application.jobId ? (await ctx.db.get(application.jobId))?.url : null) ?? null,
          contactName: application.contactName ?? null,
          contactUrl: application.contactUrl ?? null,
          contactEmail: application.contactEmail ?? (application.sentVia === 'email' ? application.recipient : null) ?? null,
          status: trackingStatus(application),
          sentAt: application.sentAt ?? null,
          followUpAt: application.followUpAt ?? (application.sentAt ? followUpFrom(application.sentAt) : null),
          notes: application.notes ?? null,
          jobId: application.jobId ?? null,
          updatedAt: application.updatedAt,
          events: (application.events ?? []).map(({ at, type, source, subject }) => ({ at, type, source, ...(subject ? { subject } : {}) })),
        })),
    )
  },
})

const typeValidator = v.union(v.literal('offre'), v.literal('spontanee'), v.literal('linkedin'))
const statusValidator = v.union(...[...STAGES, ...OUTCOMES].map((status) => v.literal(status)))

const text = (value: string | undefined, max: number) => value?.trim().slice(0, max)

/** Address typed by the person: anything but a web link is dropped, it will be shown as a link. */
const link = (value: string | undefined) => webUrl(text(value, 2000))

export const recordTracking = mutation({
  args: {
    clientId: v.string(),
    // A line born on the server: changed instead of creating a second one.
    trackingId: v.optional(v.string()),
    profileId: v.string(),
    type: typeValidator,
    company: v.string(),
    jobTitle: v.string(),
    status: statusValidator,
    at: v.number(),
    url: v.optional(v.string()),
    jobId: v.optional(v.string()),
    contactName: v.optional(v.string()),
    contactUrl: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    sentAt: v.optional(v.number()),
    followUpAt: v.optional(v.number()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    const clientId = args.clientId.trim()
    if (!clientId || clientId.length > 200) throw new Error('Identifiant de suivi manquant')
    if (!args.company.trim()) throw new Error('Entreprise obligatoire')
    const profile = (await loadProfiles(ctx)).find((item) => item.id === args.profileId)
    if (!profile) throw new Error('Profil introuvable')
    // A Mac whose clock runs ahead must not block later updates.
    const at = Math.min(args.at, now)
    const jobId = (args.jobId && ctx.db.normalizeId('jobs', args.jobId)) || undefined

    const sameClient = await ctx.db.query('applications').withIndex('by_client', (q) => q.eq('clientId', clientId)).first()
    const trackingId = args.trackingId && ctx.db.normalizeId('applications', args.trackingId)
    const designated = trackingId ? await ctx.db.get(trackingId) : null
    // The line may be gone since it was noted offline: nothing is lost, it is then a new one.
    let existing = designated?.profileId === profile.id && designated.status !== 'archived' ? designated : sameClient
    if (!existing && jobId) {
      // Already prepared or noted for the same offer: one line, not two.
      const same = await ctx.db.query('applications').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()
      existing = same.find((item) => item.profileId === profile.id && item.status !== 'archived') ?? null
    }
    if (!existing) {
      const id = await ctx.db.insert('applications', {
        clientId,
        profileId: profile.id,
        candidateEmail: profile.ownerEmail || profile.emails[0] || '',
        company: args.company.trim().slice(0, 200),
        jobTitle: args.jobTitle.trim().slice(0, 300),
        status: 'suivi',
        createdAt: now,
        updatedAt: now,
      })
      existing = await ctx.db.get(id)
    }
    if (!existing) throw new Error('Candidature introuvable')

    const patch: Partial<Application> = {}
    if (!existing.clientId && (!sameClient || sameClient._id === existing._id)) patch.clientId = clientId
    if (jobId && !existing.jobId) patch.jobId = jobId

    if (at >= (existing.detailsAt ?? 0)) {
      Object.assign(patch, {
        kind: args.type,
        company: args.company.trim().slice(0, 200),
        jobTitle: args.jobTitle.trim().slice(0, 300) || existing.jobTitle,
        detailsAt: at,
      })
      if (args.url !== undefined) patch.manualUrl = link(args.url)
      if (args.contactName !== undefined) patch.contactName = text(args.contactName, 200)
      if (args.contactUrl !== undefined) patch.contactUrl = link(args.contactUrl)
      if (args.contactEmail !== undefined) patch.contactEmail = text(args.contactEmail, 200)?.toLowerCase()
      if (args.notes !== undefined) patch.notes = args.notes.slice(0, 2000)
      if (args.followUpAt !== undefined) patch.followUpAt = args.followUpAt
    }

    // The date of sending is a fact: it is kept even when the status has moved on since.
    const wasSent = !isStage(args.status) && (args.status !== 'abandon' || args.sentAt !== undefined)
    if (wasSent && !existing.sentAt) {
      const sentAt = Math.min(args.sentAt ?? at, now)
      Object.assign(patch, {
        sentAt,
        sentVia: args.type === 'linkedin' ? 'linkedin' : 'manuel',
        status: 'sent',
        followUpAt: patch.followUpAt ?? existing.followUpAt ?? followUpFrom(sentAt),
      })
      if (!existing.outcome) Object.assign(patch, { outcome: 'envoyee', outcomeAt: sentAt })
    } else if (wasSent && args.sentAt !== undefined && patch.detailsAt !== undefined && existing.sentVia !== 'email' && existing.sentVia !== 'portail') {
      patch.sentAt = Math.min(args.sentAt, now)
    }

    const current = trackingStatus(existing)
    const lowersReply = repliedByMail(existing) && !isReply(args.status) && args.status !== 'abandon'
    if (at >= statusDate(existing) && !lowersReply) {
      patch.statusAt = at
      if (isStage(args.status)) {
        patch.stage = args.status
        // "C'est envoyé" clicked by mistake, then corrected.
        if (existing.sentAt || existing.outcome) {
          const native = existing.cvFile && existing.letterFile
          Object.assign(patch, {
            status: native ? 'validated' : 'suivi',
            sentAt: undefined, sentVia: undefined, outcome: undefined, outcomeAt: undefined,
            followUpAt: args.followUpAt,
          })
        }
      } else Object.assign(patch, { outcome: args.status, outcomeAt: at })
      if (current !== args.status || !existing.events?.length) {
        patch.events = [...(existing.events ?? []), { at, type: args.status, source: 'extension' }].sort((a, b) => a.at - b.at).slice(-50)
      }
    }

    const changed = (Object.keys(patch) as Array<keyof Application>).some((key) => JSON.stringify(patch[key]) !== JSON.stringify(existing[key]))
    if (changed) await ctx.db.patch(existing._id, { ...patch, updatedAt: now })
    return existing._id
  },
})

/** Where the Mac sends a PDF for a draft. */
export const draftUploadUrl = mutation({
  args: {},
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
})

const oneLine = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)

/** Puts a draft in the queue of the worker. Safe to send twice. It is never sent as an email. */
export const createDraft = mutation({
  args: {
    clientId: v.string(),
    trackingClientId: v.string(),
    to: v.string(),
    subject: v.string(),
    body: v.string(),
    attachments: v.array(v.object({ storageId: v.id('_storage'), filename: v.string() })),
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    if (!args.clientId.trim() || args.clientId.length > 200) throw new Error('Identifiant du brouillon manquant')
    const existing = await ctx.db.query('drafts').withIndex('by_client', (q) => q.eq('clientId', args.clientId)).first()
    if (existing && existing.status !== 'erreur') {
      // Sent again with new copies of the files: only the first ones are useful.
      const known = new Set(existing.attachments.map((file) => file.storageId))
      await deleteFiles(ctx, args.attachments.map((file) => file.storageId).filter((file) => !known.has(file)))
      return existing._id
    }

    const to = args.to.trim()
    // The person may not know the address yet: a draft without one is fine.
    if (to && !EMAIL_PATTERN.test(to)) throw new Error('Adresse du destinataire invalide')
    if (args.body.length > 20_000) throw new Error('Message trop long')
    if (args.attachments.length > MAX_FILES) throw new Error(`${MAX_FILES} pièces jointes au plus`)
    let total = 0
    for (const { storageId } of args.attachments) {
      const file = await ctx.db.system.get(storageId)
      if (!file) throw new Error('Pièce jointe introuvable : envoie-la de nouveau')
      total += file.size
    }
    if (total > MAX_TOTAL_BYTES) throw new Error('Pièces jointes trop lourdes : 15 Mo au plus en tout')

    const values = {
      trackingClientId: args.trackingClientId,
      to,
      subject: oneLine(args.subject, 300),
      body: args.body,
      attachments: args.attachments.map(({ storageId, filename }) => ({ storageId, filename: oneLine(filename.replace(/[/\\]/g, '-'), 150) || 'document.pdf' })),
      status: 'en_attente',
      error: undefined,
      openUrl: undefined,
      attempts: 0,
      nextAt: now,
      createdAt: now,
      updatedAt: now,
    }
    if (!existing) return await ctx.db.insert('drafts', { clientId: args.clientId, ...values })
    await ctx.db.patch(existing._id, values)
    return existing._id
  },
})

export const draft = query({
  args: { clientId: v.string() },
  handler: async (ctx, { clientId }) => {
    const found = await ctx.db.query('drafts').withIndex('by_client', (q) => q.eq('clientId', clientId)).first()
    return {
      status: (found?.status ?? 'erreur') as 'en_attente' | 'pret' | 'erreur',
      error: found ? (found.error ?? null) : 'Brouillon introuvable',
      openUrl: found?.openUrl ?? null,
    }
  },
})
