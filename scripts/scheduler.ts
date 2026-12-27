import { preferredSources, sourceDirectory } from '../convex/lib/sources'
import { DAY_END, DAY_START, isDaytime, nextDaytime } from '../convex/lib/clock'

// When to read each source again. Pure bookkeeping: no network, no timer, so it can be tested
// with an invented clock.

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Where the first hours of an offer matter most. Overridden by PRIORITY_SOURCES. */
export const defaultPriorities = preferredSources

/** Three to four minutes each when nothing is in memory: last. */
const HEAVY = ['thales', 'safran']

export type PaceConfig = {
  priorities: string[]
  priorityMs: number
  otherMs: number
  /** Two separate lanes: a slow source never holds back a priority one. */
  priorityLanes: number
  otherLanes: number
  /** Gap between two starts during the first round after a restart. */
  firstRoundGapMs: number
}

const minutes = (value: string | undefined, fallback: number) => {
  const parsed = Number(value)
  // Below ten minutes, the sites would rightly take us for an attack.
  return (Number.isFinite(parsed) && parsed >= 10 ? parsed : fallback) * MINUTE
}

export function paceFromEnv(env: Record<string, string | undefined> = process.env): PaceConfig {
  const keys = (env.PRIORITY_SOURCES ?? '').split(',').map((key) => key.trim()).filter(Boolean)
  const unknown = keys.filter((key) => !sourceDirectory.some((source) => source.key === key))
  if (unknown.length) console.warn(`PRIORITY_SOURCES : source(s) inconnue(s) ignorée(s) : ${unknown.join(', ')}`)
  return {
    priorities: keys.length ? keys : defaultPriorities,
    priorityMs: minutes(env.PRIORITY_INTERVAL_MIN, 30),
    otherMs: minutes(env.OTHER_INTERVAL_MIN, 180),
    priorityLanes: 2,
    otherLanes: 1,
    firstRoundGapMs: 40_000,
  }
}

export type SavedPace = { key: string; nextAttemptAt: number | null; errors: number; declared: string | null; until: number | null }
type Slot = { key: string; next: number; errors: number; running: boolean; declared: string | null; until: number | null }

const DATABASE_RETRY = 10 * MINUTE

/** A source known to be closed or blocked is still tried now and then. */
const DECLARED_EVERY = 12 * HOUR

export function createScheduler(keys: string[], config: PaceConfig, random: () => number = Math.random) {
  const slots = new Map<string, Slot>()
  const jitter = (delay: number) => delay * (0.85 + random() * 0.3)
  const isPriority = (key: string) => config.priorities.includes(key)

  function nextTime(slot: Slot, now: number, retryAt = 0) {
    const fast = isPriority(slot.key) && isDaytime(now)
    const base = fast ? config.priorityMs : Math.max(config.otherMs, isPriority(slot.key) ? config.priorityMs : 0)
    let next = now + jitter(base * Math.min(4, 2 ** slot.errors))
    // Nothing of the night should wait until mid-morning: priorities are read again at 7 h.
    if (!slot.errors && isPriority(slot.key) && !isDaytime(now)) next = Math.min(next, nextDaytime(now) + random() * 15 * MINUTE)
    if (slot.declared && slot.errors) {
      next = Math.max(next, now + jitter(DECLARED_EVERY))
      // Closed until a known day: be there when it opens.
      if (slot.until) next = Math.min(next, slot.until + random() * 10 * MINUTE)
    }
    return Math.round(Math.max(next, retryAt))
  }

  /** The announced day has come: back to the normal pace, without the wait built up meanwhile. */
  function expire(slot: Slot, now: number) {
    if (!slot.declared || !slot.until || slot.until > now) return
    Object.assign(slot, { declared: null, until: null, errors: 0 })
  }

  return {
    /** First round: spread out, priorities first, and no source before the date it had been given. */
    start(now: number, saved: SavedPace[]) {
      const known = new Map(saved.map((item) => [item.key, item]))
      const order = [...keys].sort(
        (a, b) => Number(HEAVY.includes(a)) - Number(HEAVY.includes(b)) || Number(isPriority(b)) - Number(isPriority(a)),
      )
      order.forEach((key, index) => {
        const item = known.get(key)
        slots.set(key, {
          key,
          next: Math.max(now + index * config.firstRoundGapMs, item?.nextAttemptAt ?? 0),
          errors: item?.errors ?? 0,
          running: false,
          declared: item?.declared ?? null,
          until: item?.until ?? null,
        })
      })
    },
    /** Suspensions are declared while the worker is running. */
    declare(saved: SavedPace[], now: number) {
      for (const item of saved) {
        const slot = slots.get(item.key)
        if (!slot) continue
        expire(slot, now)
        const over = item.until !== null && item.until <= now
        Object.assign(slot, { declared: over ? null : item.declared, until: over ? null : item.until })
      }
    },
    /** Sources to start now. `onlyPriorities`: a full collection is already reading the others. */
    due(now: number, onlyPriorities = false) {
      const running = [...slots.values()].filter((slot) => slot.running)
      const ready = [...slots.values()].filter((slot) => !slot.running && slot.next <= now).sort((a, b) => a.next - b.next)
      const started: string[] = []
      const priorities = running.filter((slot) => isPriority(slot.key)).length
      const free = { priority: config.priorityLanes - priorities, other: onlyPriorities ? 0 : config.otherLanes - (running.length - priorities) }
      for (const slot of ready) {
        const lane = isPriority(slot.key) ? 'priority' : 'other'
        if (free[lane] <= 0) continue
        free[lane] -= 1
        slot.running = true
        started.push(slot.key)
      }
      return started
    },
    /** End of an attempt, whoever started it. Returns the date of the next one. */
    settled(key: string, now: number, failure: { retryAt?: number; database?: boolean } | null) {
      const slot = slots.get(key)
      if (!slot) return undefined
      slot.running = false
      expire(slot, now)
      // Our own database was too busy: nothing wrong with the site, so come back soon.
      if (failure?.database) {
        slot.next = Math.round(now + jitter(DATABASE_RETRY))
        return slot.next
      }
      slot.errors = failure ? slot.errors + 1 : 0
      slot.next = nextTime(slot, now, failure?.retryAt)
      return slot.next
    },
    describe: () =>
      `${config.priorities.length} sources prioritaires toutes les ${config.priorityMs / MINUTE} min de ${DAY_START} h à ${DAY_END} h, les autres toutes les ${config.otherMs / MINUTE} min`,
  }
}
