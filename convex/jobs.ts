import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { absorbCopy, createTwinFinder, LINKEDIN } from './lib/duplicates'
import { loadProfile, type RadarProfile } from './lib/profiles'
import { compileProfile, contractKind, normalize } from './lib/scoring'
import { createSorter, termsOf } from './lib/matching'
import { isLonger, textHash } from './lib/reviews'
import { recordSuccess } from './lib/sourceHealth'
import { displayCompany, sourceDirectory, sourceNames } from './lib/sources'

export const jobInput = v.object({
  sourceKey: v.string(),
  externalId: v.string(),
  company: v.string(),
  title: v.string(),
  service: v.string(),
  businessArea: v.string(),
  contractType: v.string(),
  location: v.string(),
  url: v.string(),
  description: v.string(),
  requiredExperienceYears: v.optional(v.number()),
  skills: v.array(v.string()),
  categories: v.array(v.string()),
  techScore: v.number(),
  marketScore: v.number(),
  fitScore: v.number(),
  totalScore: v.number(),
  priority: v.string(),
  relevant: v.boolean(),
  publishedAt: v.optional(v.number()),
})

const DAY = 24 * 60 * 60 * 1000

// Every active offer. Descriptions live in jobDetails, so a job document is
// ~1 KB and the whole catalogue stays far below Convex's 16 MB read limit.
// Never put long text back on `jobs`.
async function activeJobs(ctx: QueryCtx) {
  return await ctx.db
    .query('jobs')
    .withIndex('by_active_score', (q) => q.eq('active', true))
    .collect()
}

function personalize(jobs: Doc<'jobs'>[], profile: RadarProfile, now: number) {
  const compiled = compileProfile(profile, sourceNames)
  return jobs
    .filter(compiled.eligible)
    .map(({ description: _description, ...job }) => {
      const result = compiled.score(job)
      return {
        ...job,
        sourceName: sourceNames[job.sourceKey] ?? job.company,
        displayCompany: displayCompany(job),
        contractKind: contractKind(job.contractType, job.title),
        profileScore: result.score,
        profilePriority: result.priority,
        profileRelevant: result.relevant,
        matches: result.matches,
        isNew: job.firstSeenAt >= now - 3 * DAY,
        // Seen for the first time in the last day: the offer has just come out.
        justPublished: job.firstSeenAt >= now - DAY,
      }
    })
    .sort((a, b) => b.profileScore - a.profileScore || b.firstSeenAt - a.firstSeenAt)
}

type PersonalJob = ReturnType<typeof personalize>[number]

function countBy(jobs: PersonalJob[], key: (job: PersonalJob) => string[], limit: number) {
  const counts = new Map<string, number>()
  for (const job of jobs) for (const name of new Set(key(job))) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit)
}

/** Radar for one profile: every active offer, scored and filtered server-side. */
export const radar = query({
  args: {
    profileId: v.optional(v.string()),
    search: v.optional(v.string()),
    priority: v.optional(v.string()),
    scope: v.optional(v.string()),
    contract: v.optional(v.string()),
    sort: v.optional(v.string()),
    justPublished: v.optional(v.boolean()),
    page: v.optional(v.number()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const profile = await loadProfile(ctx, args.profileId)
    const now = Date.now()
    const eligible = personalize(await activeJobs(ctx), profile, now)
    const relevant = eligible.filter((job) => job.profileRelevant)
    const needle = normalize(args.search ?? '')
    const filtered = eligible.filter((job) => {
      if (args.scope !== 'all' && !job.profileRelevant) return false
      if (args.priority && args.priority !== 'all' && job.profilePriority !== args.priority) return false
      if (args.contract && args.contract !== 'all' && job.contractKind !== args.contract) return false
      if (args.justPublished && !job.justPublished) return false
      if (!needle) return true
      return normalize(
        [job.title, job.displayCompany, job.sourceName, job.service, job.location, job.businessArea, ...job.skills].join(' '),
      ).includes(needle)
    })
    if (args.sort === 'recent') filtered.sort((a, b) => b.firstSeenAt - a.firstSeenAt || b.profileScore - a.profileScore)
    const pageSize = Math.min(50, Math.max(5, args.pageSize ?? 20))
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
    const page = Math.min(Math.max(0, args.page ?? 0), pages - 1)
    return {
      profile: { id: profile.id, name: profile.name },
      counts: {
        eligible: eligible.length,
        relevant: relevant.length,
        p1: relevant.filter((job) => job.profilePriority === 'P1').length,
        p2: relevant.filter((job) => job.profilePriority === 'P2').length,
        markets: relevant.filter((job) => job.marketScore >= 4).length,
        fresh: relevant.filter((job) => job.isNew).length,
        justPublished: relevant.filter((job) => job.justPublished).length,
      },
      contracts: countBy(eligible, (job) => [job.contractKind], 10),
      skills: countBy(relevant, (job) => job.skills, 12),
      companies: countBy(relevant, (job) => [job.sourceName], 8),
      total: filtered.length,
      page,
      pages,
      pageSize,
      items: filtered.slice(page * pageSize, page * pageSize + pageSize),
    }
  },
})

/** Live preview of unsaved profile criteria in the editor. */
export const profilePreview = query({
  args: {
    draft: v.object({
      contractTypes: v.array(v.string()),
      targetKeywords: v.array(v.string()),
      excludedKeywords: v.optional(v.array(v.string())),
      techRoles: v.optional(v.string()),
      marketFocus: v.optional(v.string()),
      maxExperienceYears: v.optional(v.number()),
      companyFilterMode: v.optional(v.string()),
      companies: v.optional(v.array(v.string())),
      weights: v.object({ tech: v.number(), market: v.number(), fit: v.number() }),
    }),
  },
  handler: async (ctx, { draft }) => {
    const profile: RadarProfile = {
      id: 'draft',
      name: 'Aperçu',
      email: '',
      emails: [],
      enabled: true,
      frequency: 'daily',
      weekday: 1,
      hour: 6,
      excludedKeywords: [],
      techRoles: 'include',
      marketFocus: 'all',
      ownerEmail: '',
      maxExperienceYears: 2,
      companyFilterMode: 'all',
      companies: [],
      ...draft,
    }
    const eligible = personalize(await activeJobs(ctx), profile, Date.now())
    const relevant = eligible.filter((job) => job.profileRelevant)
    return {
      eligible: eligible.length,
      relevant: relevant.length,
      p1: relevant.filter((job) => job.profilePriority === 'P1').length,
      top: relevant.slice(0, 5).map((job) => ({
        _id: job._id,
        title: job.title,
        company: job.displayCompany,
        score: job.profileScore,
        priority: job.profilePriority,
        matches: job.matches,
      })),
    }
  },
})

/** Sources, crawl health and global counters. Cheap: never reads job documents. */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const latestRun = await ctx.db.query('crawlRuns').withIndex('by_started_at').order('desc').first()
    const sources = await Promise.all(
      sourceDirectory.map(async (source) => {
        const recent = await ctx.db
          .query('crawlRuns')
          .withIndex('by_source_started', (q) => q.eq('sourceKey', source.key))
          .order('desc')
          .take(3)
        const latest = recent[0]
        // While a run is in progress, keep showing the previous figures.
        const lastDone = recent.find((run) => run.status !== 'running')
        return {
          ...source,
          status: source.unavailable
            ? 'blocked'
            : latest?.status === 'running'
              ? 'running'
              : latest?.status === 'error'
                ? 'error'
                : latest
                  ? 'connected'
                  : 'pending',
          jobs: lastDone?.discovered ?? 0,
          relevant: lastDone?.relevant ?? 0,
          lastRunAt: latest?.finishedAt ?? latest?.startedAt,
          error: latest?.status === 'error' ? latest.error : source.unavailable,
        }
      }),
    )
    return {
      latestRun,
      sources,
      stats: {
        total: sources.reduce((sum, source) => sum + source.jobs, 0),
        relevant: sources.reduce((sum, source) => sum + source.relevant, 0),
        connected: sources.filter((source) => source.status === 'connected' || source.status === 'running').length,
        errors: sources.filter((source) => source.status === 'error').length,
      },
    }
  },
})

/** One offer with its full description, for the detail panel and the workflow. */
export const detail = query({
  args: { jobId: v.id('jobs'), profileId: v.optional(v.string()) },
  handler: async (ctx, { jobId, profileId }) => {
    const job = await ctx.db.get(jobId)
    if (!job) return null
    const details = await ctx.db
      .query('jobDetails')
      .withIndex('by_job', (q) => q.eq('jobId', jobId))
      .unique()
    const profile = await loadProfile(ctx, profileId)
    const compiled = compileProfile(profile, sourceNames)
    const result = compiled.score(job)
    const { description: legacy, ...rest } = job
    return {
      ...rest,
      description: details?.description ?? legacy ?? '',
      sourceName: sourceNames[job.sourceKey] ?? job.company,
      displayCompany: displayCompany(job),
      contractKind: contractKind(job.contractType, job.title),
      profileScore: result.score,
      profilePriority: result.priority,
      matches: result.matches,
      eligible: compiled.eligible(job),
    }
  },
})

/** Data behind a profile's email report (also used by the in-app preview). */
export const reportData = query({
  args: { profileId: v.string() },
  handler: async (ctx, { profileId }) => {
    const profile = await loadProfile(ctx, profileId)
    const now = Date.now()
    const eligible = personalize(await activeJobs(ctx), profile, now)
    const relevant = eligible.filter((job) => job.profileRelevant)
    const fallbackWindow = profile.frequency === 'daily' ? 36 * 60 * 60 * 1000 : 8 * DAY
    const since = profile.lastReportAt ?? now - fallbackWindow
    const fresh = relevant.filter((job) => job.firstSeenAt >= since)
    const pick = (fresh.length ? fresh : relevant).slice(0, 12)
    return {
      profile: {
        id: profile.id,
        name: profile.name,
        emails: profile.emails,
        frequency: profile.frequency,
        contractTypes: profile.contractTypes,
        targetKeywords: profile.targetKeywords,
      },
      since,
      generatedAt: now,
      stats: {
        eligible: eligible.length,
        relevant: relevant.length,
        p1: relevant.filter((job) => job.profilePriority === 'P1').length,
        fresh: fresh.length,
      },
      showingFresh: fresh.length > 0,
      jobs: pick.map((job) => ({
        title: job.title,
        company: job.displayCompany,
        service: job.service,
        location: job.location,
        contract: job.contractKind === 'Autre' ? job.contractType : job.contractKind,
        url: job.url,
        score: job.profileScore,
        priority: job.profilePriority,
        markets: job.marketScore >= 4,
        experience: job.requiredExperienceYears,
        skills: job.skills.slice(0, 6),
        matches: job.matches,
        justPublished: job.justPublished,
      })),
      skills: countBy(relevant, (job) => job.skills, 10),
    }
  },
})

const RUN_HISTORY = 30 * DAY

export const startRun = mutation({
  args: { sourceKey: v.string() },
  handler: async (ctx, args) => {
    // Fast rounds write many of these lines: only the last month is useful.
    const old = await ctx.db
      .query('crawlRuns')
      .withIndex('by_source_started', (q) => q.eq('sourceKey', args.sourceKey).lt('startedAt', Date.now() - RUN_HISTORY))
      .take(20)
    for (const run of old) await ctx.db.delete(run._id)
    return await ctx.db.insert('crawlRuns', {
      sourceKey: args.sourceKey,
      startedAt: Date.now(),
      status: 'running',
      discovered: 0,
      relevant: 0,
    })
  },
})

const comparedFields = [
  'company',
  'title',
  'service',
  'businessArea',
  'contractType',
  'location',
  'url',
  'requiredExperienceYears',
  'techScore',
  'marketScore',
  'fitScore',
  'totalScore',
  'priority',
  'relevant',
] as const

function sameJob(existing: Doc<'jobs'>, job: Omit<typeof jobInput.type, 'description' | 'publishedAt'>) {
  return (
    existing.active &&
    existing.description === undefined &&
    comparedFields.every((field) => existing[field] === job[field]) &&
    existing.skills.join('|') === job.skills.join('|') &&
    existing.categories.join('|') === job.categories.join('|')
  )
}

/** Writes one offer if it is new or changed, then sorts it. Absent `channel` = career site. */
export async function storeOffer(
  ctx: MutationCtx,
  { sorter, twins, job: input, seenAt, channel }: {
    sorter: Awaited<ReturnType<typeof createSorter>>
    twins: ReturnType<typeof createTwinFinder>
    job: typeof jobInput.type
    seenAt: number
    channel?: string
  },
) {
  const now = Date.now()
  const { description, publishedAt: published, ...job } = input
  const existing = await ctx.db
    .query('jobs')
    .withIndex('by_source_external', (q) => q.eq('sourceKey', job.sourceKey).eq('externalId', job.externalId))
    .unique()
  const details = existing
    ? await ctx.db
        .query('jobDetails')
        .withIndex('by_job', (q) => q.eq('jobId', existing._id))
        .unique()
    : null
  // Sites push the date forward when they refresh an offer: the first one is the real one.
  const dates = [existing?.publishedAt, published && published > 0 ? Math.min(published, now) : undefined]
  const publishedAt = dates.some(Boolean) ? Math.min(...dates.filter((date): date is number => Boolean(date))) : undefined
  const firstSeenAt = existing?.firstSeenAt ?? seenAt
  const same = Boolean(existing && existing.channel === channel && sameJob(existing, job))
  if (existing && same && existing.terms && existing.contentHash && existing.publishedAt === publishedAt && details?.description === description) {
    // Unchanged offer: a tiny write instead of rewriting everything keeps
    // collections under the 4 MiB/s write budget of self-hosted Convex.
    if (existing.lastSeenAt !== seenAt) await ctx.db.patch(existing._id, { lastSeenAt: seenAt })
    return
  }
  const values = {
    ...job,
    // Explicitly clear stale values (undefined removes the field).
    requiredExperienceYears: job.requiredExperienceYears,
    description: undefined,
    publishedAt,
    terms: termsOf({ title: job.title, publishedAt, firstSeenAt }, description),
    contentHash: textHash(job.title, description),
    active: true,
    channel,
    lastSeenAt: seenAt,
    updatedAt: existing && same ? existing.updatedAt : now,
  }
  const jobId = existing?._id ?? (await ctx.db.insert('jobs', { ...values, firstSeenAt }))
  if (existing) await ctx.db.patch(jobId, values)
  if (!details) await ctx.db.insert('jobDetails', { jobId, description, updatedAt: now })
  else if (details.description !== description) await ctx.db.patch(details._id, { description, updatedAt: now })
  const stored = await ctx.db.get(jobId)
  if (!stored) return
  if (!existing && channel !== LINKEDIN) {
    const copy = await twins.copy(stored)
    if (copy) {
      await absorbCopy(ctx, copy, stored)
      twins.forget()
    }
  }
  // More of the same text, or an offer stored before fingerprints existed: nothing new about it.
  const quiet = existing?.channel === channel && Boolean(existing && (!existing.contentHash || (details && isLonger(details.description, description))))
  if (sorter.active) await sorter.sort(stored, { quiet })
}

export const upsertBatch = mutation({
  args: { jobs: v.array(jobInput), seenAt: v.number() },
  handler: async (ctx, args) => {
    const sorter = await createSorter(ctx)
    const twins = createTwinFinder(ctx)
    for (const job of args.jobs) await storeOffer(ctx, { sorter, twins, job, seenAt: args.seenAt })
    await sorter.flush()
  },
})

async function closeJobs(ctx: MutationCtx, jobs: Doc<'jobs'>[]) {
  if (!jobs.length) return
  const sorter = await createSorter(ctx)
  for (const job of jobs) {
    await ctx.db.patch(job._id, { active: false, updatedAt: Date.now() })
    if (sorter.active) await sorter.sort({ ...job, active: false })
  }
  await sorter.flush()
}

/** Light run: only what changed was sent, and these offers left the site. */
export const closeOffers = mutation({
  args: { sourceKey: v.string(), externalIds: v.array(v.string()) },
  handler: async (ctx, { sourceKey, externalIds }) => {
    const closed: Doc<'jobs'>[] = []
    for (const externalId of externalIds) {
      const job = await ctx.db
        .query('jobs')
        .withIndex('by_source_external', (q) => q.eq('sourceKey', sourceKey).eq('externalId', externalId))
        .unique()
      if (job?.active) closed.push(job)
    }
    await closeJobs(ctx, closed)
    return null
  },
})

/** Full run: closes what this run did not see. Returns where to go on, or null at the end. */
export const closeMissing = mutation({
  args: { sourceKey: v.string(), seenAt: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { sourceKey, seenAt, cursor }): Promise<string | null> => {
    const page = await ctx.db
      .query('jobs')
      .withIndex('by_source_active', (q) => q.eq('sourceKey', sourceKey).eq('active', true))
      .paginate({ numItems: 50, cursor })
    await closeJobs(ctx, page.page.filter((job) => job.lastSeenAt < seenAt))
    return page.isDone ? null : page.continueCursor
  },
})

export const finishRun = mutation({
  args: {
    runId: v.id('crawlRuns'),
    sourceKey: v.string(),
    discovered: v.number(),
    relevant: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.runId, {
      finishedAt: Date.now(),
      status: 'success',
      discovered: args.discovered,
      relevant: args.relevant,
    })
    await recordSuccess(ctx, args.sourceKey, args.discovered, args.runId)
  },
})

export const failRun = mutation({
  args: { runId: v.id('crawlRuns'), error: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.runId, {
      finishedAt: Date.now(),
      status: 'error',
      error: args.error.slice(0, 500),
    })
  },
})
