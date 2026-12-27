// Start date and duration read from the offer. Recruiters rarely negotiate
// them, so the application must use the offer's values, and say clearly when
// the offer did not give them (then a transparent default is used).

const MONTHS: Record<string, number> = {
  janvier: 1, jan: 1, january: 1,
  fevrier: 2, fev: 2, february: 2, feb: 2,
  mars: 3, march: 3, mar: 3,
  avril: 4, april: 4, apr: 4,
  mai: 5, may: 5,
  juin: 6, june: 6, jun: 6,
  juillet: 7, july: 7, jul: 7,
  aout: 8, august: 8, aug: 8,
  septembre: 9, sept: 9, september: 9, sep: 9,
  octobre: 10, october: 10, oct: 10,
  novembre: 11, november: 11, nov: 11,
  decembre: 12, december: 12, dec: 12,
}
const MONTH = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|')
const MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']

function clean(text: string) {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’`]/g, "'")
    .toLowerCase()
    // "6 moisEt si…", "Duration6 months": glued words in scraped text
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ')
}

const pad = (value: number) => String(value).padStart(2, '0')

export type Schedule = {
  startDate?: string // JJ/MM/AAAA
  startLabel?: string // "janvier 2027", "dès que possible"
  startSource: 'annonce' | 'profil' | 'inconnue'
  startRaw?: string
  duration?: string // months, as text ("6")
  durationSource: 'annonce' | 'profil' | 'défaut' | 'inconnue'
  durationRaw?: string
}

function toDate(day: number | undefined, month: number, year: number | undefined, now: Date) {
  let y = year
  if (!y) {
    // No year: the next occurrence of that month.
    y = now.getFullYear()
    if (month < now.getMonth() + 1) y += 1
  }
  if (y < 100) y += 2000
  return { date: `${pad(day ?? 1)}/${pad(month)}/${y}`, label: `${day && day > 1 ? `${day} ` : ''}${MONTH_NAMES[month - 1]} ${y}` }
}

export function findStart(text: string, now = new Date()) {
  const value = clean(text)
  const lead = String.raw`(?:date de debut|debut(?: du stage| de (?:la )?mission| du contrat| souhaite)?|start(?:ing)?(?: date)?|demarrage|prise de (?:poste|fonction)|a pourvoir|disponibilite)`
  const filler = String.raw`(?:\s|:|-|le |en |a partir (?:de |du )|des |from |in |on |of )*`
  const numeric = new RegExp(`${lead}${filler}(\\d{1,2})[/.-](\\d{1,2})[/.-](\\d{2,4})`)
  const named = new RegExp(`${lead}${filler}(?:(\\d{1,2})(?:er)? )?(${MONTH})\\b\\.?(?: (\\d{4}))?`)
  const fromNamed = new RegExp(`(?:a partir (?:de|du)|des|starting|from) (?:(\\d{1,2})(?:er)? )?(${MONTH})\\b\\.?(?: (\\d{4}))?`)
  const asap = new RegExp(`${lead}${filler}(des que possible|asap|as soon as possible|immediat\\w*)`)
  let match = value.match(numeric)
  if (match) {
    const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])]
    if (month >= 1 && month <= 12) {
      const date = toDate(day, month, year, now)
      return { ...date, raw: match[0].trim() }
    }
  }
  for (const pattern of [named, fromNamed]) {
    match = value.match(pattern)
    if (match) {
      const month = MONTHS[match[2] ?? '']
      if (month) return { ...toDate(match[1] ? Number(match[1]) : undefined, month, match[3] ? Number(match[3]) : undefined, now), raw: match[0].trim() }
    }
  }
  match = value.match(asap)
  if (match) return { date: undefined, label: 'dès que possible', raw: match[0].trim() }
  return null
}

export function findDuration(text: string) {
  const value = clean(text)
  const unit = String.raw`(mois|months?|ans?|years?)`
  const range = String.raw`(\d{1,2})(?:\s*(?:a|-|/|to|ou)\s*(\d{1,2}))?\s*`
  const patterns = [
    new RegExp(`(?:duree(?: du stage| du contrat| de la mission| souhaitee| de l'alternance)?|contract duration|duration)\\s*(?:souhaitee)?\\s*:?\\s*(?:stage (?:de fin d'etudes )?de |de |d'une duree de )?${range}${unit}`),
    new RegExp(`(?:stage|internship|alternance|apprentissage|contrat|cdd|mission|vie)(?: de fin d'etudes)? (?:de |d'une duree de |of )${range}${unit}`),
    new RegExp(`${range}[- ]?(?:mois|months?) (?:internship|stage|d'alternance|d'apprentissage)`),
  ]
  for (const pattern of patterns) {
    const match = value.match(pattern)
    if (!match) continue
    const low = Number(match[1])
    const high = match[2] ? Number(match[2]) : low
    const months = /an|year/.test(match[3] ?? '') ? Math.max(low, high) * 12 : Math.max(low, high)
    if (months >= 1 && months <= 36) return { months: String(months), raw: match[0].trim() }
  }
  return null
}

/** Offer first, then the person's defaults, then a sensible default. */
export function computeSchedule(
  text: string,
  contract: string,
  form: { startDate?: string; contractLength?: string } = {},
  now = new Date(),
): Schedule {
  const start = findStart(text, now)
  const duration = findDuration(text)
  const fallbackDuration = contract === 'Stage' ? '6' : contract === 'Alternance' ? '12' : undefined
  return {
    ...(start
      ? { startDate: start.date, startLabel: start.label, startSource: 'annonce' as const, startRaw: start.raw }
      : form.startDate
        ? { startDate: form.startDate, startLabel: form.startDate, startSource: 'profil' as const }
        : { startSource: 'inconnue' as const }),
    ...(duration
      ? { duration: duration.months, durationSource: 'annonce' as const, durationRaw: duration.raw }
      : form.contractLength
        ? { duration: form.contractLength, durationSource: 'profil' as const }
        : fallbackDuration
          ? { duration: fallbackDuration, durationSource: 'défaut' as const }
          : { durationSource: 'inconnue' as const }),
  }
}

/** One readable line for the panel / the app. */
export function describeSchedule(schedule: Schedule) {
  const start =
    schedule.startSource === 'annonce'
      ? `Début : ${schedule.startLabel} (lu dans l'annonce)`
      : schedule.startSource === 'profil'
        ? `Début : ${schedule.startLabel} — non précisé dans l'annonce, ta valeur par défaut est utilisée`
        : "Début : non précisé dans l'annonce — à compléter"
  const duration =
    schedule.durationSource === 'annonce'
      ? `Durée : ${schedule.duration} mois (lu dans l'annonce)`
      : schedule.durationSource === 'profil'
        ? `Durée : ${schedule.duration} mois — non précisée dans l'annonce, ta valeur par défaut`
        : schedule.durationSource === 'défaut'
          ? `Durée : ${schedule.duration} mois — non précisée dans l'annonce, durée habituelle utilisée`
          : "Durée : non précisée dans l'annonce"
  return { start, duration }
}

// ---------------------------------------------------------------------------
// Compatibility with the dates a person is really available
// ---------------------------------------------------------------------------

/** What an offer says about its dates. Kept on the job so nobody has to read the description again. */
export type OfferTerms = {
  /** Window in which the contract may start (UTC days). */
  start?: { from: number; to: number; label: string; flexible: boolean }
  asap?: boolean
  /** In months. No `max` for "6 mois minimum". */
  duration?: { min: number; max?: number; label: string; flexible: boolean }
  /** The title announces a long internship: "fin d'études", "césure"… */
  long?: string
  /** Same thing, but said only in the text: a hint, not a refusal. */
  finalYear?: boolean
  /** Summer internship: short by nature. */
  summer?: boolean
}

/** One period the person is free for: fixed end, or a number of months. */
export type Availability = {
  contract: string
  /** YYYY-MM-DD */
  startDate: string
  endDate?: string
  months?: number
}

export type Fit = 'colle' | 'a_verifier' | 'ne_colle_pas'

const DAY_MS = 24 * 60 * 60 * 1000
const MONTH_DAYS = 30.4375
const NUMBER_WORDS: Record<string, number> = {
  un: 1, une: 1, one: 1, deux: 2, two: 2, trois: 3, three: 3, quatre: 4, four: 4, cinq: 5, five: 5, six: 6,
  sept: 7, seven: 7, huit: 8, eight: 8, neuf: 9, nine: 9, dix: 10, ten: 10, douze: 12, twelve: 12, dixhuit: 18,
}
const DURATION_UNIT = String.raw`(mois|months?|ans?|annees?|years?|semaines?|weeks?)`
const FLEXIBLE = /negociable|(?<!(?:horaires?|teletravail|working|hours|work) )(?:flexib\w*|modulable|adaptable|ajustable)|a definir|a convenir|discut|selon (?:vos|tes|le|les) (?:disponibilite|calendrier)|open to/

function cleanTerms(text: string) {
  // Scraped text glues lines together: "Durée : 6 moisContexte", "janvier 2027Vous".
  return clean(text.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 '))
    .replace(/[–—]/g, '-')
    .replace(new RegExp(String.raw`\b(${Object.keys(NUMBER_WORDS).join('|')})(?=[ -]?${DURATION_UNIT}\b)`, 'g'), (word) => String(NUMBER_WORDS[word]))
}

function around(value: string, index: number, length: number, before = 25, after = 30) {
  // Stay inside the sentence: the next one may talk about working hours.
  const left = value.slice(Math.max(0, index - before), index).split(/[.;!?]/).pop() ?? ''
  const right = value.slice(index + length, index + length + after).split(/[.;!?]/)[0] ?? ''
  return { left, right }
}

const formatMonths = (value: number) => String(Math.round(value * 10) / 10).replace('.', ',')

const DURATION = new RegExp(
  String.raw`(?<![\d,./])(\d{1,2})(?: ?${DURATION_UNIT})?(?: ?(?:a|-|/|to|ou|or|et|and) ?(\d{1,2}))?[ -]{0,2}${DURATION_UNIT}\b`,
  'g',
)
// Numbers that count something else: experience, seniority, the company's age, probation…
const NOT_A_DURATION_BEFORE =
  /(?:experience|\b(?:justifi\w*|anciennete|depuis|since|superieure?s? (?:ou egale? )?a|fort(?:e|s)? de|over|last|past|apres|after|d'essai|trial|probation|moins de|less than|more than|plus de|dernier\w*|tous les|every|within|il y a|sous|age|preavis|remuneration\w*|salaire\w*))[^.;:]{0,22}$/
const NOT_A_DURATION_AFTER = /^ ?'?(?:d'|of |de )?(?:[a-z]+ ){0,2}(?:experience|anciennete|expertise|d'expertise|existence|ago|presence)/

/** `atMost`: only durations that start at or below this many months. */
function readDuration(title: string, body: string, atMost = 36): OfferTerms['duration'] {
  let best: { score: number; terms: NonNullable<OfferTerms['duration']> } | undefined
  for (const [value, inTitle] of [[title, true], [body, false]] as const) {
    for (const match of value.matchAll(DURATION)) {
      const { left, right } = around(value, match.index, match[0].length, 60, 40)
      if (NOT_A_DURATION_BEFORE.test(left) || NOT_A_DURATION_AFTER.test(right)) continue
      const unit = match[4] ?? ''
      const factor = /^(?:an|year)/.test(unit) ? 12 : /^(?:sem|week)/.test(unit) ? 7 / MONTH_DAYS : 1
      const firstFactor = !match[2] ? factor : /^(?:an|year)/.test(match[2]) ? 12 : /^(?:sem|week)/.test(match[2]) ? 7 / MONTH_DAYS : 1
      const numbers = [Number(match[1]) * firstFactor, ...(match[3] ? [Number(match[3]) * factor] : [])]
      const [min, max] = [Math.min(...numbers), Math.max(...numbers)]
      if (min < 0.9 || max > 36 || min > atMost) continue
      let score = inTitle ? 100 : 0
      if (/(?:duree|duration|length|lasting|periode? of|periode de|pendant)[^.;]{0,30}$/.test(left)) score += 40
      if (/(?:stage|internship|alternance|apprentissage|apprenticeship|contrat|contract|cdd|placement|professionnalisation)\b[^.;:]{0,35}[:(]? ?[^.;:]{0,12}$/.test(left)) score += 40
      if (/(?:available|disponible)\b[^.;]{0,20}$/.test(left)) score += 40
      if (/^[ ,(-]*(?:internship|stage|d'alternance|d'apprentissage|placement|contract|apprenticeship|a (?:partir|compter|pourvoir)|starting|from|full[ -]time)/.test(right)) score += 30
      if (score < 30 || (best && best.score >= score)) continue
      const near = `${left.slice(-30)} | ${right}`
      const atLeast = numbers.length === 1 && /\bmin(?:imum|imal\w*|\.)?\b|au moins|at least/.test(`${left.slice(-22)} | ${right.slice(0, 14)}`)
      const weeks = factor < 1
      const shown = weeks ? numbers.map((number) => Math.round((number * MONTH_DAYS) / 7)) : [min, max]
      const text = numbers.length > 1 && min !== max ? `${formatMonths(Math.min(...shown))} à ${formatMonths(Math.max(...shown))}` : formatMonths(shown[0] ?? min)
      best = {
        score,
        terms: {
          min,
          ...(atLeast ? {} : { max }),
          label: `${text} ${weeks ? 'semaines' : 'mois'}${atLeast ? ' minimum' : ''}`,
          flexible: FLEXIBLE.test(near),
        },
      }
    }
  }
  return best?.terms
}

type Moment = { from: number; to: number; label: string; hasYear: boolean; month: number }

const SEASONS: Record<string, { from: number; to: number; label: string }> = {
  ete: { from: 6, to: 8, label: 'été' }, summer: { from: 6, to: 8, label: 'été' },
  printemps: { from: 3, to: 5, label: 'printemps' }, spring: { from: 3, to: 5, label: 'printemps' },
  automne: { from: 9, to: 11, label: 'automne' }, autumn: { from: 9, to: 11, label: 'automne' }, fall: { from: 9, to: 11, label: 'automne' },
}
const YEAR = String.raw`(20\d{2})`
const MOMENT = [
  String.raw`(?<iso>${YEAR}-(\d{2})-(\d{2}))`,
  String.raw`(?<full>(\d{1,2})[/.](\d{1,2})[/.](20\d{2}|\d{2})(?!\d))`,
  String.raw`(?<short>(0[1-9]|1[0-2])/(20\d{2}))`,
  String.raw`(?<named>(?:(\d{1,2})(?: ?er|st|nd|rd|th)? )?(?:(?:debut|mi|fin|early|mid|late|end of)[ -](?:de )?)?\b(${MONTH})\b\.?(?:,? (?:de )?${YEAR}(?!\d))?)`,
  String.raw`(?<season>\b(${Object.keys(SEASONS).join('|')}) (?:de |of )?${YEAR})`,
  String.raw`(?<quarter>\b[qt] ?([1-4])(?: (?:de |of )?${YEAR})?)`,
  String.raw`(?<half>\b(?:(1 ?er|premier|first|2 ?e(?:me)?|2 ?nd|second|deuxieme) (?:semestre|half)|s ?([12])) (?:de |of )?${YEAR})`,
  String.raw`(?<school>\brentree(?: scolaire| universitaire)?(?: (?:de )?septembre)?(?: (?:de )?${YEAR})?)`,
].join('|')

function monthSpan(year: number, from: number, to = from) {
  return { from: Date.UTC(year, from - 1, 1), to: Date.UTC(year, to, 0) }
}

/** Parses one date expression; without a year, the next occurrence after `ref`. */
function readMoment(text: string, ref: Date, borrowedYear?: number): Moment | null {
  const groups = text.match(new RegExp(`^(?:${MOMENT})`))?.groups
  if (!groups) return null
  const year = Number(text.match(/20\d{2}/)?.[0]) || undefined
  const next = (month: number) => borrowedYear ?? ref.getUTCFullYear() + (month < ref.getUTCMonth() + 1 ? 1 : 0)
  if (groups.iso || groups.full) {
    const parts = text.split(/[-/.]/).map(Number)
    const [y, m, d] = groups.iso ? parts : [(parts[2] ?? 0) < 100 ? (parts[2] ?? 0) + 2000 : parts[2], parts[1], parts[0]]
    if (!y || !m || !d || m > 12 || d > 31) return null
    const at = Date.UTC(y, m - 1, d)
    return { from: at, to: at, label: `${d === 1 ? '1er' : d} ${MONTH_NAMES[m - 1]} ${y}`, hasYear: true, month: m }
  }
  if (groups.short) {
    const month = Number(text.slice(0, 2))
    return { ...monthSpan(year ?? 0, month), label: `${MONTH_NAMES[month - 1]} ${year}`, hasYear: true, month }
  }
  if (groups.season) {
    const season = SEASONS[text.split(' ')[0] ?? '']
    if (!season || !year) return null
    return { ...monthSpan(year, season.from, season.to), label: `${season.label} ${year}`, hasYear: true, month: season.from }
  }
  if (groups.quarter) {
    const quarter = Number(text.match(/[1-4]/)?.[0])
    const y = year ?? next(quarter * 3)
    return { ...monthSpan(y, quarter * 3 - 2, quarter * 3), label: `T${quarter} ${y}`, hasYear: Boolean(year), month: quarter * 3 - 2 }
  }
  if (groups.half) {
    const second = /^(?:2|second|deuxieme|s ?2)/.test(text)
    return { ...monthSpan(year ?? 0, second ? 7 : 1, second ? 12 : 6), label: `${second ? '2e' : '1er'} semestre ${year}`, hasYear: true, month: second ? 7 : 1 }
  }
  if (groups.school) {
    const y = year ?? next(9)
    return { ...monthSpan(y, 9), label: `rentrée ${y}`, hasYear: Boolean(year), month: 9 }
  }
  const month = MONTHS[text.match(new RegExp(String.raw`\b(${MONTH})\b`))?.[1] ?? '']
  if (!month) return null
  const y = year ?? next(month)
  const day = Number(text.match(/^(\d{1,2}) ?/)?.[1]) || undefined
  if (day && day <= 31) {
    const at = Date.UTC(y, month - 1, day)
    return { from: at, to: at, label: `${day === 1 ? '1er' : day} ${MONTH_NAMES[month - 1]} ${y}`, hasYear: Boolean(year), month }
  }
  return { ...monthSpan(y, month), label: `${MONTH_NAMES[month - 1]} ${y}`, hasYear: Boolean(year), month }
}

const START_STRONG =
  /(?:\bdebut\w*|demarr\w*|\bstart\w*|commen\w*|begin\w*|a partir (?:de|du|d')|a compter (?:de|du|d')|prise de (?:poste|fonction)|a pourvoir|disponib\w*|available|\bperiode|date d'(?:entree|arrivee|embauche)|integration|availability|\bdes\b(?: le)?|as of)[^.;!?]{0,28}$/
const START_WEAK = /(?:\bpour|\ben|\bin|\bfrom|\bfor|\bdu|\bde|\bentre|between|stage|internship|alternance|:|-|\()\s?(?:le |the )?$/
// Dates of something else: publication, graduation, deadline, end of contract, company news.
const NOT_A_START =
  /\b(?:depuis|since|publi\w*|posted|cre{1,2}e\w*|created|founded|fonde\w*|transition|graduat\w*|diplom\w*|date de fin|end date|fin(?: du| de| le| :)|until|jusqu\w*|cloture|deadline|limite|entretiens?|mise a jour|updated|avant (?:le|fin)|before)[^.;]{0,26}$/
const AMBIGUOUS_WORDS = /^(?:may|mar|mars|march|mai|sept|dec|jan|jun|juin|avril|april|august|aug)\b/

function readStart(title: string, body: string, ref: Date): { start?: OfferTerms['start']; end?: number } {
  let best: { score: number; start: NonNullable<OfferTerms['start']>; end?: number } | undefined
  const joined = new RegExp(String.raw`(?:${MOMENT})(?<sep> ?(?:/|-|,| et | and | ou | or | a | au | to | jusqu'au | jusqu'a | until ) ?(?:le |the |debut |fin )?)?`, 'g')
  for (const [value, inTitle] of [[title, true], [body, false]] as const) {
    for (const match of value.matchAll(joined)) {
      const separator = match.groups?.sep ?? ''
      const text = match[0].slice(0, match[0].length - separator.length).trim()
      const { left, right } = around(value, match.index, match[0].length, 55, 35)
      if (NOT_A_START.test(left)) continue
      const follower = separator ? value.slice(match.index + match[0].length) : ''
      let second = follower ? readMoment(follower, ref) : null
      let first = readMoment(text, ref, second?.hasYear ? new Date(second.from).getUTCFullYear() : undefined)
      if (!first) continue
      // A law or a merger from years ago is not a start date.
      if (first.to < ref.getTime() - 365 * DAY_MS) continue
      // "décembre ou janvier 2027": the borrowed year belongs to the second month.
      if (second && !first.hasYear && first.from > second.to) first = readMoment(text, ref, new Date(second.from).getUTCFullYear() - 1) ?? first
      if (second && !second.hasYear && first.hasYear) {
        const year = new Date(first.from).getUTCFullYear()
        second = readMoment(follower, ref, year)
        if (second && second.to < first.from) second = readMoment(follower, ref, year + 1)
      }
      if (second && second.to < first.from) second = null
      const strong = START_STRONG.test(left)
      let score = strong ? 60 : START_WEAK.test(left) && (first.hasYear || second?.hasYear) ? 35 : 0
      if (/^rentree/.test(text)) score = Math.max(score, 50)
      if (inTitle && (first.hasYear || second?.hasYear || !AMBIGUOUS_WORDS.test(text))) score = Math.max(score, 80)
      // "May", "Mars", "Juin" may be a verb, a planet or a street: they need a year or a clear lead.
      if (!first.hasYear && !second?.hasYear && AMBIGUOUS_WORDS.test(text) && !/(?:partir (?:de|du|d')|compter (?:de|du|d')|debut\w*|start\w*|des|demarr\w*|date) ?:? ?(?:le |in |en |the )?(?:mi-|debut |fin )?$/.test(left)) continue
      if (first.hasYear || second?.hasYear) score += score ? 5 : 0
      if (!score || (best && best.score >= score)) continue
      const between = /(?:entre|between)[^.;]{0,10}$/.test(left)
      const spanMonths = second ? (second.from - first.from) / (MONTH_DAYS * DAY_MS) : 0
      const period = Boolean(second) && !between && /^ ?(?:-|a|au|to|jusqu|until)/.test(separator) && (/(?:\bdu|\bde|from)\s?(?:le )?$/.test(left) || spanMonths >= 2.5)
      const flexible = FLEXIBLE.test(`${left.slice(-30)} | ${right}`)
      best = {
        score,
        start: second && !period
          ? { from: first.from, to: second.to, label: `${first.label} à ${second.label}`, flexible }
          : { from: first.from, to: first.to, label: first.label, flexible },
        ...(second && period ? { end: second.to } : {}),
      }
    }
  }
  return best ? { start: best.start, end: best.end } : {}
}

// Six months in practice, even when the text does not say so.
const LONG_INTERNSHIP = /\b(?:(?:stage )?(?:de )?fin d'? ?etudes?|p\.?f\.?e\b\.?|pre[- ]?embauche|(?:annee de )?cesure|gap year|end[- ]of[- ]studies|final[- ]year)/
const LONG_LABELS: Array<[RegExp, string]> = [
  [/embauche/, 'pré-embauche'],
  [/cesure|gap/, 'césure'],
  [/./, 'fin d’études'],
]
const FINAL_YEAR = /\bstages? (?:de )?fin d'? ?etudes?|\bpfe\b|derniere annee (?:d'|de |en )(?:ecole|etudes|master|cycle|formation|cursus)|final[- ]year (?:student|internship|project)/
const SUMMER = /\bsummer\b|(?:\bstages?|\bjobs?|\bstagiaires?|\bcontrat) (?:d'|de l'|en )?ete\b|\bete 20\d{2}\b/
const SUMMER_RANGE = /\bjuin ?(?:20\d{2} )?(?:a|-|\/|au) ?(?:fin )?aout\b|\bjune (?:to|-) august\b/
/** "durée négociable", "durée : 3 à 6 mois selon ton école" */
const FLEXIBLE_DURATION = /\b(?:duree|duration)\b[^.;!?]{0,30}(?:negociable|flexible|modulable|adaptable|ajustable|a definir|a convenir|selon (?:vos|tes|votre|ton|le profil))/

/** Months. Someone free for no longer than this cannot take a six-month internship. */
const SHORT_STAY = 4

function nextSummer(ref: Date) {
  const year = ref.getUTCFullYear() + (ref.getUTCMonth() >= 7 ? 1 : 0)
  return { ...monthSpan(year, 6, 8), label: `été ${year}`, flexible: false }
}

const ASAP = /(?:des que possible|\basap\b|as soon as possible|au plus (?:tot|vite)|immediate(?:ly|ment)?\b)/
const ASAP_LEAD = /(?:debut|demarr\w*|start\w*|date|periode|a pourvoir|prise de poste|disponib\w*|available|commen\w*)[^.;!?]{0,40}(?:des que possible|\basap\b|as soon as possible|au plus (?:tot|vite)|immediate(?:ly|ment)?\b)/
const FLEXIBLE_START = /(?:date (?:de debut|de demarrage)|debut|start(?:ing)? date|demarrage)[^.;]{0,25}(?:flexible|negociable|a definir|a convenir|modulable)/

/** Reads start window and duration. `reference`: when the offer came out, to guess a missing year. */
export function readTerms(title: string, description: string, reference: number): OfferTerms {
  const ref = new Date(reference)
  const cleanTitle = cleanTerms(title)
  const body = cleanTerms(description)
  const summer = SUMMER.test(cleanTitle) || SUMMER_RANGE.test(cleanTitle)
  // "2027 Summer Analyst", "Summer Internship Program 2027"
  const wholeSummer = SUMMER_RANGE.test(cleanTitle)
  const summerYear = wholeSummer || /\b(?:summer|ete)\b/.test(cleanTitle) ? cleanTitle.match(/20\d{2}/)?.[0] : undefined
  const { start: found, end } = readStart(cleanTitle, body, ref)
  const start = summerYear ? { ...monthSpan(Number(summerYear), 6, 8), label: `été ${summerYear}`, flexible: false } : wholeSummer ? nextSummer(ref) : (found ?? (summer ? nextSummer(ref) : undefined))
  let duration = readDuration(cleanTitle, body)
  if (!duration && start && end && !summerYear) {
    const months = Math.round((end + DAY_MS - start.from) / (MONTH_DAYS * DAY_MS))
    if (months >= 1 && months <= 36) duration = { min: months, max: months, label: `${months} mois`, flexible: false }
  }
  const long = cleanTitle.match(LONG_INTERNSHIP)?.[0]
  // The title says six months or "fin d'études"; the text may still accept three, or be open to discussion.
  if (!/alternan|apprenti/.test(cleanTitle) && (long || (duration && duration.min > SHORT_STAY))) {
    const accepted = readDuration('', body, SHORT_STAY)
    if (accepted) duration = accepted
    else if (duration && FLEXIBLE_DURATION.test(body)) duration = { ...duration, flexible: true }
    else if (FLEXIBLE_DURATION.test(body)) duration = { min: 6, max: 6, label: 'durée', flexible: true }
  }
  const flexible = FLEXIBLE_START.test(body)
  const asap = !start && (ASAP_LEAD.test(body) || ASAP.test(cleanTitle))
  return {
    ...(start ? { start: { ...start, flexible: start.flexible || flexible } } : {}),
    ...(asap ? { asap } : {}),
    ...(duration ? { duration } : {}),
    ...(long ? { long: LONG_LABELS.find(([pattern]) => pattern.test(long))?.[1] } : {}),
    ...(!long && FINAL_YEAR.test(body) ? { finalYear: true } : {}),
    ...(summer ? { summer } : {}),
  }
}

export const parseDay = (value: string) => Date.parse(`${value}T00:00:00Z`)

/** Months the person is free for: 01/06 → 31/08 = 3. */
export function availabilityMonths(availability: Availability) {
  if (availability.months) return availability.months
  if (!availability.endDate) return undefined
  return Math.round((parseDay(availability.endDate) + DAY_MS - parseDay(availability.startDate)) / (MONTH_DAYS * DAY_MS))
}

type Verdict = { level: 0 | 1 | 2; reason: string }

function judgeStart(terms: OfferTerms, wanted: number): Verdict {
  if (!terms.start) return { level: 1, reason: terms.asap ? 'début dès que possible' : 'date de début non précisée' }
  const { from, to, label, flexible } = terms.start
  const exactDay = from === to
  const gap = from > wanted ? from - wanted : wanted > to ? wanted - to : 0
  if (gap <= (exactDay || from > wanted ? 14 : 0) * DAY_MS) return { level: 2, reason: `début ${label}` }
  // One month early or late can be discussed; more than that is another period.
  if (gap <= 31 * DAY_MS) return { level: 1, reason: `début ${label}, à un mois près` }
  return flexible ? { level: 1, reason: `début ${label}, annoncé flexible` } : { level: 0, reason: `début ${label}` }
}

/** No length given, but aimed at final-year students: probably six months. */
const seemsLong = (terms: OfferTerms) => !terms.duration && !terms.summer && Boolean(terms.long || terms.finalYear)

function judgeDuration(terms: OfferTerms, wanted: number | undefined): Verdict {
  if (!terms.duration) {
    if (wanted && wanted <= SHORT_STAY && terms.summer) return { level: 2, reason: 'stage d’été' }
    if (wanted && wanted <= SHORT_STAY && terms.long) return { level: 0, reason: `stage de ${terms.long}, durée non précisée` }
    return { level: 1, reason: seemsLong(terms) ? 'stage de fin d’études, durée non précisée' : 'durée non précisée' }
  }
  const { min, max, label, flexible } = terms.duration
  if (!wanted) return { level: 1, reason: label }
  const close = 0.35
  if (max !== undefined && Math.abs(min - wanted) <= close && Math.abs(max - wanted) <= close) return { level: 2, reason: label }
  // "3 à 6 mois": possible on paper, to be confirmed with the recruiter.
  if (min <= wanted + 1 && (max ?? Infinity) >= wanted - 1) return { level: 1, reason: `${label}, à négocier` }
  return flexible ? { level: 1, reason: `${label}, annoncé flexible` } : { level: 0, reason: label }
}

const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

/** Does the offer fit one of the periods? The best period wins. */
export function classifyFit(terms: OfferTerms, contracts: string[], availabilities: Availability[]): { fit: Fit; reason: string } {
  const candidates = availabilities.filter((availability) => contracts.includes(availability.contract))
  if (!candidates.length) return { fit: 'a_verifier', reason: 'Aucune disponibilité réglée pour ce contrat' }
  let best: { level: number; total: number; reason: string } | undefined
  for (const availability of candidates) {
    const start = judgeStart(terms, parseDay(availability.startDate))
    const duration = judgeDuration(terms, availabilityMonths(availability))
    const level = Math.min(start.level, duration.level)
    const total = start.level + duration.level
    if (best && (best.level > level || (best.level === level && best.total >= total))) continue
    // Name what blocks first; when everything fits, name both.
    const reasons = level === 2 ? [start, duration] : [start, duration].filter((verdict) => verdict.level === level)
    best = { level, total, reason: capital(reasons.map((verdict) => verdict.reason).join(', ')) }
  }
  const fit: Fit = best?.level === 2 ? 'colle' : best?.level === 1 ? 'a_verifier' : 'ne_colle_pas'
  return { fit, reason: best?.reason ?? '' }
}
