import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { api } from '../convex/_generated/api'
import { database, DAY, HOUR, MINUTE, MORNING, offer, profile, PROFILE, type Database } from './convex'

let db: Database
const at = (time: number) => mock.timers.setTime(time)
const list = () => db.query(api.pipeline.trackingList, { profileId: PROFILE })
const record = (values = {}) =>
  db.mutation(api.pipeline.recordTracking, {
    clientId: 'mac-1', profileId: PROFILE, type: 'spontanee', company: 'Banque Exemple', jobTitle: 'Stage data', status: 'a_preparer', at: Date.now(), ...values,
  })
const mail = (values = {}) => ({
  messageId: 'm1', receivedAt: Date.now(), from: 'RH <rh@example.com>', subject: 'Votre candidature', snippet: 'Bonjour', category: 'entretien', ...values,
})

beforeEach(async () => {
  mock.timers.enable({ apis: ['Date'], now: MORNING })
  db = database()
  await db.mutation(api.settings.saveProfiles, { profiles: [profile] })
})
afterEach(() => mock.timers.reset())

describe('suivi', () => {
  it('note hors ligne, renvoie sans doublon, relance à 10 jours', async () => {
    const id = await record({ contactName: 'Camille Exemple', contactUrl: 'https://example.com/in/camille' })
    assert.equal(await record({ contactName: 'Camille Exemple', contactUrl: 'https://example.com/in/camille' }), id)
    at(MORNING + HOUR)
    assert.equal(await record({ status: 'envoyee' }), id)
    const [row, ...rest] = await list()
    assert.equal(rest.length, 0)
    assert.equal(row?.status, 'envoyee')
    assert.equal(row?.sentAt, MORNING + HOUR)
    assert.equal(row?.followUpAt, MORNING + HOUR + 10 * DAY)
    assert.equal(row?.contactName, 'Camille Exemple')
    assert.equal(row?.url, null)
    assert.deepEqual(row?.events.map((event) => event.type), ['a_preparer', 'envoyee'])
    const updatedAt = row?.updatedAt
    at(MORNING + 2 * HOUR)
    await record({ status: 'envoyee', at: MORNING + HOUR })
    assert.equal((await list())[0]?.updatedAt, updatedAt, 'un renvoi identique ne change rien')
  })

  it('modifie la ligne désignée au lieu d’en créer une seconde', async () => {
    // Born on the server, without a Mac id.
    const born = await db.run((ctx) =>
      ctx.db.insert('applications', { profileId: PROFILE, candidateEmail: '', company: 'Banque Exemple', jobTitle: 'Stage data', status: 'suivi', createdAt: MORNING, updatedAt: MORNING }),
    )
    assert.equal(await record({ trackingId: born, status: 'envoyee' }), born)
    const [row, ...rest] = await list()
    assert.equal(rest.length, 0)
    assert.equal(row?.clientId, 'mac-1')
    assert.equal(row?.status, 'envoyee')
    assert.equal(await record({ status: 'envoyee' }), born, 'retrouvée ensuite par son clientId')
    // Another line keeps its own id, and an unknown one becomes a new line.
    assert.equal(await record({ clientId: 'mac-2', trackingId: born, status: 'entretien' }), born)
    assert.equal((await list())[0]?.clientId, 'mac-1')
    assert.notEqual(await record({ clientId: 'mac-3', trackingId: 'inconnu' }), born)
  })

  it('n’écrase jamais une valeur plus récente', async () => {
    await record({ status: 'prete', notes: 'récent', at: MORNING })
    await record({ status: 'a_preparer', notes: 'ancien', company: 'Ancien nom', at: MORNING - HOUR })
    const [row] = await list()
    assert.equal(row?.status, 'prete')
    assert.equal(row?.notes, 'récent')
    assert.equal(row?.company, 'Banque Exemple')
  })

  it('ne ramène jamais une réponse lue dans la boîte à « envoyée », et alerte sans rien dire au téléphone', async () => {
    const id = await record({ status: 'envoyee' })
    at(MORNING + DAY)
    await db.mutation(api.tracking.recordMail, mail({ applicationId: id }))
    at(MORNING + DAY + HOUR)
    await record({ status: 'envoyee' })
    await record({ status: 'en_brouillon' })
    const [row] = await list()
    assert.equal(row?.status, 'entretien')
    assert.equal(row?.sentAt, MORNING)
    const [alert, ...others] = await db.query(api.pipeline.alerts, { after: 0 })
    assert.equal(others.length, 0)
    assert.equal(alert?.kind, 'reponse')
    assert.match(alert?.title ?? '', /entretien · Banque Exemple/)
    const [push] = await db.mutation(api.alerts.tick, { phone: true })
    assert.doesNotMatch(JSON.stringify(push), /Exemple|data|candidature data|RH|Bonjour/)
    // The person may still move forward by hand.
    at(MORNING + 2 * DAY)
    await record({ status: 'offre' })
    assert.equal((await list())[0]?.status, 'offre')
  })

  it('accuse réception sans alerter, et regroupe les réponses de la nuit', async () => {
    const id = await record({ status: 'envoyee' })
    await db.mutation(api.tracking.recordMail, mail({ applicationId: id, category: 'accuse' }))
    assert.equal((await db.query(api.pipeline.alerts, { after: 0 })).length, 0)
    const other = await record({ clientId: 'mac-2', company: 'Autre Exemple', status: 'envoyee' })
    const night = Date.parse('2027-03-06T22:00:00Z')
    at(night)
    await db.mutation(api.tracking.recordMail, mail({ messageId: 'n1', applicationId: id }))
    at(night + MINUTE)
    await db.mutation(api.tracking.recordMail, mail({ messageId: 'n2', applicationId: other, category: 'refus' }))
    assert.equal((await db.query(api.pipeline.alerts, { after: 0 })).length, 0)
    assert.deepEqual(await db.mutation(api.alerts.tick, { phone: true }), [])
    at(Date.parse('2027-03-07T06:01:00Z'))
    const morning = await db.query(api.pipeline.alerts, { after: 0 })
    assert.equal(morning.length, 1)
    assert.equal(morning[0]?.title, '2 réponses à tes candidatures')
    assert.match(morning[0]?.body ?? '', /Banque Exemple[\s\S]*Autre Exemple/)
  })

  it('garde la date d’envoi notée hors ligne même si une réponse est arrivée avant la synchronisation', async () => {
    const id = await record({ status: 'prete', at: MORNING - 2 * DAY })
    await db.mutation(api.tracking.recordMail, mail({ applicationId: id, receivedAt: MORNING }))
    at(MORNING + HOUR)
    await record({ status: 'envoyee', at: MORNING - DAY, sentAt: MORNING - DAY })
    const [row] = await list()
    assert.equal(row?.status, 'entretien')
    assert.equal(row?.sentAt, MORNING - DAY)
  })

  it('annule un « C’est envoyé » cliqué trop vite', async () => {
    await record({ status: 'envoyee' })
    at(MORNING + MINUTE)
    await record({ status: 'en_brouillon' })
    const [row] = await list()
    assert.equal(row?.status, 'en_brouillon')
    assert.equal(row?.sentAt, null)
    assert.equal(row?.followUpAt, null)
  })

  it('rattache la candidature à l’offre et s’affiche dans les écrans existants', async () => {
    await db.mutation(api.jobs.upsertBatch, { jobs: [offer('o')], seenAt: MORNING })
    const jobId = await db.run(async (ctx) => (await ctx.db.query('jobs').first())?._id)
    await record({ type: 'offre', jobId, status: 'prete' })
    await record({ clientId: 'mac-2', type: 'linkedin', status: 'envoyee', url: 'javascript:alert(1)' })
    const rows = await list()
    assert.equal(rows.find((row) => row.type === 'offre')?.url, 'https://example.com/offres/o')
    assert.equal(rows.find((row) => row.type === 'linkedin')?.url, null)

    const tracking = await db.query(api.tracking.list, {})
    assert.equal(tracking.rows.length, 2)
    assert.equal(tracking.stats.sent, 1)
    assert.ok((await db.query(api.applications.list, {})).every((item) => item.status !== 'suivi'))
    assert.equal((await db.query(api.tracking.watchList, {})).length, 1)

    const pending = tracking.rows.find((row) => !row.sentAt)
    assert.ok(pending)
    at(MORNING + HOUR)
    await db.mutation(api.tracking.markSent, { id: pending._id })
    assert.equal((await list()).find((row) => row.type === 'offre')?.status, 'envoyee')
    assert.equal((await db.query(api.pipeline.offer, { profileId: PROFILE, jobId: jobId ?? '' }))?.trackingId, pending._id)
  })

  it('refuse un profil inconnu', async () => {
    await assert.rejects(record({ profileId: 'autre' }), /Profil introuvable/)
  })
})
