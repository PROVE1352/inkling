import { z } from 'zod'

// ---------------------------------------------------------------------------
// Reverting logged changes, one or an agent's whole run (docs/adr/1620-* .. 1624-*)
// ---------------------------------------------------------------------------

const seqSchema = z.string().regex(/^\d{1,19}$/)
/** `plan` of a preview: write only when the revert is still what that preview said (docs/adr/2936-*). */
const expectSchema = z.string().regex(/^[0-9a-f]{32}$/).optional()

/** Narrows `via` to one worker by its name, or to one task and all its workers (docs/adr/3081-*). */
const workerFilter = {
  agent: z.string().trim().min(1).max(80).optional(),
  /** Page id of the task. */
  run: z.uuid().toLowerCase().optional(),
}

/** POST /pages/:id/revert — explicit changes (`seqs`) or one agent's changes on the page in a period. */
export const revertPageSchema = z
  .object({
    seqs: z.array(seqSchema).min(1).max(200).optional(),
    /** Changes to revert although the call by `via` leaves them out (`left_out`, docs/adr/2936-*). */
    include: z.array(seqSchema).max(300).optional(),
    /** Client name of the agent (page_changes.via_client). */
    via: z.string().trim().min(1).max(100).optional(),
    /** The member whose connection made the changes (narrows `via`). */
    actorId: z.uuid().toLowerCase().optional(),
    ...workerFilter,
    since: z.iso.datetime({ offset: true }).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
    /** Preview only: what would be applied, what conflicts, nothing written. */
    dryRun: z.boolean().optional(),
    expect: expectSchema,
  })
  .strict()
  .refine((v) => !!v.seqs || !!v.via, 'give seqs, or via (an agent) with a period')
export type RevertPageInput = z.infer<typeof revertPageSchema>

/** POST /workspaces/:id/revert — one agent's changes across the workspace (owners and admins). */
export const revertWorkspaceSchema = z
  .object({
    via: z.string().trim().min(1).max(100),
    actorId: z.uuid().toLowerCase().optional(),
    ...workerFilter,
    include: z.array(seqSchema).max(300).optional(),
    since: z.iso.datetime({ offset: true }),
    until: z.iso.datetime({ offset: true }).optional(),
    dryRun: z.boolean().optional(),
    expect: expectSchema,
  })
  .strict()
export type RevertWorkspaceInput = z.infer<typeof revertWorkspaceSchema>

/** POST /changes/:seq/revert */
export const revertChangeSchema = z.object({ dryRun: z.boolean().optional(), expect: expectSchema }).strict()

/**
 * What happened (or would happen) to one logged change:
 *   applied     every hunk of its inverse went in
 *   partial     some went in; the others overlap later edits (see conflicts)
 *   conflict    nothing went in: every hunk overlaps a later edit
 *   noop        the document already looks like before the change
 *   unsupported this kind of change is not reverted here (see reason)
 *   left_out    one of many that may hold someone else's text (see caution): reverted only when chosen
 */
export type RevertOutcome = 'applied' | 'partial' | 'conflict' | 'noop' | 'unsupported' | 'left_out'

/**
 * Why a change may take someone else's text with it (docs/adr/2936-*):
 *   authors  the log does not say that all of it is its author's: written before versions kept them apart, or by several people
 *   moved    it brought text from another place of the page, and what took it away there is not reverted too
 *   maybe_moved  the same cannot be ruled out: another section changed too, and is too large for the log to have its text
 */
export type RevertCaution = 'authors' | 'moved' | 'maybe_moved'

/** One place of a revert, as light Markdown: what the page has there now, and what it will have. Either may be empty. */
export interface RevertTextDTO {
  now: string
  then: string
}

/** Why a change cannot be reverted here. */
export type RevertUnsupported = 'large' | 'page_event' | 'moved' | 'heading_only' | 'section_gone' | 'section_exists' | 'no_source' | 'too_complex'

export interface RevertConflictDTO {
  /** Light Markdown the revert wanted to bring back (empty = it wanted to remove `now`). */
  wanted: string
  /** What the section holds there now (someone changed it after this change). */
  now: string
  /**
   * overlap = a later edit touched the same blocks; no_source = the removed block cannot be rebuilt;
   * in_pieces = an older row holds a long line in pieces, and no version has it whole (docs/adr/2938-*);
   * other_half = the change moved this text inside the section, and the other end of the move stays (docs/adr/2936-*).
   */
  reason: 'overlap' | 'no_source' | 'in_pieces' | 'other_half'
}

export interface RevertChangeDTO {
  seq: string
  kind: string
  anchor: string | null
  headingPath: string
  via: string | null
  actor: string | null
  changedAt: string
  outcome: RevertOutcome
  /** Hunks applied (or that would be). */
  applied: number
  conflicts: RevertConflictDTO[]
  /** Blocks brought back from the change log's plain text (no version kept their formatting). */
  plainText: number
  /** What the revert changes; for `left_out` what it would. */
  texts: RevertTextDTO[]
  /** The texts were too long for one answer. */
  textsOmitted?: boolean
  caution?: RevertCaution
  reason?: RevertUnsupported
}

export interface RevertPageDTO {
  pageId: string
  title: string
  changes: RevertChangeDTO[]
  /** The page was written (false in a preview, or when nothing applied or it failed). */
  written: boolean
  /** The page could not be reverted at all (locked, no edit access, changed during the write). */
  error?: { code: string; message: string }
}

export interface RevertResultDTO {
  dryRun: boolean
  /** Of a preview: the mark of what it says, for `expect` of the run. */
  plan?: string
  /** Not written: the text changed since the preview that `expect` names. This is the new preview. */
  changed?: boolean
  pages: RevertPageDTO[]
  totals: { pages: number; changes: number; applied: number; partial: number; conflicts: number; unsupported: number; noop: number; leftOut: number }
  /** More changes matched than one call handles; run it again after this one. */
  truncated: boolean
}

/** Revert facts of a logged change for the history and activity lists. */
export interface ChangeRevertInfoDTO {
  /** A section change with texts: POST /changes/:seq/revert can try it. */
  revertable: boolean
  /** Someone reverted it (newest revert). */
  revertedBy: { name: string; at: string } | null
  /** It is itself the edit a revert made. */
  isRevert: boolean
}
