import type { RadarProfile } from './profiles'
import { offeredContracts } from './matching'
import { availabilityMonths, parseDay, type OfferTerms } from './schedule'

// Two bars on the same months: when the person is free, when the offer runs.

const DAY = 24 * 60 * 60 * 1000
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']

/** Months since year 0, with a fraction. */
type Bar = { from: number; to: number; label: string }
export type Timeline = { from: number; to: number; you: Bar; offer: Bar }

function monthOf(at: number) {
  const date = new Date(at)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return year * 12 + month + (date.getUTCDate() - 1) / length
}

const name = (month: number) => MONTHS[Math.floor(month) % 12] ?? ''
const day = (at: number) => {
  const date = new Date(at)
  return `${date.getUTCDate() === 1 ? '1er' : date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

function offerBar(terms: OfferTerms, you: Bar): Bar {
  const { start, duration } = terms
  const length = duration?.min ?? you.to - you.from
  if (!start) {
    const label = duration ? `${duration.label}, début à préciser` : terms.asap ? 'dès que possible' : 'dates à préciser'
    return { from: you.from, to: you.from + length, label }
  }
  const from = monthOf(start.from)
  const to = from + length
  if (!duration) return { from, to, label: `dès ${start.label}` }
  const whole = from % 1 === 0 && length <= 6 && from >= you.from && to <= you.to && !start.flexible && !duration.flexible
  return { from, to, label: whole ? `${name(from)} à ${name(to - 0.01)}` : `${duration.label}, dès ${name(from)}` }
}

export function timelineOf(job: { title: string; contractType: string }, terms: OfferTerms, profile: RadarProfile): Timeline | null {
  const contracts = offeredContracts(job.contractType, job.title)
  const availability = profile.availabilities?.find((item) => contracts.includes(item.contract))
  if (!availability) return null
  const start = parseDay(availability.startDate)
  const from = monthOf(start)
  const months = availabilityMonths(availability) ?? 1
  const end = availability.endDate ? parseDay(availability.endDate) : undefined
  const you = {
    from,
    to: end === undefined ? from + months : monthOf(end + DAY),
    label: end === undefined ? `${months} mois dès le ${day(start)}` : `${day(start)} au ${day(end)}`,
  }
  const offer = offerBar(terms, you)
  const [first, last] = [Math.floor(you.from) - 1, Math.ceil(you.to) + 1]
  return {
    // The whole offer is shown, up to a year around the dates of the person.
    from: Math.max(first - 12, Math.min(first, Math.floor(offer.from))),
    to: Math.min(last + 12, Math.max(last, Math.ceil(offer.to))),
    you,
    offer,
  }
}
