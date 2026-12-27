import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, type MutationCtx } from './_generated/server'

// Drafts to put in the person's own mailbox. The worker side (scripts/mail-draft.ts) only
// writes in the drafts folder: nothing here can send an email.

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const CLAIM_LASTS = 5 * MINUTE
/** Never put in the mailbox: the CV does not stay on the server for ever. */
const KEEP_WAITING = 7 * DAY
const RETRIES = [1, 5, 15, 60, 180]

export const MAX_FILES = 5
/** Gmail refuses messages above 25 MB once encoded (a third more than the files). */
export const MAX_TOTAL_BYTES = 15 * 1024 * 1024

/** Files sent for a draft are deleted, unless the application still uses them. */
export async function deleteFiles(ctx: MutationCtx, files: Id<'_storage'>[]) {
  if (!files.length) return
  const used = new Set<string>()
  for (const candidate of await ctx.db.query('candidates').collect()) if (candidate.file) used.add(candidate.file.storageId)
  for (const application of await ctx.db.query('applications').collect()) {
    for (const file of [application.cvFile, application.letterFile]) if (file) used.add(file)
  }
  for (const file of new Set(files)) if (!used.has(file) && (await ctx.db.system.get(file))) await ctx.storage.delete(file)
}

/** What is left once the draft is in the mailbox, or given up: neither text nor files. */
async function close(ctx: MutationCtx, draft: Doc<'drafts'>, values: Partial<Doc<'drafts'>>) {
  await deleteFiles(ctx, draft.attachments.map((file) => file.storageId))
  await ctx.db.patch(draft._id, { ...values, attachments: [], body: '', nextAt: undefined, updatedAt: Date.now() })
}

export const claim = mutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const draft = await ctx.db
      .query('drafts')
      .withIndex('by_next', (q) => q.gt('nextAt', 0).lte('nextAt', now))
      .first()
    if (!draft) return null
    await ctx.db.patch(draft._id, { nextAt: now + CLAIM_LASTS, attempts: draft.attempts + 1, updatedAt: now })
    return {
      id: draft._id,
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
      // The same on every attempt: a draft already in the mailbox is not written twice.
      messageId: `<brouillon-${draft._id}@market-radar.local>`,
      attachments: await Promise.all(
        draft.attachments.map(async ({ storageId, filename }) => ({ filename, url: await ctx.storage.getUrl(storageId) })),
      ),
    }
  },
})

export const done = mutation({
  args: { id: v.id('drafts'), openUrl: v.optional(v.string()) },
  handler: async (ctx, { id, openUrl }) => {
    const draft = await ctx.db.get(id)
    if (draft && draft.status !== 'pret') await close(ctx, draft, { status: 'pret', openUrl, error: undefined })
    return null
  },
})

export const failed = mutation({
  args: { id: v.id('drafts'), error: v.string(), final: v.boolean() },
  handler: async (ctx, args) => {
    const draft = await ctx.db.get(args.id)
    if (!draft || draft.status !== 'en_attente') return null
    const error = args.error.slice(0, 300)
    const wait = RETRIES[draft.attempts - 1]
    if (args.final || !wait) await close(ctx, draft, { status: 'erreur', error })
    else await ctx.db.patch(draft._id, { error, nextAt: Date.now() + wait * MINUTE, updatedAt: Date.now() })
    return null
  },
})

/** Once a day, even when no mailbox is set up. */
export const clean = mutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query('drafts')
      .withIndex('by_status_created', (q) => q.eq('status', 'en_attente').lt('createdAt', Date.now() - KEEP_WAITING))
      .take(50)
    for (const draft of old) await close(ctx, draft, { status: 'erreur', error: 'Jamais déposé en 7 jours : le brouillon et ses PDF ont été effacés.' })
    return old.length
  },
})
