import { z } from 'zod'

// ---------------------------------------------------------------------------
// Questions of agents (docs/adr/3070-* .. 3074-*): a comment thread an agent connection starts for its
// person, with up to four answers to pick from.
// ---------------------------------------------------------------------------

export const QUESTION_OPTIONS_MAX = 4
/** Characters (code points) of one option. */
export const QUESTION_OPTION_MAX = 40
/** Questions one connection may have waiting for an answer. */
export const QUESTIONS_OPEN_MAX = 5
/** Questions one connection may ask in 24 hours. */
export const QUESTIONS_DAY_MAX = 20

export const questionOptionsSchema = z
  .array(z.string().trim().min(1).refine((s) => [...s].length <= QUESTION_OPTION_MAX, `At most ${QUESTION_OPTION_MAX} characters`))
  .min(1)
  .max(QUESTION_OPTIONS_MAX)

/** On the first comment of a thread that is a question. */
export interface QuestionDTO {
  /** Empty: asked by name, to be answered in words. */
  options: string[]
  /** Who asked: the app or token (the person is the comment's author). */
  client: string | null
  /** The comment that answered it, and the option it picked (null: in the person's own words). */
  answer: { commentId: string; option: number | null; byName: string | null } | null
  /** The reader is the person asked, or a member the question names: a reply of theirs is the answer. */
  mayAnswer: boolean
}

/** A question waiting for the reader, for the top of the Threads view. */
export interface OpenQuestionDTO {
  threadId: string
  pageId: string
  pageTitle: string
  blockId: string
  text: string
  options: string[]
  client: string | null
  /** Set when the agent of someone else asks: that person's name. */
  ofOther: string | null
  createdAt: string
}

/** GET /api/connections/questions: the caller's connections whose questions are turned off. */
export interface QuestionSettingsDTO {
  off: string[]
}

/** PUT /api/connections/questions */
export const setQuestionsSchema = z.object({
  connection: z.string().regex(/^(grant|token):[0-9a-fA-F-]{36}$/),
  on: z.boolean(),
})
