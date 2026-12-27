// Paris time without Intl: the EU changes its clocks at 01:00 UTC on the last
// Sundays of March and October.

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** Sites are read more often between these two hours. */
export const DAY_START = 7
export const DAY_END = 22

function lastSunday(year: number, month: number) {
  const last = new Date(Date.UTC(year, month + 1, 0))
  return Date.UTC(year, month, last.getUTCDate() - last.getUTCDay(), 1)
}

export function parisOffset(at: number) {
  const year = new Date(at).getUTCFullYear()
  return at >= lastSunday(year, 2) && at < lastSunday(year, 9) ? 2 * HOUR : HOUR
}

export function parisTime(at: number) {
  const local = new Date(at + parisOffset(at))
  return { hour: local.getUTCHours(), minute: local.getUTCMinutes(), day: local.toISOString().slice(0, 10) }
}

/** Epoch of a Paris wall-clock time, `day` as YYYY-MM-DD. */
export function parisEpoch(day: string, hour = 0) {
  const naive = Date.parse(`${day}T00:00:00Z`) + hour * HOUR
  return naive - parisOffset(naive - HOUR)
}

export function isDaytime(at: number) {
  const { hour } = parisTime(at)
  return hour >= DAY_START && hour < DAY_END
}

/** `at` itself during the day, else 7 h the next morning. */
export function nextDaytime(at: number) {
  if (isDaytime(at)) return at
  const { hour, day } = parisTime(at)
  return parisEpoch(hour < DAY_START ? day : new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10), DAY_START)
}

/** Calendar days between two moments, in Paris. */
export function daysBetween(from: number, to: number) {
  return Math.round((Date.parse(parisTime(to).day) - Date.parse(parisTime(from).day)) / DAY)
}

/** Hours without alerts, in minutes since midnight in Paris. May span midnight. */
export type Quiet = { start: number; end: number }

export function isQuiet(at: number, { start, end }: Quiet) {
  const { hour, minute } = parisTime(at)
  const now = hour * 60 + minute
  return start <= end ? now >= start && now < end : now >= start || now < end
}

/** `at` itself when alerts may ring, else the end of the quiet hours. */
export function nextLoud(at: number, quiet: Quiet) {
  if (!isQuiet(at, quiet)) return at
  const { hour, minute, day } = parisTime(at)
  const today = hour * 60 + minute < quiet.end
  return parisEpoch(today ? day : new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10), quiet.end / 60)
}
