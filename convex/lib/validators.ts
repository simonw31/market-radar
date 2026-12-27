import { v } from 'convex/values'

/** See `Availability` in schedule.ts. Dates are YYYY-MM-DD. */
export const availabilityValidator = v.object({
  contract: v.string(),
  startDate: v.string(),
  endDate: v.optional(v.string()),
  months: v.optional(v.number()),
})

/** See `OfferTerms` in schedule.ts. */
export const termsValidator = v.object({
  start: v.optional(v.object({ from: v.number(), to: v.number(), label: v.string(), flexible: v.boolean() })),
  asap: v.optional(v.boolean()),
  duration: v.optional(v.object({ min: v.number(), max: v.optional(v.number()), label: v.string(), flexible: v.boolean() })),
  long: v.optional(v.string()),
  finalYear: v.optional(v.boolean()),
  summer: v.optional(v.boolean()),
})
