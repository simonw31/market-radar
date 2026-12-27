import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { formDefaultsValidator, letterBlockValidator, letterSettingsValidator, letterValidator, selectionValidator } from './lib/application'
import { cvValidator } from './lib/cv'
import { availabilityValidator, termsValidator } from './lib/validators'

export default defineSchema({
  jobs: defineTable({
    sourceKey: v.string(),
    externalId: v.string(),
    company: v.string(),
    title: v.string(),
    service: v.string(),
    businessArea: v.string(),
    contractType: v.string(),
    location: v.string(),
    url: v.string(),
    // Legacy: descriptions now live in jobDetails so the radar can read every
    // active offer without crossing Convex's 16 MB read limit.
    description: v.optional(v.string()),
    requiredExperienceYears: v.optional(v.number()),
    skills: v.array(v.string()),
    categories: v.array(v.string()),
    techScore: v.number(),
    marketScore: v.number(),
    fitScore: v.number(),
    totalScore: v.number(),
    priority: v.string(),
    relevant: v.boolean(),
    active: v.boolean(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    updatedAt: v.number(),
    // Real publication date, when the site gives one.
    publishedAt: v.optional(v.number()),
    // Start window and duration read in the description at ingestion.
    terms: v.optional(termsValidator),
    // Fingerprint of the title and the description.
    contentHash: v.optional(v.string()),
    // Absent = career site. "linkedin" or "mail": read in a job alert email.
    channel: v.optional(v.string()),
  })
    .index('by_source_external', ['sourceKey', 'externalId'])
    .index('by_source_active', ['sourceKey', 'active'])
    .index('by_active_score', ['active', 'totalScore'])
    .index('by_last_seen', ['lastSeenAt']),
  jobDetails: defineTable({
    jobId: v.id('jobs'),
    description: v.string(),
    updatedAt: v.number(),
  }).index('by_job', ['jobId']),
  crawlRuns: defineTable({
    sourceKey: v.string(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    status: v.string(),
    discovered: v.number(),
    relevant: v.number(),
    error: v.optional(v.string()),
  })
    .index('by_started_at', ['startedAt'])
    .index('by_source_started', ['sourceKey', 'startedAt']),
  radarSettings: defineTable({
    key: v.string(),
    frequency: v.string(),
    weekday: v.number(),
    hour: v.number(),
    recipient: v.string(),
    profiles: v.optional(
      v.array(
        v.object({
          id: v.string(),
          name: v.string(),
          email: v.string(),
          emails: v.optional(v.array(v.string())),
          enabled: v.boolean(),
          frequency: v.string(),
          weekday: v.number(),
          hour: v.number(),
          contractTypes: v.array(v.string()),
          targetKeywords: v.array(v.string()),
          excludedKeywords: v.optional(v.array(v.string())),
          techRoles: v.optional(v.string()),
          marketFocus: v.optional(v.string()),
          // The person who applies with this profile (one of `emails`).
          ownerEmail: v.optional(v.string()),
          maxExperienceYears: v.optional(v.number()),
          companyFilterMode: v.optional(v.string()),
          companies: v.optional(v.array(v.string())),
          weights: v.object({ tech: v.number(), market: v.number(), fit: v.number() }),
          // Periods the person is free for. Setting them turns the pipeline and its alerts on.
          availabilities: v.optional(v.array(availabilityValidator)),
          zones: v.optional(v.array(v.string())),
          lastScheduleKey: v.optional(v.string()),
          lastReportAt: v.optional(v.number()),
        }),
      ),
    ),
    lastScheduleKey: v.optional(v.string()),
    lastReportAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_key', ['key']),
  // One person = one email = one master CV.
  candidates: defineTable({
    email: v.string(),
    cv: v.optional(cvValidator),
    rawText: v.optional(v.string()),
    file: v.optional(
      v.object({ storageId: v.id('_storage'), name: v.string(), size: v.number(), uploadedAt: v.number() }),
    ),
    // empty | extracting | review | ready | error
    status: v.string(),
    error: v.optional(v.string()),
    extractionStartedAt: v.optional(v.number()),
    reviewedAt: v.optional(v.number()),
    // Letter library: human-validated paragraphs the model picks from.
    letterBlocks: v.optional(v.array(letterBlockValidator)),
    letterSettings: v.optional(letterSettingsValidator),
    // Answers portals often ask, filled by the extension.
    formDefaults: v.optional(formDefaultsValidator),
    updatedAt: v.number(),
  })
    .index('by_email', ['email'])
    .index('by_status', ['status']),
  // One tailored application per offer: selection, letter, PDFs.
  applications: defineTable({
    // Optional: applications added by hand (done outside the app) have no job.
    jobId: v.optional(v.id('jobs')),
    manualUrl: v.optional(v.string()),
    profileId: v.string(),
    candidateEmail: v.string(),
    jobTitle: v.string(),
    company: v.string(),
    // queued | generating | rendering | ready | error | validated
    // | sending | sending-busy | sent | archived
    status: v.string(),
    selection: v.optional(selectionValidator),
    hook: v.optional(v.string()),
    hookSource: v.optional(v.string()),
    letter: v.optional(letterValidator),
    cvFile: v.optional(v.id('_storage')),
    letterFile: v.optional(v.id('_storage')),
    durationMs: v.optional(v.number()),
    error: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    validatedAt: v.optional(v.number()),
    // Email sending (only after validation + explicit confirmation).
    recipient: v.optional(v.string()),
    emailSubject: v.optional(v.string()),
    emailBody: v.optional(v.string()),
    sendRequestedAt: v.optional(v.number()),
    sentAt: v.optional(v.number()),
    sentFrom: v.optional(v.string()),
    // "email" or "portail" (submitted on the company's site, detected by the extension)
    sentVia: v.optional(v.string()),
    messageId: v.optional(v.string()),
    sendError: v.optional(v.string()),
    // Follow-up after sending: envoyee | accuse | test | entretien | offre | refus | abandon
    outcome: v.optional(v.string()),
    outcomeAt: v.optional(v.number()),
    followUpAt: v.optional(v.number()),
    notes: v.optional(v.string()),
    events: v.optional(
      v.array(
        v.object({
          at: v.number(),
          type: v.string(),
          source: v.string(),
          subject: v.optional(v.string()),
          from: v.optional(v.string()),
          snippet: v.optional(v.string()),
        }),
      ),
    ),
    // Tracking shared with the Mac (convex/pipeline.ts).
    clientId: v.optional(v.string()),
    // offre (default) | spontanee | linkedin
    kind: v.optional(v.string()),
    // Before sending: a_preparer | prete | en_brouillon
    stage: v.optional(v.string()),
    contactName: v.optional(v.string()),
    contactUrl: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    // When the status / the other fields were last decided, to refuse older values.
    statusAt: v.optional(v.number()),
    detailsAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_status', ['status'])
    .index('by_job', ['jobId'])
    .index('by_client', ['clientId'])
    .index('by_profile_updated', ['profileId', 'updatedAt'])
    .index('by_updated', ['updatedAt']),
  // One relevant offer for one profile, sorted at write time: the feed only reads these small rows.
  matches: defineTable({
    profileId: v.string(),
    jobId: v.id('jobs'),
    sourceKey: v.string(),
    company: v.string(),
    title: v.string(),
    contractKind: v.string(),
    location: v.string(),
    url: v.string(),
    channel: v.string(),
    sourceName: v.string(),
    firstSeenAt: v.number(),
    publishedAt: v.optional(v.number()),
    active: v.boolean(),
    relevant: v.boolean(),
    priority: v.string(),
    // Final score: Claude's if there is one, else the rules'.
    score: v.number(),
    ruleScore: v.optional(v.number()),
    // What Claude said of the offer whose fingerprint was `hash`.
    review: v.optional(
      v.object({
        score: v.number(),
        reason: v.string(),
        at: v.number(),
        hash: v.string(),
        // Dates proved by a quote of the ad, for the availabilities of that day.
        datesFit: v.optional(v.string()),
        datesQuote: v.optional(v.string()),
        // What the rules said of the dates.
        fitBefore: v.optional(v.string()),
        availabilities: v.optional(v.string()),
      }),
    ),
    // Current fingerprint of the offer.
    hash: v.optional(v.string()),
    // Place in the queue of reviews. Absent: nothing to review.
    reviewRank: v.optional(v.number()),
    keywords: v.array(v.string()),
    fit: v.string(),
    fitReason: v.string(),
    startLabel: v.optional(v.string()),
    durationLabel: v.optional(v.string()),
    // nouveau | garde | ecarte
    triage: v.string(),
    triagedAt: v.optional(v.number()),
    // a_trier | gardees | ecartees | hors_dates | aucune
    view: v.string(),
    // Best score first, then dates that fit, then the most recent.
    rank: v.number(),
    // In a preferred area: alerts at once. The others wait for the hourly list.
    nearby: v.optional(v.boolean()),
    // Waiting for an alert: collecte (run not finished) | avis (of Claude) | groupe | resume
    pending: v.optional(v.string()),
    // `avis` only: rings at the latest then.
    waitUntil: v.optional(v.number()),
    // Already there when reviews or these criteria began: a better score is not news.
    known: v.optional(v.boolean()),
    // Set once: an offer never triggers two alerts.
    alertedAt: v.optional(v.number()),
  })
    .index('by_profile_job', ['profileId', 'jobId'])
    .index('by_job', ['jobId'])
    .index('by_view', ['profileId', 'view', 'rank'])
    .index('by_review', ['profileId', 'reviewRank', 'ruleScore'])
    .index('by_pending', ['pending', 'sourceKey']),
  // Counters and activation of the pipeline, per profile.
  pipelineStates: defineTable({
    profileId: v.string(),
    counts: v.object({ a_trier: v.number(), gardees: v.number(), ecartees: v.number(), hors_dates: v.number() }),
    // Offers in the queue of reviews.
    toReview: v.optional(v.number()),
    // Fingerprint of the criteria the rows were computed with.
    criteria: v.string(),
    // First full sort finished: alerts start from there.
    activatedAt: v.optional(v.number()),
    rebuildId: v.optional(v.number()),
    // Sort in progress: where it is, and since when. Lets it resume after a failed step.
    rebuildCursor: v.optional(v.union(v.string(), v.null())),
    rebuildStepAt: v.optional(v.number()),
  }).index('by_profile', ['profileId']),
  // Health and pace of each source.
  sourceStates: defineTable({
    key: v.string(),
    lastAttemptAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    nextAttemptAt: v.optional(v.number()),
    // Offers returned by the last successful run, and the last run that returned some.
    lastCount: v.optional(v.number()),
    usualCount: v.optional(v.number()),
    failingSince: v.optional(v.number()),
    zeroSince: v.optional(v.number()),
    errors: v.optional(v.number()),
    error: v.optional(v.string()),
    // Known problem: suspendue (until a date) | bloquee
    declared: v.optional(v.string()),
    until: v.optional(v.number()),
    note: v.optional(v.string()),
    // Back after a long silence: its offers wait for one summary.
    summaryAt: v.optional(v.number()),
  })
    .index('by_key', ['key'])
    .index('by_summary', ['summaryAt']),
  alerts: defineTable({
    at: v.number(),
    // offre | groupe | resume | sante | reponse | prete | preparation_erreur
    kind: v.string(),
    title: v.string(),
    body: v.string(),
    jobIds: v.array(v.id('jobs')),
    url: v.optional(v.string()),
    // What goes through ntfy, a third party: never anything personal.
    phone: v.object({
      title: v.string(),
      body: v.string(),
      url: v.optional(v.string()),
      urgent: v.boolean(),
      links: v.array(v.object({ label: v.string(), url: v.string() })),
    }),
    // a_envoyer | envoyee | sans_telephone | abandonnee
    push: v.string(),
    pushAt: v.number(),
    attempts: v.number(),
    replies: v.optional(v.number()),
    // One offer that does not fit the dates, but too good to miss.
    outOfDates: v.optional(v.boolean()),
    // Alert about one offer: whose page the phone opens.
    profileId: v.optional(v.string()),
  })
    .index('by_at', ['at'])
    .index('by_kind_at', ['kind', 'at'])
    .index('by_push', ['push', 'pushAt']),
  // Link to one offer, sent to the phone. Only the fingerprint of its token is kept here.
  phoneLinks: defineTable({
    hash: v.string(),
    profileId: v.string(),
    jobId: v.id('jobs'),
    expiresAt: v.number(),
  })
    .index('by_hash', ['hash'])
    .index('by_expires', ['expiresAt']),
  // CV and letter asked from the phone, done by the Mac.
  preparations: defineTable({
    profileId: v.string(),
    jobId: v.id('jobs'),
    // demandee | en_cours | prete | erreur | annulee
    status: v.string(),
    requestedAt: v.number(),
    // Last change of status or message.
    at: v.number(),
    message: v.optional(v.string()),
  })
    .index('by_offer', ['profileId', 'jobId', 'requestedAt'])
    .index('by_status', ['profileId', 'status', 'at'])
    .index('by_requested', ['profileId', 'requestedAt']),
  // Last sign of life of the companion on the Mac.
  macState: defineTable({ profileId: v.string(), seenAt: v.number() }).index('by_profile', ['profileId']),
  // Reviews done today (Paris time), per profile.
  reviewDays: defineTable({ profileId: v.string(), day: v.string(), done: v.number() }).index('by_profile', ['profileId']),
  // Thresholds and quiet hours, per profile. Absent: see DEFAULT_ALERTS.
  alertSettings: defineTable({
    profileId: v.string(),
    minScore: v.number(),
    outOfDatesEnabled: v.boolean(),
    outOfDatesMinScore: v.number(),
    quietStart: v.string(),
    quietEnd: v.string(),
    phoneEnabled: v.boolean(),
    reviewEnabled: v.optional(v.boolean()),
    // Threshold of the offers Claude has not read.
    unreviewedMinScore: v.optional(v.number()),
    // Last time a threshold went down: offers stored before that day are not news.
    loweredAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_profile', ['profileId']),
  // Last hourly digest and last health alert.
  alertState: defineTable({
    key: v.string(),
    lastDigestAt: v.optional(v.number()),
    lastHealthDay: v.optional(v.string()),
    // Said by the worker: is an ntfy topic set on this server?
    phoneConfigured: v.optional(v.boolean()),
  }).index('by_key', ['key']),
  // Inbox watcher state (read-only IMAP) and the emails it linked.
  mailState: defineTable({
    key: v.string(),
    lastUid: v.optional(v.number()),
    uidValidity: v.optional(v.number()),
    lastCheckAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    scanned: v.optional(v.number()),
  }).index('by_key', ['key']),
  mailMatches: defineTable({
    messageId: v.string(),
    applicationId: v.optional(v.id('applications')),
    receivedAt: v.number(),
    from: v.string(),
    subject: v.string(),
    snippet: v.string(),
    category: v.string(),
    applied: v.boolean(),
  })
    .index('by_message', ['messageId'])
    .index('by_received', ['receivedAt']),
  migrations: defineTable({
    name: v.string(),
    status: v.string(),
    processed: v.number(),
    cursor: v.optional(v.string()),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    error: v.optional(v.string()),
  }).index('by_name', ['name']),
  workflows: defineTable({
    key: v.string(),
    name: v.string(),
    nodes: v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        description: v.string(),
        kind: v.string(),
        status: v.string(),
        mode: v.string(),
        x: v.number(),
        y: v.number(),
      }),
    ),
    edges: v.array(
      v.object({
        id: v.string(),
        from: v.string(),
        to: v.string(),
        status: v.string(),
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_key', ['key']),
  workflowRuns: defineTable({
    workflowId: v.id('workflows'),
    jobId: v.id('jobs'),
    jobTitle: v.string(),
    status: v.string(),
    currentNodeId: v.optional(v.string()),
    steps: v.array(
      v.object({
        nodeId: v.string(),
        status: v.string(),
        output: v.optional(v.string()),
        updatedAt: v.number(),
      }),
    ),
    startedAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_workflow_updated', ['workflowId', 'updatedAt'])
    .index('by_status_updated', ['status', 'updatedAt']),
  scanRequests: defineTable({
    status: v.string(),
    requestedAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    totalSources: v.number(),
    completedSources: v.number(),
    currentSource: v.optional(v.string()),
    currentPhase: v.optional(v.string()),
    profileId: v.optional(v.string()),
    profileName: v.optional(v.string()),
    sendReport: v.optional(v.boolean()),
    trigger: v.optional(v.string()),
    error: v.optional(v.string()),
  })
    .index('by_requested', ['requestedAt'])
    .index('by_status_requested', ['status', 'requestedAt']),
  scanEvents: defineTable({
    requestId: v.id('scanRequests'),
    at: v.number(),
    sourceKey: v.optional(v.string()),
    sourceName: v.optional(v.string()),
    status: v.string(),
    message: v.string(),
  }).index('by_request_at', ['requestId', 'at']),
  // Emails to put in the drafts folder of the person's mailbox. Never sent.
  drafts: defineTable({
    clientId: v.string(),
    trackingClientId: v.string(),
    to: v.string(),
    subject: v.string(),
    // Emptied, with the files, once the draft is in the mailbox.
    body: v.string(),
    attachments: v.array(v.object({ storageId: v.id('_storage'), filename: v.string() })),
    // en_attente | pret | erreur
    status: v.string(),
    error: v.optional(v.string()),
    openUrl: v.optional(v.string()),
    attempts: v.number(),
    // Next attempt. Absent when there is nothing left to do.
    nextAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_client', ['clientId'])
    .index('by_next', ['nextAt'])
    .index('by_status_created', ['status', 'createdAt']),
  systemStatus: defineTable({
    key: v.string(),
    workerSeenAt: v.number(),
    ollamaStatus: v.string(),
    ollamaModel: v.optional(v.string()),
    // SMTP sender address (not a secret) so the UI can check who sends.
    mailFrom: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_key', ['key']),
})
