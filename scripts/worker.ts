import { Cron } from 'croner'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { buildApplication } from './application-builder'
import { sendApplication } from './application-mailer'
import { setCollectionProfiles } from './collection-policy'
import { pdfToText, structureCv } from './cv-extract'
import { checkInbox, credentials, inboxWatchEnabled } from './inbox-watcher'
import { depositDraft, PermanentError } from './mail-draft'
import { checkOfferMails, offerMailsEnabled, offerMailSources } from './offer-mails'
import { sendWeeklyReport, smtpConfiguration } from './report-email'
import { drawToken, phoneBase, phoneConfigured, pushToPhone } from './phone'
import { createScheduler, paceFromEnv } from './scheduler'
import { withWriteRetry } from './scrape-ca-cib'
import { observeRuns, runSource, scrapeAll, sources, type ScrapeProgress } from './scrape-all'

const convexUrl = process.env.CONVEX_URL
if (!convexUrl) throw new Error('CONVEX_URL is required')
const client = new ConvexHttpClient(convexUrl)

let running = false
// Ollama serves one request at a time: the AI jobs below share this lock.
let ollamaBusy = false
let sending = false

type Profile = NonNullable<Awaited<ReturnType<typeof loadProfiles>>>[number]

async function loadProfiles() {
  const settings = await client.query(api.settings.get, {})
  return settings.profiles ?? []
}

function progressReporter(requestId: Id<'scanRequests'>) {
  return async (progress: ScrapeProgress) => {
    await client.mutation(api.operations.progress, {
      requestId,
      completedSources: progress.completedSources,
      sourceKey: progress.sourceKey,
      sourceName: progress.sourceName,
      status: progress.status,
      message: progress.message,
    })
  }
}

/** One collection at a time. Profiles drive which permanent offers are kept. */
async function collect(onProgress?: (progress: ScrapeProgress) => void | Promise<void>) {
  setCollectionProfiles(await loadProfiles())
  return await scrapeAll(onProgress)
}

async function waitForIdle(maxMs: number) {
  const started = Date.now()
  while (running && Date.now() - started < maxMs) await new Promise((resolve) => setTimeout(resolve, 5000))
  return !running
}

async function sendReports(profiles: Profile[], requestId?: Id<'scanRequests'>) {
  const failures: string[] = []
  for (const profile of profiles) {
    try {
      if (requestId) await client.mutation(api.operations.reportPhase, { requestId, profileName: profile.name })
      const result = await sendWeeklyReport({ profile })
      const message = result.sent
        ? `Rapport « ${profile.name} » envoyé à ${result.recipients.length} destinataire${result.recipients.length > 1 ? 's' : ''}.`
        : `Rapport « ${profile.name} » non envoyé : REPORT_EMAIL_ENABLED=false.`
      if (requestId) await client.mutation(api.operations.logEvent, { requestId, status: result.sent ? 'completed' : 'error', message })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      failures.push(`${profile.name}: ${reason}`)
      console.error(`Email ${profile.name} failed`, reason)
      if (requestId) await client.mutation(api.operations.logEvent, { requestId, status: 'error', message: `Rapport « ${profile.name} » en échec : ${reason}` })
    }
  }
  return failures
}

async function heartbeat() {
  const smtp = smtpConfiguration()
  const mailFrom = smtp.host && smtp.user && smtp.password && smtp.from ? smtp.from : undefined
  const ollamaUrl = process.env.OLLAMA_URL ?? 'http://ollama:11434'
  try {
    const response = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error(String(response.status))
    const payload = (await response.json()) as { models?: Array<{ name: string }> }
    await client.mutation(api.operations.heartbeat, {
      mailFrom,
      ollamaStatus: 'connected',
      ollamaModel: payload.models?.[0]?.name ?? process.env.OLLAMA_MODEL ?? 'qwen3.5:4b',
    })
  } catch {
    await client.mutation(api.operations.heartbeat, { ollamaStatus: 'offline', mailFrom })
  }
}

/** Manual collection, or a routine forced from the UI (collect + one report). */
async function manualScanTick() {
  if (running) return
  const scan = await client.mutation(api.operations.claimScan, {})
  if (!scan) return
  running = true
  try {
    await collect(progressReporter(scan._id))
    let message: string | undefined
    if (scan.sendReport && scan.profileId) {
      const profile = (await loadProfiles()).find((item) => item.id === scan.profileId)
      if (!profile) throw new Error(`Routine ${scan.profileId} introuvable après la collecte`)
      const failures = await sendReports([profile], scan._id)
      if (failures.length) throw new Error(failures.join(' | '))
      message = `Collecte terminée et rapport « ${profile.name} » envoyé.`
    }
    await client.mutation(api.operations.finishScan, { requestId: scan._id, message })
  } catch (error) {
    await client.mutation(api.operations.finishScan, {
      requestId: scan._id,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    running = false
  }
}

async function automaticWorkflowTick() {
  if (ollamaBusy) return
  const task = await client.mutation(api.workflows.claimAutomaticStep, {})
  if (!task) return
  ollamaBusy = true
  try {
    const response = await fetch(`${process.env.OLLAMA_URL ?? 'http://ollama:11434'}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL ?? 'qwen3.5:4b',
        stream: false,
        think: false,
        messages: [
          {
            role: 'user',
            content: `Tu es un analyste carrière. Analyse cette annonce sans inventer. Réponds en français avec 4 sections courtes : missions, compétences techniques, compétences métier, écarts/points à préparer.\n\nEntreprise : ${task.job.company}\nPoste : ${task.job.title}\nService : ${task.job.service}\nCompétences détectées : ${task.job.skills.join(', ')}\n\n${task.job.description.slice(0, 12000)}`,
          },
        ],
        options: { temperature: 0.1, num_predict: 350 },
      }),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const payload = (await response.json()) as { message?: { content?: string } }
    const output = payload.message?.content?.trim()
    if (!output) throw new Error('Réponse vide')
    await client.mutation(api.workflows.completeAutomaticStep, { runId: task.runId, nodeId: task.nodeId, output })
  } catch (error) {
    await client.mutation(api.workflows.failAutomaticStep, {
      runId: task.runId,
      nodeId: task.nodeId,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    ollamaBusy = false
  }
}

/** Tailored application: model selection + templates + Typst PDFs. Never sends anything. */
async function applicationTick() {
  if (ollamaBusy) return
  const task = await client.mutation(api.applications.claim, {})
  if (!task) return
  ollamaBusy = true
  try {
    const result = await buildApplication(client, task)
    console.log(`Candidature ${task.job.title} prête en ${Math.round(result.durationMs / 1000)} s (${task.mode}, accroche ${result.hookSource ?? 'conservée'})`)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`Candidature ${task.job.title} en échec`, reason)
    await client.mutation(api.applications.fail, { id: task.id, error: reason })
  } finally {
    ollamaBusy = false
  }
}

/** Sends applications a human validated and confirmed, one at a time. */
async function sendTick() {
  if (sending) return
  const task = await client.mutation(api.applications.claimSend, {})
  if (!task) return
  sending = true
  try {
    const messageId = await sendApplication(client, task)
    console.log(`Candidature envoyée à ${task.to} (${messageId})`)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`Envoi de candidature en échec`, reason)
    await client.mutation(api.applications.failSend, { id: task.id, error: reason })
  } finally {
    sending = false
  }
}

/** Read-only inbox check: replies to applications update the tracker. */
let inboxRunning = false
async function inboxTick() {
  if (inboxRunning || !inboxWatchEnabled()) return
  inboxRunning = true
  try {
    const { scanned, linked } = await checkInbox(client)
    if (scanned) console.log(`Boîte mail : ${scanned} message(s) lu(s), ${linked} candidature(s) mise(s) à jour`)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error('Lecture de la boîte mail en échec', reason)
    await client.mutation(api.tracking.saveMailState, { lastError: reason.slice(0, 300) }).catch(() => {})
  }
  try {
    if (offerMailsEnabled()) await offerMailsTick()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error('Lecture des alertes emploi en échec', reason)
    await client.mutation(api.offerMails.saveState, { lastError: reason.slice(0, 300) }).catch(() => {})
  } finally {
    inboxRunning = false
  }
}

let expiredAt = 0
async function offerMailsTick() {
  const { mails, offers, added, unread } = await checkOfferMails(client, credentials())
  if (mails) console.log(`Alertes emploi : ${mails} mail(s), ${offers} offre(s) lue(s), ${added} nouvelle(s)`)
  if (unread.length) console.warn(`Alertes emploi : format non reconnu pour ${unread.length} mail(s) de ${[...new Set(unread)].join(', ')}`)
  if (Date.now() - expiredAt > 24 * 60 * 60 * 1000) {
    expiredAt = Date.now()
    await client.mutation(api.offerMails.expire, { sourceKeys: offerMailSources })
  }
}

/** Uploaded CV → text → structured CV (status "review", checked by a human). */
async function cvExtractionTick() {
  if (ollamaBusy) return
  const task = await client.mutation(api.candidates.claimExtraction, {})
  if (!task) return
  ollamaBusy = true
  let rawText: string | undefined
  try {
    // Storage URLs use the public origin (LAN IP); inside Docker, talk to the
    // backend through its service name instead.
    const fileUrl = new URL(task.fileUrl)
    const internal = new URL(convexUrl as string)
    fileUrl.protocol = internal.protocol
    fileUrl.host = internal.host
    const response = await fetch(fileUrl, { signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`Téléchargement du PDF : HTTP ${response.status}`)
    rawText = await pdfToText(new Uint8Array(await response.arrayBuffer()))
    const cv = await structureCv(rawText, task.email)
    await client.mutation(api.candidates.completeExtraction, { email: task.email, cv, rawText })
    console.log(`CV de ${task.email} extrait (${cv.experience.length} expériences, ${cv.education.length} formations)`)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`Extraction du CV de ${task.email} en échec`, reason)
    await client.mutation(api.candidates.failExtraction, { email: task.email, error: reason, rawText })
  } finally {
    ollamaBusy = false
  }
}

async function scheduledTick() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Paris',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  )
  if (Number(parts.minute) !== 0) return
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  const dueProfiles: Profile[] = []
  for (const profile of await loadProfiles()) {
    if (!profile.enabled || Number(parts.hour) !== profile.hour) continue
    if (profile.frequency === 'weekly' && weekdays[parts.weekday ?? ''] !== profile.weekday) continue
    const scheduleKey = `${profile.frequency}:${parts.year}-${parts.month}-${parts.day}:${parts.hour}`
    const claimed = await client.mutation(api.settings.claimScheduledRun, { scheduleKey, profileId: profile.id })
    if (claimed) dueProfiles.push(profile)
  }
  if (!dueProfiles.length) return
  // A manual collection may be in progress: wait for it rather than skipping
  // (the slot is already claimed, so skipping would lose today's report).
  if (!(await waitForIdle(45 * 60 * 1000))) console.warn('Collecte précédente toujours en cours, rapport sur les données existantes')
  const requestId = await client.mutation(api.operations.startScheduled, {
    totalSources: sources.length,
    profileNames: dueProfiles.map((profile) => profile.name),
  })
  running = true
  try {
    await collect(progressReporter(requestId))
    const fresh = await loadProfiles()
    const failures = await sendReports(dueProfiles.map((profile) => fresh.find((item) => item.id === profile.id) ?? profile), requestId)
    await client.mutation(api.operations.finishScan, {
      requestId,
      ...(failures.length ? { error: failures.join(' | ') } : { message: 'Routine planifiée terminée : collecte et rapports envoyés.' }),
    })
  } catch (error) {
    await client.mutation(api.operations.finishScan, { requestId, error: error instanceof Error ? error.message : String(error) })
  } finally {
    running = false
  }
}

// --- Fast rounds: each source at its own pace, around the full daily collection ---

const fastCollect = process.env.FAST_COLLECT_ENABLED !== 'false'
const scheduler = createScheduler(sources.map((source) => source.sourceKey), paceFromEnv())

observeRuns(async (source, failure) => {
  const nextAttemptAt = scheduler.settled(source.sourceKey, Date.now(), failure)
  // The site did answer when our own database was too busy: it is not a breakdown of the source.
  const error = failure?.database ? undefined : failure?.message
  await withWriteRetry(() => client.mutation(api.sources.attempted, { key: source.sourceKey, error, nextAttemptAt }))
})

let paceReadAt = 0
async function roundsTick() {
  if (Date.now() - paceReadAt > 5 * 60_000) {
    paceReadAt = Date.now()
    scheduler.declare(await client.query(api.sources.pace, {}), Date.now())
    if (!running) setCollectionProfiles(await loadProfiles())
  }
  // The full collection reads every source; meanwhile priority ones keep their own pace.
  for (const key of scheduler.due(Date.now(), running)) {
    const source = sources.find((item) => item.sourceKey === key)
    if (source) void runSource(source).catch((error) => console.error(error instanceof Error ? error.message : String(error)))
  }
}

const phonePages = phoneBase()
/** Where the notification leads: the page of the offer, else the job ad. */
async function clickOf(alert: { id: Id<'alerts'>; page: boolean; url?: string }) {
  if (!phonePages || !alert.page) return alert.url
  const { token, hash } = drawToken()
  await client.mutation(api.alerts.openPage, { id: alert.id, hash })
  return `${phonePages}/m/${token}`
}

let alerting = false
async function alertsTick() {
  if (alerting) return
  alerting = true
  try {
    for (const alert of await client.mutation(api.alerts.tick, { phone: phoneConfigured() })) {
      const ok = await clickOf(alert).then((url) => pushToPhone({ ...alert, url })).then(
        () => true,
        (error) => {
          console.error('Alerte non envoyée au téléphone, nouvel essai plus tard :', error instanceof Error ? error.message : error)
          return false
        },
      )
      await client.mutation(api.alerts.pushed, { id: alert.id, ok })
    }
  } finally {
    alerting = false
  }
}

/** Puts one email in the drafts folder of the mailbox. Sending it stays a human gesture. */
let drafting = false
async function draftTick() {
  if (drafting) return
  drafting = true
  try {
    const draft = await client.mutation(api.drafts.claim, {})
    if (!draft) return
    try {
      const { openUrl } = await depositDraft(draft, credentials())
      await client.mutation(api.drafts.done, { id: draft.id, openUrl })
      console.log('Brouillon déposé dans la messagerie')
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.error('Dépôt du brouillon en échec', reason)
      await client.mutation(api.drafts.failed, { id: draft.id, error: reason, final: error instanceof PermanentError })
    }
  } finally {
    drafting = false
  }
}

/** One light question instead of five mutations: the database is asked to act only when needed. */
let stuckSeenAt = 0
async function workTick() {
  const work = await client.query(api.operations.work, {})
  // Interrupted task: each claim knows after how long to take it back. No need to insist.
  const retake = work.stuck && Date.now() - stuckSeenAt > 60_000
  if (retake) stuckSeenAt = Date.now()
  const report = (label: string) => (error: unknown) => console.error(label, error)
  if (work.scan) void manualScanTick().catch(report('Manual scan failed'))
  if (work.draftAt && work.draftAt <= Date.now()) void draftTick().catch(report('Draft failed'))
  if (work.send || retake) void sendTick().catch(report('Application send failed'))
  // These three share the local model: whoever comes first takes it, the others wait their turn.
  if (work.application || retake) await applicationTick().catch(report('Application build failed'))
  if (work.cv || retake) await cvExtractionTick().catch(report('CV extraction failed'))
  if (work.step) await automaticWorkflowTick().catch(report('Workflow AI failed'))
}

/** Runs again `delayMs` after the end of the previous run, never twice at once. */
function every(delayMs: number, label: string, task: () => Promise<void>) {
  const loop = async () => {
    await task().catch((error) => console.error(label, error instanceof Error ? error.message : error))
    setTimeout(() => void loop(), delayMs)
  }
  void loop()
}

const recovered = await client.mutation(api.operations.recoverInterrupted, {})
if (recovered) console.warn(`${recovered} collecte(s) interrompue(s) par le redémarrage marquée(s) en erreur`)

new Cron('* * * * *', { timezone: 'Europe/Paris', protect: true }, () => {
  scheduledTick().catch((error) => console.error('Scheduled radar failed', error))
})

setTimeout(() => void inboxTick(), 30_000)
setInterval(() => void inboxTick(), 10 * 60 * 1000)
setInterval(() => void heartbeat().catch((error) => console.error('Heartbeat failed', error)), 30000)
await heartbeat()
setInterval(() => void workTick().catch((error) => console.error('Recherche de travail en échec', error instanceof Error ? error.message : error)), 4000)
every(60_000, 'Alertes en échec', alertsTick)
every(24 * 60 * 60 * 1000, 'Nettoyage des brouillons en échec', async () => void (await client.mutation(api.drafts.clean, {})))
if (fastCollect) {
  scheduler.start(Date.now(), await client.query(api.sources.pace, {}))
  every(5_000, 'Collecte rapide en échec', roundsTick)
}

const profiles = await loadProfiles()
console.log(
  `Worker prêt — ${sources.length} sources · ${profiles
    .filter((profile) => profile.enabled)
    .map(
      (profile) =>
        `${profile.name} : ${profile.frequency === 'daily' ? 'chaque jour' : `chaque ${['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'][profile.weekday]}`} à ${String(profile.hour).padStart(2, '0')}:00`,
    )
    .join(' · ')} (Europe/Paris) · ${fastCollect ? scheduler.describe() : 'collecte rapide désactivée'} · alertes ${phoneConfigured() ? 'sur le téléphone' : 'sans téléphone (NTFY_URL et NTFY_TOPIC vides)'}`,
)
