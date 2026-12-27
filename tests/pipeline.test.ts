import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { api, internal } from '../convex/_generated/api'
import { availabilities, database, DAY, HOUR, MINUTE, MORNING, offer, profile, PROFILE, second, type Database } from './convex'

let db: Database

const at = (time: number) => mock.timers.setTime(time)
const feed = (view: 'a_trier' | 'gardees' | 'ecartees' | 'hors_dates' = 'a_trier') => db.query(api.pipeline.feed, { profileId: PROFILE, view })
const alerts = (after = 0) => db.query(api.pipeline.alerts, { after })
const tick = (phone = true) => db.mutation(api.alerts.tick, { phone })

async function collect(jobs: ReturnType<typeof offer>[], sourceKey = 'natixis', gone?: string[]) {
  const runId = await db.mutation(api.jobs.startRun, { sourceKey })
  const seenAt = Date.now()
  await db.mutation(api.jobs.upsertBatch, { jobs, seenAt })
  if (gone) await db.mutation(api.jobs.closeOffers, { sourceKey, externalIds: gone })
  else for (let cursor: string | null = null; ; ) {
    cursor = await db.mutation(api.jobs.closeMissing, { sourceKey, seenAt, cursor })
    if (!cursor) break
  }
  await db.mutation(api.jobs.finishRun, { runId, sourceKey, discovered: jobs.length, relevant: jobs.length })
}

async function scheduled() {
  // The rebuild goes page by page through the scheduler.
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

const far = (externalId: string, values = {}) => offer(externalId, { location: 'Cholet, France', ...values })

async function activate(jobs = [offer('connue')]) {
  await db.mutation(api.settings.saveProfiles, { profiles: [profile] })
  await collect(jobs)
  await db.mutation(internal.settings.setAvailabilities, { profileId: PROFILE, availabilities, zones: ['Île-de-France'] })
  await scheduled()
  // The first collection of a source waits for its own summary: it has nothing new to say.
  at(MORNING + 6 * MINUTE)
  await tick(false)
  at(MORNING + 7 * MINUTE)
}

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: MORNING })
  db = database()
})
afterEach(() => mock.timers.reset())

describe('alertes', () => {
  it('résume une seule fois à l’activation, puis se tait', async () => {
    await activate([offer('a'), offer('b'), second('c'), offer('tard', { description: 'Stage de 6 mois à partir de janvier 2027.' })])
    const first = await alerts()
    assert.equal(first.length, 1)
    assert.equal(first[0]?.kind, 'resume')
    assert.match(first[0]?.title ?? '', /3 offres à trier, dont 2 au-dessus de ton seuil/)
    assert.equal(first[0]?.jobIds.length, 2)
    at(MORNING + 2 * HOUR)
    await collect([offer('a'), offer('b'), second('c')])
    await tick()
    assert.equal((await alerts()).length, 1)
  })

  it('reste muet tant que les disponibilités ne sont pas réglées', async () => {
    await db.mutation(api.settings.saveProfiles, { profiles: [profile] })
    await collect([offer('a')])
    await tick()
    assert.deepEqual(await alerts(), [])
    assert.equal((await feed()).items.length, 0)
  })

  it('sonne tout de suite dans la zone, groupe le reste une fois par heure, se tait sous le seuil', async () => {
    await activate()
    const start = MORNING + HOUR
    at(start)
    await collect([offer('connue'), offer('urgent'), far('x'), far('y'), second('faible')])
    const [, instant, ...others] = await alerts()
    assert.equal(instant?.kind, 'offre')
    assert.equal(instant?.url, 'https://example.com/offres/urgent')
    assert.match(instant?.title ?? '', /^Natixis · Stage Data Analyst urgent/)
    assert.match(instant?.body ?? '', /Stage · Paris\nColle à tes dates : début 1er juin 2027, 3 mois\nRepérée aujourd’hui, score 100$/)
    assert.equal(others.length, 0)

    at(start + MINUTE)
    await tick()
    const group = (await alerts(instant?.at)).at(-1)
    assert.equal(group?.kind, 'groupe')
    assert.equal(group?.jobIds.length, 2)

    // Next hour not reached yet.
    at(start + 30 * MINUTE)
    await collect([offer('connue'), offer('urgent'), far('x'), far('y'), far('z'), second('faible')])
    await tick()
    assert.equal((await alerts(group?.at)).length, 0)
    at(start + 62 * MINUTE)
    await tick()
    const last = await alerts(group?.at)
    assert.equal(last.length, 1)
    assert.equal(last[0]?.kind, 'offre')
  })

  it('n’alerte jamais deux fois, même si l’offre disparaît puis revient', async () => {
    await activate()
    at(MORNING + HOUR)
    await collect([offer('connue'), offer('n')])
    const count = (await alerts()).length
    at(MORNING + 2 * HOUR)
    await collect([offer('connue')])
    assert.ok(!(await feed()).items.some((item) => item.title.endsWith(' n')))
    at(MORNING + 3 * HOUR)
    await collect([offer('connue'), offer('n')])
    await tick()
    assert.equal((await alerts()).length, count)
    assert.equal((await feed()).counts.a_trier, 2)
  })

  it('garde la nuit pour 7 h, en un seul groupe', async () => {
    await activate()
    const night = Date.parse('2027-03-07T22:30:00Z') // 23:30 in Paris
    at(night - 30 * HOUR)
    await collect([offer('connue')])
    at(night)
    await collect([offer('connue'), offer('nuit1'), far('nuit2')])
    await tick()
    const before = await alerts()
    assert.equal(before.length, 1)
    at(Date.parse('2027-03-08T05:59:00Z'))
    await tick()
    assert.equal((await alerts()).length, 1)
    at(Date.parse('2027-03-08T06:00:30Z'))
    const pushes = await tick()
    const [group] = await alerts(before[0]?.at)
    assert.equal(group?.kind, 'groupe')
    assert.equal(group?.jobIds.length, 2)
    assert.equal(pushes.filter((push) => push.kind === 'groupe').length, 1)
  })

  it('écarte les offres hors dates sans alerter quand leur alerte est coupée', async () => {
    await activate()
    await db.mutation(api.pipeline.saveAlertSettings, { profileId: PROFILE, outOfDatesEnabled: false })
    at(MORNING + HOUR)
    await collect([offer('connue'), offer('long', { description: 'Stage de 6 mois à partir de janvier 2028.' })])
    await tick()
    assert.equal((await alerts()).length, 1)
    const outside = await feed('hors_dates')
    assert.equal(outside.counts.hors_dates, 1)
    assert.equal(outside.items[0]?.fit, 'ne_colle_pas')
  })

  it('alerte pour une offre hors dates très bien notée, en le disant', async () => {
    await activate()
    at(MORNING + HOUR)
    const long = { description: 'Stage de 6 mois à partir de janvier 2028.' }
    await collect([offer('connue'), offer('long', long), offer('moyen', { ...long, techScore: 4, marketScore: 4, fitScore: 4 })])
    await tick()
    const [known, alert, ...rest] = await alerts()
    assert.equal(known?.outOfDates, false)
    assert.equal(rest.length, 0)
    assert.equal(alert?.outOfDates, true)
    assert.match(alert?.title ?? '', /long$/)
    assert.match(alert?.body ?? '', /^Hors de tes dates : début janvier 2028, 6 mois\n/)
  })

  it('suit les réglages : seuils, heures calmes, téléphone', async () => {
    await activate()
    const settings = () => db.query(api.pipeline.alertSettings, { profileId: PROFILE })
    const save = (values: object) => db.mutation(api.pipeline.saveAlertSettings, { profileId: PROFILE, ...values })
    assert.deepEqual(await settings(), { minScore: 75, unreviewedMinScore: 75, outOfDatesEnabled: true, outOfDatesMinScore: 85, quietStart: '22:00', quietEnd: '07:00', phoneEnabled: true, reviewEnabled: true, phoneConfigured: false })
    await tick(true)
    assert.equal((await settings()).phoneConfigured, true)
    for (const wrong of [{ minScore: 101 }, { unreviewedMinScore: -1 }, { unreviewedMinScore: 101 }, { outOfDatesMinScore: -1 }, { quietStart: '7:00' }, { quietEnd: '24:00' }]) await assert.rejects(save(wrong), /attendu/)
    await assert.rejects(db.mutation(api.pipeline.saveAlertSettings, { profileId: 'autre', minScore: 10 }), /Profil introuvable/)

    // 11:00 in Paris, in quiet hours that end at 11:30.
    assert.equal(await save({ unreviewedMinScore: 10, quietStart: '10:30', quietEnd: '11:30', phoneEnabled: false }), null)
    at(MORNING + HOUR)
    await collect([offer('connue'), second('modeste')])
    await tick(true)
    assert.equal((await alerts()).length, 1)
    at(MORNING + 91 * MINUTE)
    assert.deepEqual(await tick(true), [], 'téléphone coupé dans les réglages')
    assert.match((await alerts()).at(-1)?.title ?? '', /modeste$/)
  })

  it('résume le retour d’une source fermée, P1 en tête', async () => {
    await activate()
    await collect([offer('ancienne', { sourceKey: 'ca-cib', company: 'Crédit Agricole CIB' })], 'ca-cib')
    at(MORNING + 10 * MINUTE)
    await tick()
    const before = (await alerts()).at(-1)
    await db.mutation(internal.sources.declare, { keys: ['ca-cib'], status: 'suspendue', until: '2027-03-20' })
    at(MORNING + 14 * DAY)
    const back = Array.from({ length: 116 }, (_, index) =>
      (index < 4 ? offer : second)(`cib${index}`, { sourceKey: 'ca-cib', company: 'Crédit Agricole CIB' }),
    )
    await collect(back, 'ca-cib')
    assert.equal((await alerts(before?.at)).length, 0)
    await tick()
    assert.equal((await alerts(before?.at)).length, 0, 'attend les sources qui reviennent en même temps')
    at(MORNING + 14 * DAY + 6 * MINUTE)
    await tick()
    const summary = await alerts(before?.at)
    assert.equal(summary.length, 1)
    assert.equal(summary[0]?.kind, 'resume')
    assert.equal(summary[0]?.title, 'Crédit Agricole CIB : 116 offres, 4 à regarder')
    assert.match(summary[0]?.body ?? '', /^• P1, Crédit Agricole CIB/)
    // Nothing is lost: everything is in the list, and the suspension is lifted.
    assert.equal((await feed()).counts.a_trier, 117)
    assert.equal((await db.query(api.pipeline.health, {})).sources.find((source) => source.key === 'ca-cib')?.status, 'ok')
    at(MORNING + 14 * DAY + 2 * HOUR)
    await tick()
    assert.equal((await alerts(before?.at)).length, 1)
  })

  it('regroupe un arrivage de nombreux P1', async () => {
    await activate()
    at(MORNING + HOUR)
    await collect([offer('connue'), ...Array.from({ length: 9 }, (_, index) => offer(`p${index}`))])
    const all = await alerts()
    assert.equal(all.length, 2)
    assert.equal(all[1]?.kind, 'groupe')
    assert.equal(all[1]?.jobIds.length, 9)
  })

  it('signale une fois par jour les sources muettes, sauf celles déclarées', async () => {
    await activate()
    await collect([offer('u', { sourceKey: 'ubisoft' })], 'ubisoft')
    await collect([offer('b', { sourceKey: 'airbus' })], 'airbus')
    at(MORNING + 20 * MINUTE)
    await tick()
    const from = (await alerts()).at(-1)?.at
    for (const key of ['ubisoft', 'airbus']) await db.mutation(api.sources.attempted, { key, error: 'réponse HTTP 500' })
    await db.mutation(internal.sources.declare, { keys: ['airbus'], status: 'bloquee', note: 'Contrôle anti-robot' })
    at(MORNING + 12 * HOUR)
    await tick()
    assert.equal((await alerts(from)).length, 0)
    at(MORNING + 25 * HOUR)
    await tick()
    await tick()
    const health = await alerts(from)
    assert.equal(health.length, 1)
    assert.equal(health[0]?.kind, 'sante')
    assert.equal(health[0]?.title, 'Source muette : Ubisoft')
    at(MORNING + 49 * HOUR)
    await tick()
    assert.equal((await alerts(from)).filter((alert) => alert.kind === 'sante').length, 2)
    const { sources } = await db.query(api.pipeline.health, {})
    assert.equal(sources.find((source) => source.key === 'ubisoft')?.status, 'erreur')
    assert.equal(sources.find((source) => source.key === 'airbus')?.status, 'bloquee')
  })

  it('remplit la table sans téléphone, relance puis abandonne avec', async () => {
    await activate()
    assert.deepEqual(await tick(), [], 'le résumé est resté dans la table')
    assert.equal((await alerts()).length, 1)
    at(MORNING + HOUR)
    await collect([offer('connue'), offer('n')])
    const [push] = await tick()
    assert.ok(push)
    await db.mutation(api.alerts.pushed, { id: push.id, ok: false })
    assert.deepEqual(await tick(), [])
    at(MORNING + HOUR + 3 * MINUTE)
    assert.equal((await tick())[0]?.id, push.id)
    await db.mutation(api.alerts.pushed, { id: push.id, ok: true })
    at(MORNING + 2 * HOUR)
    assert.deepEqual(await tick(), [])
  })
})

describe('tri', () => {
  it('range, compte et annule', async () => {
    await activate([offer('a', { publishedAt: MORNING - 5 * DAY }), offer('b', { publishedAt: MORNING - DAY }), second('c')])
    const { items, counts } = await feed()
    assert.deepEqual(counts, { a_trier: 3, gardees: 0, ecartees: 0, hors_dates: 0 })
    assert.deepEqual(items.map((item) => item.title.at(-1)), ['b', 'a', 'c'])
    const [b] = items
    assert.ok(b)
    assert.equal(b.publishedAt, MORNING - DAY)
    assert.equal(b.startLabel, '1er juin 2027')
    assert.equal(b.durationLabel, '3 mois')
    assert.equal(b.trackingId, null)

    assert.equal(await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId: b.jobId, decision: 'garde' }), null)
    assert.deepEqual((await feed('gardees')).counts, { a_trier: 2, gardees: 1, ecartees: 0, hors_dates: 0 })
    await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId: b.jobId, decision: 'ecarte' })
    assert.equal((await feed('ecartees')).items[0]?.triage, 'ecarte')
    await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId: b.jobId, decision: 'nouveau' })
    assert.deepEqual((await feed()).counts, counts)

    // A kept offer stays listed once it has left the site.
    await db.mutation(api.pipeline.triage, { profileId: PROFILE, jobId: b.jobId, decision: 'garde' })
    await collect([offer('a'), second('c')], 'natixis', ['b'])
    const [kept] = (await feed('gardees')).items
    assert.equal(kept?.active, false)
    const details = await db.query(api.pipeline.offer, { profileId: PROFILE, jobId: b.jobId })
    assert.match(details?.description ?? '', /3 mois/)
    assert.equal(await db.query(api.pipeline.offer, { profileId: PROFILE, jobId: 'inconnu' }), null)
  })

  it('garde la première date de publication et retrie sans alerter quand les critères changent', async () => {
    await activate([offer('a', { publishedAt: MORNING - 5 * DAY })])
    at(MORNING + HOUR)
    await collect([offer('a', { publishedAt: MORNING })])
    assert.equal((await feed()).items[0]?.publishedAt, MORNING - 5 * DAY)
    await db.mutation(internal.settings.setAvailabilities, {
      profileId: PROFILE,
      availabilities: [{ contract: 'Stage', startDate: '2028-01-03', months: 6 }],
    })
    await scheduled()
    assert.deepEqual((await feed()).counts, { a_trier: 0, gardees: 0, ecartees: 0, hors_dates: 1 })
    await tick()
    assert.equal((await alerts()).length, 1)
  })

  it('ne sonne que dans la zone préférée, et classe la zone puis le secteur', async () => {
    await activate()
    const before = (await alerts()).length
    at(MORNING + HOUR)
    await collect([
      offer('connue'),
      offer('loin', { location: 'Cholet, France' }),
      offer('pres', { location: 'PUTEAUX, IDF, France' }),
      offer('ecole', { description: 'Stage de fin d’études en école d’ingénieur.' }),
    ])
    // Two alerts written in the same millisecond are one apart.
    at(MORNING + HOUR + 1000)
    const rung = (await alerts()).slice(before)
    assert.deepEqual(rung.map((alert) => alert.title.split(' ').pop()).sort(), ['ecole', 'pres'])
    const titles = (await feed()).items.map((item) => item.title.split(' ').pop())
    assert.equal(titles.at(-1), 'ecole', 'dates à vérifier après celles qui collent')
    assert.ok(titles.indexOf('pres') < titles.indexOf('loin'))
    at(MORNING + 2 * HOUR)
    await tick()
    const digest = (await alerts()).at(-1)
    assert.equal(digest?.kind, 'offre')
    assert.match(digest?.title ?? '', /loin$/)
  })

  it('reprend un retri interrompu là où il s’est arrêté', async () => {
    await activate([offer('a'), offer('b')])
    await db.run(async (ctx) => {
      const state = await ctx.db.query('pipelineStates').first()
      assert.ok(state)
      assert.equal(state.rebuildStepAt, undefined)
      await ctx.db.patch(state._id, { rebuildCursor: null, rebuildStepAt: Date.now() })
    })
    at(Date.now() + 5 * MINUTE)
    await tick()
    await scheduled()
    await db.run(async (ctx) => assert.equal((await ctx.db.query('pipelineStates').first())?.rebuildStepAt, undefined))
  })

  it('garde les disponibilités quand l’écran des profils ne les renvoie pas', async () => {
    await activate()
    await db.mutation(api.settings.saveProfiles, { profiles: [profile] })
    const settings = await db.query(api.settings.get, {})
    assert.equal(settings.profiles[0]?.availabilities?.length, 2)
  })
})
