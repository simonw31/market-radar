import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { api, internal } from '../convex/_generated/api'
import { missionSummary } from '../convex/lib/missionSummary'
import { normalizeProfile } from '../convex/lib/profiles'
import { readTerms } from '../convex/lib/schedule'
import { timelineOf } from '../convex/lib/timeline'
import { drawToken, phoneBase, phonePayload } from '../scripts/phone'
import { phonePage, phoneProblem } from '../src/lib/phone-page'
import { availabilities, database, DAY, HOUR, MINUTE, MORNING, offer, profile, PROFILE, type Database } from './convex'

let db: Database
let token: string
const at = (time: number) => mock.timers.setTime(time)
const collect = async (jobs: ReturnType<typeof offer>[]) => {
  const runId = await db.mutation(api.jobs.startRun, { sourceKey: 'natixis' })
  await db.mutation(api.jobs.upsertBatch, { jobs, seenAt: Date.now() })
  await db.mutation(api.jobs.finishRun, { runId, sourceKey: 'natixis', discovered: jobs.length, relevant: jobs.length })
}
async function scheduled() {
  for (let waiting = true; waiting; ) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    await db.finishInProgressScheduledFunctions()
    waiting = await db.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).some(({ state }) => state.kind === 'pending' || state.kind === 'inProgress'),
    )
  }
}
const tick = () => db.mutation(api.alerts.tick, { phone: true })
const sync = () => db.mutation(api.pipeline.macSync, { profileId: PROFILE })
const page = (value = token) => db.query(api.pipeline.phoneOffer, { token: value })
const prepare = (value = token) => db.mutation(api.pipeline.phonePrepare, { token: value })
const report = (requestId: string, status: 'en_cours' | 'prete' | 'erreur', message?: string) =>
  db.mutation(api.pipeline.updatePreparation, { requestId, status, message })
const refused = (code: string) => (error: { data?: unknown }) => JSON.stringify(error.data).includes(code)

const DESCRIPTION =
  'Stage de 3 mois à partir du 1er juin 2027.Vos missionsTenir à jour les tableaux de bord des risques.Écrire des requêtes SQL et contrôler les données.Votre profilÉtudiant en master.'

beforeEach(async () => {
  mock.timers.enable({ apis: ['Date'], now: MORNING })
  db = database()
  await db.mutation(api.settings.saveProfiles, { profiles: [profile] })
  await collect([offer('connue')])
  await db.mutation(internal.settings.setAvailabilities, { profileId: PROFILE, availabilities })
  await scheduled()
  at(MORNING + 6 * MINUTE)
  await tick()
  at(MORNING + HOUR)
  await collect([offer('connue'), offer('n', { description: DESCRIPTION })])
  const push = (await tick()).find((alert) => alert.kind === 'offre')
  assert.ok(push?.page)
  const drawn = drawToken()
  token = drawn.token
  await db.mutation(api.alerts.openPage, { id: push.id, hash: drawn.hash })
})
afterEach(() => mock.timers.reset())

describe('fiche du téléphone', () => {
  it('ouvre une seule offre, pendant 30 jours', async () => {
    const data = await page()
    assert.match(data?.offer.title ?? '', / n$/)
    assert.equal(data?.summary, 'Tenir à jour les tableaux de bord des risques\nÉcrire des requêtes SQL et contrôler les données')
    assert.equal(data?.macOnline, false)
    assert.equal(data?.preparation, null)
    assert.equal(data?.timeline?.you.label, '1er juin au 31 août')
    assert.equal(data?.timeline?.offer.label, 'juin à août')
    for (const wrong of ['', 'x', drawToken().token, `${token}a`]) assert.equal(await page(wrong), null, `« ${wrong} »`)
    at(MORNING + HOUR + 30 * DAY + MINUTE)
    assert.equal(await page(), null)
    await assert.rejects(db.mutation(api.pipeline.phoneTriage, { token, decision: 'garde' }), refused('lien'))
    await assert.rejects(prepare(), refused('lien'))
  })

  it('montre toute la durée d’une offre hors dates', () => {
    const job = { title: 'Stage data engineer', contractType: 'Stage' }
    const terms = readTerms(job.title, 'Stage de 6 mois à partir de mars 2027.', MORNING)
    const timeline = timelineOf(job, terms, { ...normalizeProfile(profile as never), availabilities })
    assert.equal(timeline?.offer.label, '6 mois, dès mars')
    assert.deepEqual([(timeline?.from ?? 0) % 12, (timeline?.to ?? 0) % 12], [2, 9])
  })

  it('ne garde que l’empreinte du jeton', async () => {
    const stored = await db.run((ctx) => ctx.db.query('phoneLinks').collect())
    assert.equal(stored.length, 1)
    assert.ok(!JSON.stringify(stored).includes(token))
    assert.equal(Buffer.from(token, 'base64url').length * 8, 192)
    const push = (await tick()).find((alert) => alert.kind === 'offre')
    assert.ok(push)
    await assert.rejects(db.mutation(api.alerts.openPage, { id: push.id, hash: token }), /Empreinte/)
  })

  it('trie l’offre comme sur le Mac', async () => {
    assert.equal(await db.mutation(api.pipeline.phoneTriage, { token, decision: 'garde' }), null)
    assert.equal((await page())?.offer.triage, 'garde')
    const { counts } = await db.query(api.pipeline.feed, { profileId: PROFILE, view: 'gardees' })
    assert.equal(counts.gardees, 1)
  })
})

describe('préparation demandée du téléphone', () => {
  it('demande au Mac allumé, une seule fois, et prévient quand c’est prêt', async () => {
    await assert.rejects(prepare(), refused('mac'))
    assert.deepEqual(await sync(), { requests: [], cancelled: [] })
    assert.equal(await prepare(), null)
    assert.equal(await prepare(), null)
    const { requests } = await sync()
    assert.equal(requests.length, 1)
    const id = requests[0]?.id ?? ''
    assert.equal(requests[0]?.jobId, (await page())?.offer.jobId)
    assert.equal(await report(id, 'en_cours', 'CV'), null)
    assert.equal((await sync()).requests[0]?.id, id, 'rendue de nouveau après une coupure')
    at(MORNING + HOUR + 5 * MINUTE)
    assert.equal((await page())?.macOnline, false)
    assert.equal((await page())?.preparation?.status, 'en_cours')
    await report(id, 'prete')
    await report(id, 'prete')
    await report(id, 'en_cours')
    assert.equal((await page())?.preparation?.status, 'prete')
    assert.deepEqual((await sync()).requests, [])
    const ready = (await db.query(api.pipeline.alerts, { after: 0 })).filter((alert) => alert.kind === 'prete')
    assert.equal(ready.length, 1)
    assert.equal(ready[0]?.title, 'CV et lettre prêts')
    assert.equal(ready[0]?.body, 'Natixis, Stage Data Analyst n. À relire sur ton Mac.')
    const push = (await tick()).find((alert) => alert.kind === 'prete')
    assert.equal(push?.page, true)
    assert.deepEqual(push?.links, [{ label: 'Annonce', url: 'https://example.com/offres/n' }])
  })

  it('dit l’échec sur le Mac et sur la fiche, pas dans la notification, puis réessaie', async () => {
    await sync()
    await prepare()
    const [request] = (await sync()).requests
    await report(request?.id ?? '', 'erreur', 'Détail privé')
    at(MORNING + HOUR + MINUTE)
    await sync()
    assert.equal((await page())?.preparation?.message, 'Détail privé')
    const alert = (await db.query(api.pipeline.alerts, { after: 0 })).at(-1)
    assert.equal(alert?.kind, 'preparation_erreur')
    assert.match(alert?.body ?? '', /Détail privé/)
    assert.ok(!JSON.stringify(await tick()).includes('Détail privé'))
    await prepare()
    assert.equal((await page())?.preparation?.status, 'demandee')
  })

  it('n’écrit pas le signe de vie à chaque appel trop rapproché', async () => {
    const seenAt = async () => (await db.run((ctx) => ctx.db.query('macState').first()))?.seenAt ?? 0
    await sync()
    const first = await seenAt()
    at(first + 5_000)
    await sync()
    assert.equal(await seenAt(), first)
    at(first + 25_000)
    await sync()
    assert.equal(await seenAt(), first + 25_000)
  })

  it('annule, et le Mac l’apprend', async () => {
    await sync()
    await prepare()
    const id = (await sync()).requests[0]?.id ?? ''
    await db.mutation(api.pipeline.phoneCancel, { token })
    assert.deepEqual(await sync(), { requests: [], cancelled: [id] })
    await report(id, 'prete')
    assert.equal((await page())?.preparation?.status, 'annulee')
    await assert.rejects(report('inconnue', 'prete'), /introuvable/)
  })

  it('refuse la 21e demande du jour', async () => {
    await sync()
    for (let count = 0; count < 20; count += 1) {
      await prepare()
      await db.mutation(api.pipeline.phoneCancel, { token })
    }
    await assert.rejects(prepare(), refused('limite'))
    at(MORNING + DAY)
    await sync()
    assert.equal(await prepare(), null)
  })
})

describe('page et notification', () => {
  const html = async (view = false, notice?: string) => {
    const data = await page()
    assert.ok(data)
    return phonePage(data, { offer: view, notice, now: Date.now(), nonce: 'essai' })
  }

  it('montre le bouton seulement si le Mac est allumé', async () => {
    assert.ok(!(await html()).includes('Préparer CV et lettre'))
    assert.match(await html(), /Mac fermé : à préparer plus tard/)
    await sync()
    assert.match(await html(), /Préparer CV et lettre/)
    await prepare()
    assert.match(await html(), /Ton Mac prend la demande/)
    const id = (await sync()).requests[0]?.id ?? ''
    await report(id, 'en_cours', 'Lettre : rédaction')
    assert.match(await html(), /<li class="d"><span class="m"><\/span><div>CV<\/div><\/li><li class="c"><span class="m"><\/span><div>Lettre<small>Rédaction/)
    assert.match(await html(true), /Voir la préparation/)
  })

  it('montre l’avis de Claude, l’écart de score et les dates corrigées', async () => {
    const plain = await html()
    assert.match(plain, /Claude n’a pas relu cette offre/)
    assert.match(plain, /class="big kw"/)
    assert.match(plain, /class="fr"/)
    await sync()
    const [read] = (await db.query(api.pipeline.reviewQueue, { profileId: PROFILE, limit: 10 })).offers.filter((item) => / n$/.test(item.title))
    assert.ok(read)
    const review = { jobId: read.jobId, hash: read.hash, score: read.ruleScore - 14, reason: 'Une banque <b>& tes dates.' }
    await db.mutation(api.pipeline.saveReviews, { profileId: PROFILE, reviews: [review] })
    const text = await html()
    assert.match(text, /<b>Avis de Claude<\/b><p>Une banque &lt;b&gt;&amp; tes dates\.<\/p><\/div>/)
    assert.ok(!text.includes('Les mots-clés donnaient'))
    assert.match(text, /class="big"/)
    assert.match(text, /class="fr"/)
    const etat = (page: string) => /data-etat="([^"]*)"/.exec(page)?.[1]
    assert.notEqual(etat(text), etat(plain), 'la page ouverte se met à jour')

    const data = await page()
    assert.ok(data?.offer.review)
    const corrected = { ...data.offer.review, score: data.offer.ruleScore - 15, datesQuote: '12 semaines <dès> juin', fitBefore: 'a_verifier' }
    const show = (timeline: typeof data.timeline) =>
      phonePage({ ...data, timeline, offer: { ...data.offer, review: corrected } }, { offer: true, now: Date.now(), nonce: 'essai' })
    const fixed = show(data.timeline)
    assert.match(fixed, new RegExp(`Les mots-clés donnaient ${data.offer.ruleScore}\\.`))
    assert.match(fixed, /du 1er juin au 31 août 2027/)
    assert.match(fixed, /<q class="colle">12 semaines &lt;dès&gt; juin<\/q>/)
    assert.match(fixed, /Avant, elles étaient à vérifier\./)
    assert.ok(!fixed.includes('class="fr"'))
    assert.ok(!show(null).includes('<b>Toi</b>'))
  })

  it('n’affiche jamais de code venu d’une annonce, du Mac ou de l’adresse', async () => {
    const data = await page()
    assert.ok(data)
    const bad = '<img src=x onerror=alert(1)>"\''
    const text = phonePage(
      {
        ...data,
        summary: bad,
        offer: { ...data.offer, title: bad, company: bad, location: bad, fitReason: bad, url: 'javascript:alert(1)' },
      },
      { offer: true, notice: bad, now: Date.now(), nonce: 'essai' },
    )
    assert.ok(!text.includes('<img'))
    assert.ok(!text.includes('javascript:'))
    const failed = phonePage({ ...data, preparation: { status: 'erreur', at: 0, message: bad } }, { offer: false, now: 1, nonce: 'essai' })
    assert.ok(!failed.includes('<img'))
    assert.match(phoneProblem('lien', 'essai'), /Ce lien ne marche plus/)
  })

  it('ouvre la fiche au clic et garde l’annonce sur un bouton', async () => {
    assert.equal(phoneBase('http://serveur.example:3100/'), 'http://serveur.example:3100')
    assert.equal(phoneBase(' '), undefined)
    const push = (await tick()).find((alert) => alert.kind === 'offre')
    assert.ok(push)
    const payload = phonePayload({ ...push, url: `http://serveur.example:3100/m/${token}` }, 'essai')
    assert.equal(payload.click, `http://serveur.example:3100/m/${token}`)
    assert.deepEqual(payload.actions, [{ action: 'view', label: 'Annonce', url: 'https://example.com/offres/n' }])
  })
})

describe('résumé de la mission', () => {
  it('ne rend rien quand l’annonce ne le dit pas', () => {
    assert.equal(missionSummary('Leader mondial de son secteur. 80 000 personnes dans 60 pays.'), '')
    assert.equal(missionSummary(''), '')
  })
})
