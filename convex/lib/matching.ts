import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { alertSettings, deservesAlert, fromMail, storedSettings, type AlertSettings } from './alertSettings'
import { loadProfiles, type RadarProfile } from './profiles'
import { reviewRank, textHash, wasCut, type Review } from './reviews'
import { classifyFit, readTerms, type Availability } from './schedule'
import { compileProfile, contractKind, normalize, priorityOf, CONTRACT_TYPES, RELEVANT_SCORE } from './scoring'
import { displayCompany, sourceLabel, sourceNames } from './sources'
import { inPreferredZone } from './zones'

// Sorting offers for the pipeline happens when they are written: one small row per
// relevant offer and per profile. Reading the feed never touches the job catalogue.

export const VIEWS = ['a_trier', 'gardees', 'ecartees', 'hors_dates'] as const
export type View = (typeof VIEWS)[number]
type Counts = Record<View, number>
const NO_COUNTS: Counts = { a_trier: 0, gardees: 0, ecartees: 0, hors_dates: 0 }

const STALLED = 3 * 60_000

const isView = (value: string | undefined): value is View => (VIEWS as readonly string[]).includes(value ?? '')
/** An empty list still counts: every offer is then "dates to check". */
export const usesPipeline = (profile: RadarProfile) => profile.availabilities !== undefined

export function checkAvailabilities(availabilities: Availability[] | undefined) {
  for (const { contract, startDate, endDate, months } of availabilities ?? []) {
    if (!(CONTRACT_TYPES as readonly string[]).includes(contract)) throw new Error('Disponibilité : contrat inconnu')
    for (const day of [startDate, endDate]) {
      if (day !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))) throw new Error('Disponibilité : date attendue au format AAAA-MM-JJ')
    }
    if (endDate && endDate <= startDate) throw new Error('Disponibilité : la fin précède le début')
    if (!endDate && !(months && months >= 1 && months <= 36)) throw new Error('Disponibilité : indique une fin ou un nombre de mois')
  }
}

/** To raise when the rows change shape: every offer is then sorted again after the update. */
const SORT_VERSION = 2

const criteriaOf = (profile: RadarProfile) =>
  JSON.stringify([
    SORT_VERSION,
    profile.contractTypes, profile.targetKeywords, profile.excludedKeywords, profile.techRoles, profile.marketFocus,
    profile.maxExperienceYears, profile.companyFilterMode, profile.companies, profile.weights, profile.availabilities, profile.zones,
  ])

export async function pipelineState(ctx: QueryCtx, profileId: string) {
  return await ctx.db.query('pipelineStates').withIndex('by_profile', (q) => q.eq('profileId', profileId)).unique()
}

/** Criteria changed: every active offer is sorted again, in small background steps. */
export async function syncPipeline(ctx: MutationCtx, profiles: RadarProfile[]) {
  for (const profile of profiles) {
    if (!usesPipeline(profile)) continue
    const state = await pipelineState(ctx, profile.id)
    const criteria = criteriaOf(profile)
    if (state?.criteria === criteria) continue
    const rebuildId = Math.max(Date.now(), (state?.rebuildId ?? 0) + 1)
    const progress = { criteria, rebuildId, rebuildCursor: null, rebuildStepAt: Date.now() }
    if (state) await ctx.db.patch(state._id, progress)
    else await ctx.db.insert('pipelineStates', { profileId: profile.id, counts: NO_COUNTS, ...progress })
    await ctx.scheduler.runAfter(0, internal.pipeline.rebuild, { profileId: profile.id, rebuildId, cursor: null })
  }
}

/** A step can be lost (function killed on a busy server): start again from where it stopped. */
export async function resumeRebuilds(ctx: MutationCtx, now: number) {
  for (const state of await ctx.db.query('pipelineStates').collect()) {
    if (!state.rebuildStepAt || !state.rebuildId || now - state.rebuildStepAt < STALLED) continue
    await ctx.db.patch(state._id, { rebuildStepAt: now })
    await ctx.scheduler.runAfter(0, internal.pipeline.rebuild, { profileId: state.profileId, rebuildId: state.rebuildId, cursor: state.rebuildCursor ?? null })
  }
}

/** Contracts an offer is open to: "Stage / Alternance" is both, unless the title settles it. */
export function offeredContracts(contractType: string, title: string): string[] {
  const kinds = (value: string) => {
    const text = normalize(value)
    return [
      ...(/\bstages?\b|stagiaire|\bintern(?:ship)?s?\b/.test(text) ? ['Stage'] : []),
      ...(/alternan|apprenti|work[- ]?study|professionnalisation/.test(text) ? ['Alternance'] : []),
    ]
  }
  const [fromTitle, fromContract] = [kinds(title), kinds(contractType)]
  if (fromTitle.length === 1) return fromTitle
  if (fromContract.length === 1 && !fromTitle.length) return fromContract
  const both = new Set([...fromTitle, ...fromContract])
  return both.size ? [...both] : [contractKind(contractType, title)]
}

export const termsOf = (job: { title: string; publishedAt?: number; firstSeenAt: number }, description: string) =>
  readTerms(job.title, description, job.publishedAt ?? job.firstSeenAt)

/** What is read in the text of an offer. Returns only what changed. */
export function readText(job: Doc<'jobs'>, description: string) {
  const terms = termsOf(job, description)
  // Its full text comes with the next collection: not worth a review before.
  const contentHash = !job.contentHash && wasCut(description) ? undefined : textHash(job.title, description)
  return {
    ...(JSON.stringify(terms) === JSON.stringify(job.terms) ? {} : { terms }),
    ...(contentHash === job.contentHash ? {} : { contentHash }),
  }
}

/** Above any date in milliseconds. */
const DATES_RANK = 1e13
const SCORE_RANK = 3 * DATES_RANK
const FITS = ['ne_colle_pas', 'a_verifier', 'colle']

type Row = Omit<Doc<'matches'>, '_id' | '_creationTime'>

function viewOf(row: Pick<Row, 'triage' | 'active' | 'relevant' | 'fit'>) {
  if (row.triage === 'garde') return 'gardees'
  if (row.triage === 'ecarte') return 'ecartees'
  if (!row.active || !row.relevant) return 'aucune'
  return row.fit === 'ne_colle_pas' ? 'hors_dates' : 'a_trier'
}

const availabilitiesKey = (profile: RadarProfile) => JSON.stringify(profile.availabilities ?? [])

export function describeOffer(job: Doc<'jobs'>, profile: RadarProfile, compiled = compileProfile(profile, sourceNames), review?: Review) {
  const rules = compiled.score(job)
  // An older opinion is worth more than none until the changed text is read again, but not its dates.
  const score = review?.score ?? rules.score
  const priority = priorityOf(score)
  // A low score from Claude never hides an offer: it stays in the list, with its sentence.
  // An email gives no description: the score of the rules stays low, so the title alone decides.
  const relevant = rules.relevant || score >= RELEVANT_SCORE || (Boolean(job.channel) && job.relevant)
  const contracts = offeredContracts(job.contractType, job.title)
  const terms = job.terms ?? {}
  const quoted = review?.datesFit && review.datesQuote && review.hash === job.contentHash && review.availabilities === availabilitiesKey(profile)
  const { fit, reason } = quoted
    ? { fit: review.datesFit ?? '', reason: review.datesQuote ?? '' }
    : classifyFit(terms, contracts, profile.availabilities ?? [])
  const said = review && !quoted ? { score, reason: review.reason, at: review.at, hash: review.hash } : review
  const nearby = inPreferredZone(job.location, profile.zones) !== false
  return {
    profileId: profile.id,
    jobId: job._id,
    sourceKey: job.sourceKey,
    company: displayCompany(job),
    title: job.title,
    contractKind: contracts.length === 1 ? (contracts[0] ?? '') : contractKind(job.contractType, job.title),
    location: job.location,
    url: job.url,
    channel: job.channel ?? 'site',
    sourceName: sourceLabel(job.sourceKey),
    firstSeenAt: job.firstSeenAt,
    publishedAt: job.publishedAt,
    active: job.active,
    relevant: relevant && compiled.eligible(job),
    priority,
    score,
    ruleScore: rules.score,
    review: said,
    hash: job.contentHash,
    keywords: rules.matches,
    fit,
    fitReason: reason,
    startLabel: terms.start?.label ?? (terms.asap ? 'dès que possible' : undefined),
    durationLabel: terms.duration?.label,
    nearby,
    rank: score * SCORE_RANK + Math.max(0, FITS.indexOf(fit)) * DATES_RANK + (job.publishedAt ?? job.firstSeenAt),
  }
}

/** Sorts offers for every profile that uses the pipeline. Call `flush` once at the end. */
export async function createSorter(ctx: MutationCtx, only?: string) {
  const profiles = (await loadProfiles(ctx))
    .filter((profile) => usesPipeline(profile) && (!only || profile.id === only))
    .map((profile) => ({ profile, settings: null as AlertSettings | null, loweredAt: 0, compiled: compileProfile(profile, sourceNames), deltas: { ...NO_COUNTS }, toReview: 0 }))
  for (const item of profiles) {
    item.settings = await alertSettings(ctx, item.profile.id)
    item.loweredAt = (await storedSettings(ctx, item.profile.id))?.loweredAt ?? 0
  }
  const states = new Map<string, Doc<'pipelineStates'> | null>()
  const stateFor = async (profileId: string) => {
    if (!states.has(profileId)) states.set(profileId, await pipelineState(ctx, profileId))
    return states.get(profileId) ?? null
  }
  /** Offers known before the alerts were turned on, or before a sort in progress began, are not news. */
  const isNews = async (job: Doc<'jobs'>, profileId: string) => {
    const state = await stateFor(profileId)
    return Boolean(state?.activatedAt) && !(state?.rebuildStepAt && job.firstSeenAt < (state.rebuildId ?? 0))
  }

  return {
    active: profiles.length > 0,
    /**
     * `quiet`: sorted again because the criteria changed, not because the offer is new.
     * `decision`: the person kept or dismissed it.
     * `review`: Claude just read it.
     */
    async sort(job: Doc<'jobs'>, options: { quiet?: boolean; decision?: string; review?: Omit<Review, 'availabilities'> } = {}) {
      const now = Date.now()
      for (const item of profiles) {
        const { profile, settings, loweredAt, compiled, deltas } = item
        const existing = await ctx.db
          .query('matches')
          .withIndex('by_profile_job', (q) => q.eq('profileId', profile.id).eq('jobId', job._id))
          .unique()
        // The company's site takes over from an email: with its description, it is judged again from scratch.
        const onSite = existing !== null && existing.channel !== 'site' && !job.channel
        const review = options.review ? { ...options.review, availabilities: availabilitiesKey(profile) } : onSite ? undefined : existing?.review
        const offer = describeOffer(job, profile, compiled, review)
        const triage = options.decision ?? existing?.triage ?? 'nouveau'
        const rankOf = (pending: string | undefined) =>
          settings && compiled.eligible(job) ? reviewRank({ ...offer, triage, pending }, settings) : undefined
        if (!existing && !options.decision && !job.active) continue
        if (!existing && !options.decision && !offer.relevant && rankOf(undefined) === undefined) continue
        const known = !existing
          ? options.quiet || !(await isNews(job, profile.id)) || undefined
          : onSite
            ? undefined
            : // A row without the score of the rules was there before reviews existed.
              existing.known || (existing.ruleScore === undefined && !existing.pending) || undefined
        const view = viewOf({ ...offer, triage })
        let { pending, alertedAt } = existing ?? {}
        const wanted = (view === 'a_trier' || view === 'hors_dates') && settings !== null && deservesAlert(offer, settings)
        if (!wanted) pending = undefined
        else if (!alertedAt && !pending) {
          // Stored before a threshold went down: only a first review can still make it ring.
          const old = job._creationTime <= loweredAt
          if (options.review && !known && !existing?.triagedAt && !(old && existing?.review)) pending = 'avis'
          else if (old && !options.decision) pending = undefined
          // Known from an email: silent, and not marked, so that the company's site can still announce it.
          else if (fromMail(offer) && (existing || options.quiet) && !options.decision) pending = undefined
          else if (options.quiet || options.decision || options.review || !(await isNews(job, profile.id))) alertedAt = now
          else pending = 'collecte'
        }
        const row: Row = {
          ...offer,
          triage,
          triagedAt: options.decision ? now : existing?.triagedAt,
          view,
          known,
          pending,
          waitUntil: pending === 'avis' ? existing?.waitUntil : undefined,
          reviewRank: rankOf(pending),
          alertedAt,
        }
        item.toReview += Number(row.reviewRank !== undefined) - Number(existing?.reviewRank !== undefined)
        if (existing) {
          const changed = (Object.keys(row) as Array<keyof Row>).some((key) => JSON.stringify(row[key]) !== JSON.stringify(existing[key]))
          if (changed) await ctx.db.patch(existing._id, row)
        } else await ctx.db.insert('matches', row)
        if (existing?.view !== view) {
          if (isView(existing?.view)) deltas[existing.view] -= 1
          if (isView(view)) deltas[view] += 1
        }
      }
    },
    /** Counters move in the same transaction as the rows, so they never drift. */
    async flush() {
      for (const item of profiles) {
        const { profile, deltas } = item
        if (!item.toReview && VIEWS.every((view) => deltas[view] === 0)) continue
        const state = await stateFor(profile.id)
        if (!state) continue
        const counts = { ...state.counts }
        for (const view of VIEWS) counts[view] += deltas[view]
        const toReview = Math.max(0, (state.toReview ?? 0) + item.toReview)
        await ctx.db.patch(state._id, { counts, toReview })
        states.set(profile.id, { ...state, counts, toReview })
        item.toReview = 0
        for (const view of VIEWS) deltas[view] = 0
      }
    },
  }
}

export async function descriptionOf(ctx: QueryCtx, jobId: Id<'jobs'>) {
  return (await ctx.db.query('jobDetails').withIndex('by_job', (q) => q.eq('jobId', jobId)).unique())?.description ?? ''
}
