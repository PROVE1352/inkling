// ---------------------------------------------------------------------------
// The first screen of a workspace (docs/adr/3233-*)
// ---------------------------------------------------------------------------

/** Something that waits for the reader, on a page they see. */
export type HomeNeedDTO = { pageId: string; pageTitle: string; at: string } & (
  | { kind: 'question'; threadId: string; text: string; client: string | null; /** the AI of somebody else asks: whose */ ofOther: string | null }
  /** Open suggestions on one page the reader may decide on. */
  | { kind: 'suggestions'; count: number; /** who made them, as the page names them */ by: string[] }
  | { kind: 'mention'; threadId: string; text: string; /** null: somebody who is gone */ by: string | null }
)

/** A goal an AI is at work on, or a row one has claimed (docs/adr/3130-*, 3080-*). */
export interface HomeTaskDTO {
  /** The row to open. */
  id: string
  title: string
  client: string
  /** Absent: an AI of the reader. */
  person?: string
  /** When the goal was made, or the row claimed. */
  since: string
  /** Tasks of the goal the reader sees; 0 for a single row. */
  tasks: number
  done: number
  /** Something in it is blocked and not answered. */
  blocked: boolean
  /** Nothing in it waits for a person any more: what is blocked got its answer, and its AI has not gone on yet (docs/adr/3230-*). */
  answered?: true
  /** A question on it is not answered. */
  asks: boolean
}

/**
 * About a page in the list of pages edited last: its first line, and who edited it. Rows of one database that follow each other are one entry,
 * that of the newest (`homeKey`).
 */
export interface HomeRecentDTO {
  /** The database when the page is one of its rows, else the page. */
  key: string
  id: string
  updatedAt: string
  line: string | null
  /** Absent when it is not known, or not told to a guest. */
  by?: { kind: 'me' } | { kind: 'person' | 'ai'; name: string }
}

/** GET /workspaces/:id/home: people only. */
export interface HomeDTO {
  needs: HomeNeedDTO[]
  /** The first of them; `taskCount` is how many there are. */
  tasks: HomeTaskDTO[]
  taskCount: number
  /** Databases `tasks` is read from: a change of one is announced (docs/adr/3183-*). */
  boards: string[]
  recent: HomeRecentDTO[]
  /**
   * Only for a trial account (docs/adr/2555-*, 3260-*). `example`: pages of the example it started with are still here. `connected`: an AI of theirs
   * was connected at some time.
   */
  trial?: { example: boolean; connected: boolean }
}

/** How many entries the list of pages edited last has. */
export const HOME_RECENT = 8
