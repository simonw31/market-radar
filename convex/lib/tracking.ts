/** Days without an answer before a follow-up is suggested. One value for the whole project. */
export const FOLLOW_UP_DAYS = 10

export const followUpFrom = (sentAt: number) => sentAt + FOLLOW_UP_DAYS * 24 * 60 * 60 * 1000

/** Before sending, then the outcomes. */
export const STAGES = ['a_preparer', 'prete', 'en_brouillon'] as const
export const OUTCOMES = ['envoyee', 'accuse', 'test', 'entretien', 'offre', 'refus', 'abandon'] as const
/** What only the recruiter can say. */
export const REPLIES = ['accuse', 'test', 'entretien', 'offre', 'refus'] as const

export const isStage = (value: string) => (STAGES as readonly string[]).includes(value)
export const isReply = (value: string) => (REPLIES as readonly string[]).includes(value)
