const DAY = 24 * 3_600_000
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

function parse(value: string) {
  const text = value.trim()
  // "2026-12-24T08:30:00Z", "2026/12/24 08:30:00", "2026-12-24"
  const iso = text.match(/^(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/)
  if (iso) {
    if (/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) return Date.parse(text)
    const [, year, month, day, hour = 0, minute = 0] = iso.map(Number)
    return Date.UTC(year ?? 0, (month ?? 0) - 1, day, hour || 0, minute || 0)
  }
  // French order: "27/12/2026", "17-12-2026"
  const french = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})/)
  if (french) return Number(french[2]) <= 12 ? Date.UTC(Number(french[3]), Number(french[2]) - 1, Number(french[1])) : NaN
  // "September 30, 2026", "Sat, 19 Dec 2026 2:00:00 GMT"
  const month = MONTHS.indexOf((text.match(/[A-Za-z]{3,}(?=\.? \d{1,2},? 20\d{2})|(?<=\d )[A-Za-z]{3,}(?= 20\d{2})/)?.[0] ?? '').slice(0, 3).toLowerCase())
  const year = Number(text.match(/\b20\d{2}\b/)?.[0])
  const day = Number(text.match(/\b\d{1,2}\b/)?.[0])
  return month >= 0 && year && day ? Date.UTC(year, month, day) : NaN
}

/**
 * Publication date given by a site, in milliseconds, or undefined when it says nothing usable.
 * Accepts text, seconds and milliseconds.
 */
export function publishedDate(value: unknown): number | undefined {
  const time =
    typeof value === 'number' ? (value < 1e11 ? value * 1000 : value)
    : typeof value === 'string' ? (/^\d{10}(?:\d{3})?$/.test(value) ? Number(value) * (value.length === 10 ? 1000 : 1) : parse(value))
    : NaN
  // A date in the future or from another age is a mistake of the site, not a date.
  return time > Date.UTC(2015, 0, 1) && time < Date.now() + DAY ? Math.round(time) : undefined
}
