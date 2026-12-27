import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { DAY_START, nextDaytime, parisEpoch, parisTime } from '../convex/lib/clock'
import { publishedDate } from '../scripts/published-at'
import { phoneConfigured, phonePayload } from '../scripts/phone'
import { createScheduler, defaultPriorities, paceFromEnv } from '../scripts/scheduler'
import { planWrite } from '../scripts/write-plan'
import { condense } from '../scripts/condense'
import { DatabaseBusyError, inBatches, withoutRetryDelay, withWriteRetry, type ScrapedJob } from '../scripts/scrape-ca-cib'
import { offer } from './convex'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOON = Date.parse('2027-03-08T11:00:00Z')
const middle = () => 0.5

describe('cadence', () => {
  const keys = ['orange', 'thales', 'natixis', 'safran', 'amundi']
  const scheduler = (saved: Parameters<ReturnType<typeof createScheduler>['start']>[1] = [], now = NOON, random = middle) => {
    const created = createScheduler(keys, paceFromEnv({}), random)
    created.start(now, saved)
    return created
  }

  it('étale le premier passage : prioritaires d’abord, Thales et Safran à la fin', () => {
    const rounds = scheduler()
    assert.deepEqual(rounds.due(NOON), ['natixis'])
    assert.deepEqual(rounds.due(NOON + 40_000), ['amundi'])
    assert.deepEqual(rounds.due(NOON + 80_000), ['orange'])
    rounds.settled('orange', NOON + 10 * MINUTE, null)
    assert.deepEqual(rounds.due(NOON + 10 * MINUTE), ['thales'], 'une seule source lente à la fois')
  })

  it('ne fait jamais attendre une source prioritaire derrière une lente', () => {
    const rounds = scheduler()
    for (const time of [0, 40_000, 80_000]) rounds.due(NOON + time)
    rounds.settled('natixis', NOON + MINUTE, null)
    // Orange is still running half an hour later.
    assert.deepEqual(rounds.due(NOON + 32 * MINUTE), ['natixis'])
    const full = scheduler()
    assert.deepEqual(full.due(NOON + HOUR, true), ['natixis', 'amundi'], 'pendant une collecte complète, seules les prioritaires')
  })

  it('relit les prioritaires toutes les 30 min le jour, le reste toutes les 3 h', () => {
    const rounds = scheduler()
    assert.equal(rounds.settled('natixis', NOON, null), NOON + 30 * MINUTE)
    assert.equal(rounds.settled('orange', NOON, null), NOON + 3 * HOUR)
    const spread = new Set([0, 0.3, 0.9].map((value) => scheduler([], NOON, () => value).settled('natixis', NOON, null)))
    assert.equal(spread.size, 3)
    for (const next of spread) assert.ok(next && next >= NOON + 25 * MINUTE && next <= NOON + 35 * MINUTE)
  })

  it('ralentit la nuit et reprend vers 7 h', () => {
    const rounds = scheduler()
    const evening = parisEpoch('2027-03-08', 22) + MINUTE
    assert.equal(rounds.settled('natixis', evening, null), evening + 3 * HOUR)
    const early = parisEpoch('2027-03-09', 6)
    const next = rounds.settled('natixis', early, null) ?? 0
    assert.equal(parisTime(next).hour, DAY_START)
  })

  it('attend de plus en plus après des erreurs et respecte la pause demandée', () => {
    const rounds = scheduler()
    const waits = [1, 2, 3, 4].map(() => (rounds.settled('natixis', NOON, {}) ?? 0) - NOON)
    assert.deepEqual(waits, [HOUR, 2 * HOUR, 2 * HOUR, 2 * HOUR])
    assert.equal(rounds.settled('natixis', NOON, { retryAt: NOON + 6 * HOUR }), NOON + 6 * HOUR)
    assert.equal(rounds.settled('natixis', NOON, null), NOON + 30 * MINUTE)
  })

  it('n’insiste pas sur une source fermée, mais est là le jour de la reprise', () => {
    const until = NOON + 30 * HOUR
    const rounds = scheduler([{ key: 'amundi', nextAttemptAt: null, errors: 3, declared: 'suspendue', until }])
    assert.equal(rounds.settled('amundi', NOON, {}), NOON + 12 * HOUR)
    assert.equal(rounds.settled('amundi', NOON + 24 * HOUR, {}), until + 5 * MINUTE)
    assert.equal(rounds.settled('amundi', until + 5 * MINUTE, {}), until + 5 * MINUTE + HOUR, 'le rythme normal reprend')
  })

  it('reprend où il en était après un redémarrage', () => {
    const restarted = scheduler([{ key: 'natixis', nextAttemptAt: NOON + 2 * HOUR, errors: 0, declared: null, until: null }])
    assert.deepEqual(restarted.due(NOON), [])
  })

  it('lit ses réglages, avec un plancher', () => {
    assert.ok(defaultPriorities.includes('natixis') && defaultPriorities.includes('kpmg') && defaultPriorities.includes('axa'))
    assert.ok(!defaultPriorities.includes('orange'))
    const pace = paceFromEnv({ PRIORITY_SOURCES: 'orange, axa', PRIORITY_INTERVAL_MIN: '1', OTHER_INTERVAL_MIN: '60' })
    assert.deepEqual([pace.priorities, pace.priorityMs, pace.otherMs], [['orange', 'axa'], 30 * MINUTE, HOUR])
  })
})

describe('dates de publication', () => {
  it('comprend les formats des sites', () => {
    const expected = Date.UTC(2026, 11, 24)
    for (const value of ['2026/12/24', '2026-12-24', '24/12/2026', '24-12-2026', 'December 24, 2026', 'Thu, 24 Dec 2026 2:00:00 GMT', '2026-12-24T00:00:00.000Z', expected, expected / 1000]) {
      assert.equal(publishedDate(value), expected > Date.now() + 24 * HOUR ? undefined : expected, String(value))
    }
    assert.equal(publishedDate('2026/11/18 04:11:57'), Date.UTC(2026, 10, 18, 4, 11))
  })
  it('refuse le reste', () => {
    for (const value of ['', 'bientôt', undefined, null, '2099-01-01', 12, '31/31/2026']) assert.equal(publishedDate(value), undefined)
  })
})

describe('base de données occupée', () => {
  before(withoutRetryDelay)
  const timeout = () => new Error('Function execution timed out (maximum duration: 1s)')

  it('réessaie, puis dit que la base est en cause et non le site', async () => {
    let calls = 0
    assert.equal(await withWriteRetry(async () => { calls += 1; if (calls < 3) throw timeout(); return 'ok' }), 'ok')
    await assert.rejects(withWriteRetry(async () => { throw timeout() }), DatabaseBusyError)
    calls = 0
    await assert.rejects(withWriteRetry(async () => { calls += 1; throw new Error('Champ inconnu') }), /Champ inconnu/)
    assert.equal(calls, 1, 'une vraie erreur ne se réessaie pas')
  })
  it('coupe les lots trop lourds sans rien perdre', async () => {
    const written: number[] = []
    await inBatches([1, 2, 3, 4, 5, 6, 7], 4, async (batch) => {
      if (batch.length > 1) throw timeout()
      written.push(...batch)
    })
    assert.deepEqual(written, [1, 2, 3, 4, 5, 6, 7])
  })
  it('revient vite sans compter d’échec', () => {
    const rounds = createScheduler(['orange', 'natixis'], paceFromEnv({}), middle)
    rounds.start(NOON, [])
    assert.equal(rounds.settled('orange', NOON, { database: true }), NOON + 10 * MINUTE)
    assert.equal(rounds.settled('natixis', NOON, {}), NOON + HOUR, 'premier échec compté')
  })
})

describe('annonce raccourcie', () => {
  it('garde la durée écrite en bas de page', () => {
    const text = condense(`${'Présentation du groupe. '.repeat(600)}Modalités : durée du stage 6 mois à partir de mars 2027.${' Avantages.'.repeat(300)}`)
    assert.match(text, /6 mois à partir de mars 2027/)
    assert.ok(text.length < 12_600)
    const usual = 'Une annonce assez longue. '.repeat(400)
    assert.equal(condense(usual), usual)
    assert.equal(condense('Courte'), 'Courte')
  })
})

describe('écriture allégée', () => {
  it('n’envoie que les différences, et tout de temps en temps', () => {
    const jobs = (...ids: string[]) => ids.map((id) => offer(id) as ScrapedJob)
    const first = planWrite('essai', jobs('a', 'b'), 0)
    assert.equal(first.toSend.length, 2)
    assert.equal(first.gone, undefined)
    // Not stored (network error): the next run sends everything again.
    assert.equal(planWrite('essai', jobs('a', 'b'), 1).gone, undefined)
    first.commit()
    const next = planWrite('essai', [...jobs('b', 'c')], HOUR)
    assert.deepEqual([next.toSend.map((job) => job.externalId), next.gone], [['c'], ['a']])
    next.commit()
    assert.equal(planWrite('essai', jobs('b', 'c'), 21 * HOUR).gone, undefined)
  })
})

describe('téléphone', () => {
  it('ne s’active que si l’adresse et le sujet sont réglés', () => {
    const saved = { ...process.env }
    delete process.env.NTFY_TOPIC
    process.env.NTFY_URL = 'https://ntfy.example.com'
    assert.equal(phoneConfigured(), false)
    process.env.NTFY_TOPIC = 'essai'
    assert.equal(phoneConfigured(), true)
    process.env = saved
  })
  it('ouvre l’annonce au clic et reste sous la limite', () => {
    const payload = phonePayload(
      { id: '1', kind: 'offre', title: 'Titre', body: 'é'.repeat(5000), url: 'https://example.com', urgent: true, links: [] },
      'essai',
    )
    assert.equal(payload.click, 'https://example.com')
    assert.equal(payload.priority, 4)
    assert.ok(Buffer.from(payload.message).length < 4096)
    assert.ok(!payload.message.includes('\uFFFD'))
  })
})

describe('horloge de Paris', () => {
  it('suit l’heure d’été', () => {
    assert.equal(parisTime(Date.parse('2027-03-28T00:59:00Z')).hour, 1)
    assert.equal(parisTime(Date.parse('2027-03-28T01:00:00Z')).hour, 3)
    assert.equal(parisTime(Date.parse('2027-10-31T01:00:00Z')).hour, 2)
    assert.equal(nextDaytime(Date.parse('2027-07-01T21:00:00Z')), Date.parse('2027-07-02T05:00:00Z'))
    assert.equal(nextDaytime(Date.parse('2027-01-10T03:00:00Z')), Date.parse('2027-01-10T06:00:00Z'))
  })
})
