import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

// The token travels through a third party (ntfy): it opens one offer, to sort it or to ask for
// its CV and letter, and nothing else.

const LIFETIME = 30 * 24 * 60 * 60 * 1000
/** 192 random bits, base64url. */
const TOKEN = /^[\w-]{32}$/

export async function fingerprint(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function addLink(ctx: MutationCtx, link: { hash: string; profileId: string; jobId: Id<'jobs'> }) {
  if (!/^[0-9a-f]{64}$/.test(link.hash)) throw new Error('Empreinte invalide')
  const now = Date.now()
  await ctx.db.insert('phoneLinks', { ...link, expiresAt: now + LIFETIME })
  for (const old of await ctx.db.query('phoneLinks').withIndex('by_expires', (q) => q.lt('expiresAt', now)).take(20)) await ctx.db.delete(old._id)
}

/** The offer a token opens, or null: unknown and expired look the same. */
export async function openLink(ctx: QueryCtx, token: string) {
  if (!TOKEN.test(token)) return null
  const hash = await fingerprint(token)
  const link = await ctx.db.query('phoneLinks').withIndex('by_hash', (q) => q.eq('hash', hash)).unique()
  return link && link.expiresAt > Date.now() ? { profileId: link.profileId, jobId: link.jobId } : null
}
