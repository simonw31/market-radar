import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { api, internal } from '../convex/_generated/api'
import { DEFAULT_ALERTS, deservesAlert } from '../convex/lib/alertSettings'
import { fingerprint } from '../convex/lib/phoneLinks'
import { REVIEWS_PER_DAY, textHash } from '../convex/lib/reviews'
import { compileProfile } from '../convex/lib/scoring'
import { availabilities, database, DAY, HOUR, MINUTE, MORNING, offer, profile, PROFILE, second, type Database } from './convex'

let db: Database

const START = MORNING + HOUR
const at = (time: number) => mock.timers.setTime(time)
const feed = (view: 'a_trier' | 'gardees' | 'ecartees' | 'hors_dates' = 'a_trier') => db.query(api.pipeline.feed, { profileId: PROFILE, view })
const find = async (title: string, view: 'a_trier' | 'hors_dates' = 'a_trier') => (await feed(view)).items.find((item) => item.title === title)
const alerts = (after = START - 1) => db.query(api.pipeline.alerts, { after })
const tick = () => db.mutation(api.alerts.tick, { phone: true })
const mac = () => db.mutation(api.pipeline.macSync, { profileId: PROFILE })
const queue = (limit = 10) => db.query(api.pipeline.reviewQueue, { profileId: PROFILE, limit })
const settings = (values: object) => db.mutation(api.pipeline.saveAlertSettings, { profileId: PROFILE, ...values })
const criteria = (values: object) => db.mutation(internal.settings.setCriteria, { profileId: PROFILE, ...values })

type Said = { score?: number; reason?: string; datesQuote?: string; datesFit?: 'colle' | 'ne_colle_pas'; hash?: string }
const save = async (title: string, said: Said = {}) => {
  const row = await db.run(async (ctx) => (await ctx.db.query('matches').collect()).find((item) => item.title === title))
  assert.ok(row, title)
  return await db.mutation(api.pipeline.saveReviews, {
    profileId: PROFILE,
    reviews: [{ jobId: row.jobId, hash: row.hash ?? '', score: 90, reason: 'Une grande banque, à Paris.', ...said }],
  })
}

async function collect(jobs: ReturnType<typeof offer>[]) {
  const runId = await db.mutation(api.jobs.startRun, { sourceKey: 'natixis' })
  await db.mutation(api.jobs.upsertBatch, { jobs, seenAt: Date.now() })
  await db.mutation(api.jobs.finishRun, { runId, sourceKey: 'natixis', discovered: jobs.length, relevant: jobs.length })
}

async function scheduled() {
  for (let waiting = true; waiting; ) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    await db.finishInProgressScheduledFunctions()
    waiting = await db.run(async (ctx) => {
      const jobs = await ctx.db.system.query('_scheduled_functions').collect()
      for (const job of jobs) if (job.state.kind === 'failed') throw new Error(job.state.error)
      return jobs.some((job) => job.state.kind === 'pending' || job.state.kind === 'inProgress')
    })
  }
}

const mail = (id: string, values = {}) =>
  offer(id, { sourceKey: 'linkedin', company: `Entreprise ${id}`, description: '', techScore: 2, marketScore: 2, fitScore: 1, ...values })
const far = { location: 'Cholet, France' }
const late = { description: 'Stage de 6 mois à partir de janvier 2027.' }
const good = 'Stage Data Analyst'

// One known offer, read already, and a source that has collected before.
beforeEach(async () => {
  mock.timers.enable({ apis: ['Date'], now: MORNING })
  db = database()
  await db.mutation(api.settings.saveProfiles, { profiles: [profile] })
  await collect([offer('connue')])
  await db.mutation(internal.settings.setAvailabilities, { profileId: PROFILE, availabilities, zones: ['Île-de-France'] })
  await scheduled()
  await db.mutation(api.offerMails.record, { jobs: [mail('vieille', { title: 'Stage Chef de projet' })] })
  at(MORNING + 6 * MINUTE)
  await tick()
  await save(`${good} connue`, { score: 80 })
  await save('Stage Chef de projet', { score: 60 })
  at(START)
  await mac()
})
afterEach(() => mock.timers.reset())

describe('file des offres à relire', () => {
  it('donne ce que Claude doit lire', async () => {
    await collect([offer('a')])
    const { offers, ...rest } = await queue()
    assert.deepEqual(rest, { waiting: 1, doneToday: 2, dailyMax: 120 })
    const [first] = offers
    assert.deepEqual(first, {
      jobId: (await find(`${good} a`))?.jobId,
      hash: textHash(`${good} a`, offer('a').description),
      company: 'Natixis', title: `${good} a`, location: 'Paris', contractKind: 'Stage',
      sector: 'Banque & Marchés', channel: 'site', description: offer('a').description,
      ruleScore: 100, fit: 'colle', fitReason: first?.fitReason,
    })
  })

  it('retient à partir de 55, ou de 30 pour un mail', async () => {
    // Scores of the rules: 56, then 54.
    const near = { techScore: 2, marketScore: 3, fitScore: 1, skills: [], categories: [], title: 'Stage Assistant' }
    await collect([
      offer('haut', { ...near, title: 'Stage Assistant IT' }),
      offer('bas', { ...near, techScore: 1, title: 'Stage Assistant bas' }),
    ])
    await db.mutation(api.offerMails.record, { jobs: [mail('m', { title: 'Stage Data' }), mail('n', { title: 'Stage Vente', techScore: 1, marketScore: 1, categories: [], skills: [] })] })
    const { offers, waiting } = await queue()
    assert.deepEqual(offers.map((item) => item.title).sort(), ['Stage Assistant IT', 'Stage Data'])
    assert.equal(waiting, 2)
    for (const item of offers) assert.ok(item.ruleScore >= (item.channel === 'site' ? 55 : 30) && item.ruleScore < 58, String(item.ruleScore))
    // Too low for the list until Claude says otherwise.
    assert.equal(await find('Stage Assistant IT'), undefined)
    await save('Stage Assistant IT', { score: 70 })
    assert.equal((await find('Stage Assistant IT'))?.priority, 'P2')
  })

  it('ne retient hors dates que les très bien notées, selon le réglage', async () => {
    await collect([offer('tard', late), second('moyen', late)])
    assert.deepEqual((await queue()).offers.map((item) => item.title), [`${good} tard`])
    await settings({ outOfDatesEnabled: false })
    await scheduled()
    assert.deepEqual([(await queue()).offers.length, (await queue()).waiting], [0, 0])
    await settings({ outOfDatesEnabled: true, outOfDatesMinScore: 60 })
    await scheduled()
    assert.deepEqual([(await queue()).offers.length, (await queue()).waiting], [2, 2])
  })

  it('passe d’abord ce qui attend une alerte, puis le plus récent, puis le mieux noté', async () => {
    await collect([offer('alerte')])
    at(START + 10 * MINUTE)
    await collect([second('mieux', { techScore: 4 }), second('moins')])
    at(START + 20 * MINUTE)
    await collect([second('recente')])
    const titles = async (limit?: number) => (await queue(limit)).offers.map((item) => item.title.replace(`${good} `, ''))
    assert.deepEqual(await titles(), ['alerte', 'recente', 'mieux', 'moins'])
    assert.equal((await titles(2)).length, 2)
    // Announced meanwhile: it is only an old offer now.
    await tick()
    assert.deepEqual(await titles(), ['recente', 'mieux', 'moins', 'alerte'])
  })

  it('oublie une offre triée, partie ou déjà lue, et la reprend si son texte change', async () => {
    await collect([second('a'), second('b'), second('c')])
    await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId: (await find(`${good} a`))?.jobId ?? '', decision: 'ecarte' })
    await db.mutation(api.jobs.closeOffers, { sourceKey: 'natixis', externalIds: ['b'] })
    await save(`${good} c`, { score: 65 })
    assert.deepEqual([(await queue()).offers.length, (await queue()).waiting], [0, 0])
    await collect([second('c', { description: 'Stage de 3 mois\n à partir du 1er juin 2027. ' })])
    assert.equal((await queue()).waiting, 0, 'seuls les espaces ont changé')
    await collect([second('c', { description: 'Stage de 3 mois à partir du 1er juin 2027, à Paris.' })])
    assert.equal((await queue()).waiting, 1)
    assert.equal((await find(`${good} c`))?.score, 65, 'l’ancien avis reste en attendant')
  })

  it('s’arrête à 120 par jour, heure de Paris, et quand la relecture est coupée', async () => {
    await collect([second('a'), second('b')])
    await db.run(async (ctx) => {
      const today = await ctx.db.query('reviewDays').first()
      if (today) await ctx.db.patch(today._id, { done: REVIEWS_PER_DAY - 1 })
    })
    assert.equal((await queue()).offers.length, 1)
    assert.deepEqual([await save(`${good} a`), await save(`${good} b`)], [{ saved: 1 }, { saved: 0 }])
    assert.deepEqual([(await queue()).offers.length, (await queue()).doneToday], [0, 120])
    // 23:30 then 00:30 in Paris.
    at(MORNING + 13.5 * HOUR)
    assert.equal((await queue()).doneToday, 120)
    at(MORNING + 14.5 * HOUR)
    assert.deepEqual([(await queue()).offers.length, (await queue()).doneToday], [1, 0])
    await settings({ reviewEnabled: false })
    assert.equal((await queue()).offers.length, 0)
  })
})

describe('avis de Claude', () => {
  it('devient la note finale : liste, priorité, comptes et rang', async () => {
    await collect([second('a'), second('b')])
    assert.equal((await feed()).counts.a_trier, 4)
    await save(`${good} a`, { score: 88, reason: `  Très   bien. ${'x'.repeat(200)}` })
    const raised = await find(`${good} a`)
    assert.deepEqual([raised?.score, raised?.priority, raised?.ruleScore, raised?.review?.score], [88, 'P1', (await find(`${good} b`))?.score, 88])
    assert.ok(Math.abs((raised?.review?.at ?? 0) - START) < MINUTE)
    assert.equal(raised?.review?.reason.length, 160)
    assert.match(raised?.review?.reason ?? '', /^Très bien\. x/)
    assert.equal((await feed()).items[0]?.title, `${good} a`)
    await save(`${good} b`, { score: 20 })
    // Lowered, it stays in the list, at the end.
    const items = (await feed()).items
    assert.deepEqual([items.at(-1)?.title, items.at(-1)?.score, items.at(-1)?.priority], [`${good} b`, 20, 'P3'])
    assert.equal((await feed()).counts.a_trier, 4)
    assert.equal((await find(`${good} connue`))?.ruleScore, 100)
  })

  it('refuse un avis périmé, répété, mal noté, ou sur une offre déjà triée', async () => {
    await collect([second('a'), second('b')])
    for (const said of [{ hash: 'autre' }, { score: 101 }, { score: 70.5 }]) assert.deepEqual(await save(`${good} a`, said), { saved: 0 })
    assert.deepEqual(await save(`${good} a`), { saved: 1 })
    assert.deepEqual(await save(`${good} a`, { score: 10 }), { saved: 0 })
    assert.equal((await find(`${good} a`))?.score, 90)
    await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId: (await find(`${good} b`))?.jobId ?? '', decision: 'garde' })
    assert.deepEqual(await save(`${good} b`), { saved: 0 })
    assert.equal((await queue()).doneToday, 3)
  })

  it('ne croit les dates que si la citation est dans l’annonce', async () => {
    await collect([second('a'), second('b'), second('c')])
    await save(`${good} a`, { datesFit: 'ne_colle_pas', datesQuote: 'six mois minimum' })
    assert.equal((await find(`${good} a`))?.fit, 'colle')
    await save(`${good} b`, { datesFit: 'ne_colle_pas' })
    assert.equal((await find(`${good} b`))?.fit, 'colle')
    await save(`${good} c`, { datesFit: 'ne_colle_pas', datesQuote: 'À PARTIR  du 1er\njuin' })
    const moved = await find(`${good} c`, 'hors_dates')
    assert.deepEqual([moved?.fit, moved?.fitReason], ['ne_colle_pas', 'À PARTIR du 1er juin'])
    // Other availabilities: what was said of the old ones is void.
    await db.mutation(internal.settings.setAvailabilities, { profileId: PROFILE, availabilities: availabilities.slice(0, 1) })
    await scheduled()
    assert.equal((await find(`${good} c`))?.fit, 'colle')
  })

  it('dit ce qui a corrigé les dates, et le verdict d’avant', async () => {
    await collect([second('a'), second('b', { description: 'Une belle équipe. Durée : idéalement l’été.' })])
    await save(`${good} a`, { datesFit: 'ne_colle_pas', datesQuote: 'absent du texte' })
    const plain = (await find(`${good} a`))?.review
    assert.deepEqual([plain?.datesQuote, plain?.fitBefore], [null, null])
    await save(`${good} b`, { datesFit: 'colle', datesQuote: 'idéalement l’été' })
    const fixed = await find(`${good} b`)
    assert.deepEqual([fixed?.fit, fixed?.review?.datesQuote, fixed?.review?.fitBefore], ['colle', 'idéalement l’été', 'a_verifier'])
    // The text changed: the correction no longer holds, the opinion stays.
    await collect([second('b', { description: 'Une belle équipe. Durée à définir.' })])
    const changed = await find(`${good} b`)
    assert.deepEqual([changed?.fit, changed?.score, changed?.review?.datesQuote, changed?.review?.fitBefore], ['a_verifier', 90, null, null])
  })

  it('classe par note, puis par dates, puis par fraîcheur', async () => {
    const vague = { description: 'Une belle équipe.' }
    await collect([second('vague', vague), second('sure'), second('haute', vague)])
    at(START + HOUR)
    await collect([second('fraiche', vague)])
    await save(`${good} haute`, { score: 96 })
    for (const name of ['vague', 'sure', 'fraiche']) await save(`${good} ${name}`, { score: 95 })
    assert.deepEqual((await feed()).items.slice(0, 4).map((item) => item.title.replace(`${good} `, '')), ['haute', 'sure', 'fraiche', 'vague'])
  })

  it('survit à un nouveau tri complet', async () => {
    await collect([second('a')])
    await save(`${good} a`, { score: 88, datesFit: 'colle', datesQuote: 'Stage de 3 mois' })
    const before = await find(`${good} a`)
    await criteria({ weights: { tech: 20, market: 60, fit: 20 } })
    await scheduled()
    const after = await find(`${good} a`)
    assert.deepEqual({ ...after, ruleScore: 0 }, { ...before, ruleScore: 0 })
    assert.notEqual(after?.ruleScore, before?.ruleScore)
    assert.equal((await queue()).waiting, 0)
  })

  it('arrive jusqu’à la fiche du téléphone, jamais dans la notification', async () => {
    await collect([second('a')])
    await save(`${good} a`, { reason: 'Phrase de Claude' })
    const push = (await tick()).find((item) => item.kind === 'offre')
    assert.ok(push)
    assert.doesNotMatch(JSON.stringify([push, await alerts()]), /Phrase de Claude/)
    const token = 't'.repeat(32)
    await db.mutation(api.alerts.openPage, { id: push.id, hash: await fingerprint(token) })
    const page = await db.query(api.pipeline.phoneOffer, { token })
    assert.deepEqual([page?.offer.review?.reason, page?.offer.score, page?.offer.ruleScore], ['Phrase de Claude', 90, 70])
  })
})

describe('alertes et relecture', () => {
  const titles = async () => (await alerts()).map((alert) => alert.kind)

  it('attend l’avis, puis sonne dès qu’il arrive', async () => {
    await collect([offer('a')])
    await tick()
    assert.deepEqual(await titles(), [])
    at(START + MINUTE)
    await save(`${good} a`)
    assert.deepEqual(await titles(), ['offre'])
    at(START + 2 * HOUR)
    await tick()
    assert.equal((await alerts()).length, 1)
  })

  it('n’attend plus un avis rendu pendant la collecte', async () => {
    const runId = await db.mutation(api.jobs.startRun, { sourceKey: 'natixis' })
    await db.mutation(api.jobs.upsertBatch, { jobs: [offer('a')], seenAt: Date.now() })
    await save(`${good} a`)
    assert.deepEqual(await titles(), [])
    await db.mutation(api.jobs.finishRun, { runId, sourceKey: 'natixis', discovered: 1, relevant: 1 })
    assert.deepEqual(await titles(), ['offre'])
  })

  it('n’attend jamais plus de 3 minutes, et ne sonne pas deux fois', async () => {
    await collect([offer('a')])
    at(START + MINUTE)
    await tick()
    assert.deepEqual(await titles(), [])
    // The tick after this one would come at 3 minutes or later.
    at(START + 2 * MINUTE)
    await tick()
    assert.deepEqual(await titles(), ['offre'])
    at(START + 5 * MINUTE)
    await save(`${good} a`, { score: 95 })
    await tick()
    assert.equal((await alerts()).length, 1)
  })

  it('n’attend pas si le Mac est fermé, la relecture coupée ou la limite atteinte', async () => {
    at(START + 2 * MINUTE)
    await collect([offer('ferme')])
    assert.equal((await alerts()).length, 1)
    at(START + 3 * MINUTE)
    await mac()
    await settings({ reviewEnabled: false })
    await collect([offer('coupee')])
    assert.equal((await alerts()).length, 2)
    at(START + 4 * MINUTE)
    await settings({ reviewEnabled: true })
    await db.run(async (ctx) => {
      const today = await ctx.db.query('reviewDays').first()
      if (today) await ctx.db.patch(today._id, { done: REVIEWS_PER_DAY })
    })
    await collect([offer('limite')])
    assert.equal((await alerts()).length, 3)
  })

  it('alerte pour une offre remontée, se tait pour une offre descendue', async () => {
    await collect([second('monte'), offer('descend')])
    await save(`${good} descend`, { score: 74 })
    await save(`${good} monte`, { score: 75 })
    at(START + 2 * HOUR)
    await tick()
    const [alert, ...rest] = await alerts()
    assert.deepEqual([alert?.jobIds, rest.length], [[(await find(`${good} monte`))?.jobId], 0])
  })

  it('garde la zone, les heures calmes et le seuil hors dates', async () => {
    await collect([second('loin', far), offer('tard', late), offer('tard2', late)])
    await save(`${good} loin`)
    await save(`${good} tard`, { score: 84 })
    await save(`${good} tard2`, { score: 85 })
    const [only, ...none] = await alerts()
    assert.deepEqual([only?.outOfDates, none.length], [true, 0])
    at(START + MINUTE)
    await tick()
    assert.equal((await alerts()).length, 2)
    // 23:00 in Paris: nothing before 7:00.
    at(MORNING + 13 * HOUR)
    await collect([second('nuit')])
    await save(`${good} nuit`)
    await tick()
    assert.equal((await alerts()).length, 2)
    at(MORNING + 21 * HOUR + MINUTE)
    await tick()
    assert.equal((await alerts()).length, 3)
  })

  it('compare un mail relu au seuil général, toujours dans le groupe horaire', async () => {
    await db.mutation(api.offerMails.record, { jobs: [mail('bas', { title: 'Stage Data bas' }), mail('haut', { title: 'Stage Data haut' }), mail('tard', { title: 'Stage Data 6 mois tard' })] })
    await save('Stage Data bas', { score: 74 })
    await save('Stage Data haut', { score: 75 })
    assert.equal((await alerts()).length, 0)
    await tick()
    const found = await alerts()
    assert.deepEqual(found.map((alert) => alert.jobIds), [[(await find('Stage Data haut'))?.jobId]])
  })

  it('ne sonne pas pour une offre déjà dans la liste au déploiement', async () => {
    await collect([second('ancienne')])
    // As written by the version before reviews.
    await db.run(async (ctx) => {
      for (const row of await ctx.db.query('matches').collect()) {
        await ctx.db.patch(row._id, { ruleScore: undefined, review: undefined, hash: undefined, reviewRank: undefined, known: undefined })
      }
      for (const job of await ctx.db.query('jobs').collect()) await ctx.db.patch(job._id, { contentHash: undefined })
      const state = await ctx.db.query('pipelineStates').first()
      if (state) await ctx.db.patch(state._id, { criteria: 'avant', toReview: undefined })
    })
    assert.equal((await feed()).items.length, 3)
    // The update sorts everything again by itself.
    await tick()
    await scheduled()
    assert.deepEqual([(await queue()).offers.length, (await queue()).waiting], [3, 3])
    for (const title of [`${good} ancienne`, 'Stage Chef de projet']) assert.deepEqual(await save(title, { score: 95 }), { saved: 1 })
    at(START + 2 * HOUR)
    await tick()
    assert.deepEqual(await alerts(), [])
  })

  it('ne sonne pas quand un texte coupé est enfin lu en entier', async () => {
    const start = 'Présentation du groupe. '.repeat(150).slice(0, 3500)
    const whole = `${start}${'Avantages. '.repeat(200)}Stage de 3 mois à partir du 1er juin 2027.`
    const cut = (id: string) => offer(id, { description: `${start} … 6 mois à partir de mars 2027` })
    await settings({ outOfDatesEnabled: false })
    await collect([cut('longue')])
    await db.run(async (ctx) => {
      for (const job of await ctx.db.query('jobs').collect()) await ctx.db.patch(job._id, { contentHash: undefined })
      const state = await ctx.db.query('pipelineStates').first()
      if (state) await ctx.db.patch(state._id, { criteria: 'avant' })
    })
    await tick()
    await scheduled()
    // Without a fingerprint, an offer waits for its full text before it can be reviewed.
    assert.equal((await find(`${good} longue`, 'hors_dates'))?.jobId, (await db.run(async (ctx) => (await ctx.db.query('jobs').collect()).filter((job) => !job.contentHash)))[0]?._id)
    assert.equal((await find(`${good} longue`, 'hors_dates'))?.score, 100)
    await collect([offer('longue', { description: whole })])
    assert.equal((await find(`${good} longue`))?.fit, 'colle')
    const [read] = (await queue()).offers
    assert.equal(read?.description, whole)
    await save(`${good} longue`, { score: 99 })
    at(START + 2 * HOUR)
    await tick()
    assert.deepEqual(await alerts(), [])
  })

  it('ne sonne pas quand un texte déjà suivi s’allonge', async () => {
    const start = 'Présentation du groupe. '.repeat(150).slice(0, 3500)
    await settings({ outOfDatesEnabled: false, reviewEnabled: false })
    await collect([offer('longue', { description: `${start} … 6 mois à partir de mars 2027` })])
    await collect([offer('longue', { description: `${start}${'Avantages. '.repeat(200)}Stage de 3 mois à partir du 1er juin 2027.` })])
    assert.equal((await find(`${good} longue`))?.fit, 'colle')
    at(START + 2 * HOUR)
    await tick()
    assert.deepEqual(await alerts(), [])
  })

  it('ne sonne pas quand les critères changent, même après relecture', async () => {
    await collect([second('a'), offer('faible', { techScore: 1, marketScore: 1, fitScore: 1, skills: [], categories: [], title: 'Stage Assistant middle office' })])
    assert.equal(await find('Stage Assistant middle office'), undefined)
    await criteria({ weights: { tech: 0, market: 0, fit: 100 }, targetKeywords: ['data', 'middle office', 'global markets', ' '], excludedKeywords: ['vente'] })
    // Changed on the site while the sort is still running.
    await collect([offer('faible', { techScore: 1, marketScore: 1, fitScore: 1, skills: [], categories: [], title: 'Stage Assistant middle office', description: 'Stage de 3 mois à partir du 2 juin 2027.' })])
    await scheduled()
    const found = await find('Stage Assistant middle office')
    assert.equal(found?.ruleScore, 100)
    await save('Stage Assistant middle office', { score: 99 })
    at(START + 2 * HOUR)
    await tick()
    assert.deepEqual(await alerts(), [])
    const saved = await db.query(api.settings.get, {})
    assert.deepEqual([saved.profiles[0]?.targetKeywords, saved.profiles[0]?.email], [['data', 'middle office', 'global markets'], profile.email])
    await assert.rejects(criteria({ weights: { tech: 0, market: 0, fit: 0 } }), /Pondérations/)
  })
})

describe('seuil des offres pas relues', () => {
  const count = async () => (await alerts()).length
  /** Later, once every hourly group has gone. */
  const later = async (time: number) => {
    at(time)
    await tick()
    return await count()
  }
  // 70 for the rules.
  const waits = second('a')

  it('compare chaque note à son seuil', () => {
    const values = { ...DEFAULT_ALERTS, minScore: 60, unreviewedMinScore: 75, outOfDatesMinScore: 65 }
    const rings = (score: number, review: boolean, fit = 'colle', channel = 'site') => deservesAlert({ score, fit, channel, review: review || undefined }, values)
    assert.deepEqual([rings(59, true), rings(60, true), rings(74, false), rings(75, false)], [false, true, false, true])
    assert.deepEqual([rings(44, false, 'a_verifier', 'linkedin'), rings(45, false, 'a_verifier', 'linkedin')], [false, true])
    assert.deepEqual([rings(59, true, 'a_verifier', 'linkedin'), rings(60, true, 'a_verifier', 'linkedin')], [false, true])
    // Outside the dates: the higher of the two thresholds.
    assert.deepEqual([rings(64, true, 'ne_colle_pas'), rings(65, true, 'ne_colle_pas')], [false, true])
    assert.deepEqual([rings(74, false, 'ne_colle_pas'), rings(75, false, 'ne_colle_pas')], [false, true])
  })

  it('applique 75 aux réglages enregistrés avant ce seuil', async () => {
    await settings({ minScore: 60 })
    await db.run(async (ctx) => {
      const stored = await ctx.db.query('alertSettings').first()
      if (stored) await ctx.db.patch(stored._id, { unreviewedMinScore: undefined })
    })
    const { unreviewedMinScore, minScore } = await db.query(api.pipeline.alertSettings, { profileId: PROFILE })
    assert.deepEqual([minScore, unreviewedMinScore], [60, 75])
    at(START + 5 * MINUTE)
    await collect([waits])
    assert.equal(await later(START + 2 * HOUR), 0)
    await collect([waits, second('b', { techScore: 4, marketScore: 3 })])
    assert.equal(await later(START + 4 * HOUR), 1)
  })

  it('se tait Mac éteint, puis sonne une fois quand Claude la lit', async () => {
    await settings({ minScore: 60 })
    at(START + 5 * MINUTE)
    await collect([waits])
    assert.equal((await find(`${good} a`))?.score, 70)
    assert.equal(await later(START + 2 * HOUR), 0)
    await mac()
    await save(`${good} a`, { score: 65 })
    assert.equal(await count(), 1)
    await collect([second('a', { description: 'Stage de 3 mois à partir du 1er juin 2027, à Paris.' })])
    await save(`${good} a`, { score: 95 })
    assert.equal(await later(START + 5 * HOUR), 1)
  })

  it('sonne le lendemain quand la limite du jour était atteinte', async () => {
    await settings({ minScore: 60 })
    await db.run(async (ctx) => {
      const today = await ctx.db.query('reviewDays').first()
      if (today) await ctx.db.patch(today._id, { done: REVIEWS_PER_DAY })
    })
    at(START + MINUTE)
    await collect([waits])
    assert.deepEqual(await save(`${good} a`, { score: 70 }), { saved: 0 })
    assert.equal(await later(START + 2 * HOUR), 0)
    at(START + DAY)
    await collect([waits])
    assert.deepEqual((await queue()).offers.map((item) => item.title), [`${good} a`])
    await save(`${good} a`, { score: 70 })
    assert.equal(await count(), 1)
    assert.equal(await later(START + DAY + 2 * HOUR), 1)
  })

  it('décide seul après 3 minutes sans avis', async () => {
    await settings({ minScore: 60 })
    at(START + MINUTE)
    await mac()
    await collect([waits, offer('haute')])
    assert.equal(await count(), 0)
    assert.equal(await later(START + 4 * MINUTE), 1)
    assert.deepEqual((await alerts())[0]?.jobIds, [(await find(`${good} haute`))?.jobId])
    assert.equal(await later(START + 3 * HOUR), 1)
  })

  it('se tait pour une offre triée puis remise dans la liste', async () => {
    await settings({ minScore: 60 })
    at(START + MINUTE)
    await collect([waits])
    const jobId = (await find(`${good} a`))?.jobId ?? ''
    for (const decision of ['ecarte', 'nouveau'] as const) await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId, decision })
    assert.deepEqual(await save(`${good} a`, { score: 95 }), { saved: 1 })
    assert.equal(await later(START + 2 * HOUR), 0)
  })

  it('ne fait sonner aucune offre connue quand un seuil baisse, même si l’annonce change', async () => {
    await settings({ minScore: 90, unreviewedMinScore: 90 })
    at(START + MINUTE)
    await collect([waits, second('lue'), second('tard', late)])
    await db.mutation(api.offerMails.record, { jobs: [mail('m', { title: 'Stage Data mail' })] })
    await save(`${good} lue`, { score: 70 })
    at(START + 2 * MINUTE)
    await settings({ minScore: 60, unreviewedMinScore: 60, outOfDatesMinScore: 60 })
    await scheduled()
    const changed = { description: 'Stage de 3 mois à partir du 1er juin 2027, à Paris.' }
    at(START + 3 * MINUTE)
    await collect([second('a', changed), second('lue', changed), second('tard', { description: 'Stage de 6 mois à partir de février 2027.' })])
    await db.mutation(api.offerMails.record, { jobs: [mail('m', { title: 'Stage Data mail', location: 'Lyon' })] })
    assert.equal(await later(START + 2 * HOUR), 0)
    // Read again after the change: still known.
    await save(`${good} lue`, { score: 95 })
    // Outside the dates, Claude only reads it because the threshold went down.
    assert.deepEqual(await save(`${good} tard`, { score: 95 }), { saved: 1 })
    assert.equal(await later(START + 4 * HOUR), 0)
    // Never read before: the opinion of Claude is news. A new offer rings as usual.
    await save(`${good} a`, { score: 65 })
    assert.equal(await count(), 1)
    await collect([second('a', changed), second('lue', changed), second('neuve')])
    assert.equal(await later(START + 6 * HOUR), 2)
  })

  it('ne rend muette aucune offre quand un seuil monte ou qu’un autre réglage change', async () => {
    await collect([second('a', { techScore: 1, marketScore: 1, title: 'Stage Data évolue' })])
    at(START + MINUTE)
    await settings({ minScore: 80, quietStart: '23:00', reviewEnabled: false })
    await collect([offer('a', { title: 'Stage Data évolue' })])
    assert.equal(await later(START + 2 * HOUR), 1)
  })
})

describe('employeurs de banque et d’assurance', () => {
  const compiled = compileProfile({ ...profile, targetKeywords: [], weights: { tech: 0, market: 100, fit: 0 } })
  const market = (sourceKey: string, company: string, marketScore: number) =>
    compiled.score({ ...offer('a'), sourceKey, company, marketScore, categories: [] }).score / 20

  it('ont au moins 3 sur 5 pour les marchés', () => {
    assert.deepEqual([market('natixis', 'Natixis', 1), market('axa', 'AXA', 2), market('natixis', 'Natixis', 5)], [3, 3, 5])
    assert.deepEqual([market('linkedin', 'La Banque Postale', 1), market('linkedin', 'Crédit Mutuel Alliance Fédérale', 1), market('linkedin', 'JPMorganChase', 1)], [3, 3, 3])
    assert.deepEqual([market('thales', 'Thales', 1), market('linkedin', 'Taxa Conseil', 1), market('linkedin', 'Embankment', 1)], [1, 1, 1])
  })
})
