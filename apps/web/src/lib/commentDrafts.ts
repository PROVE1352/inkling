// Comments being written, kept in this tab until they are sent or given up (docs/adr/2651-*): closing the
// box, a poll that redraws the list, another page or a reload do not lose the text. One draft per person and
// place, so the reply begun in the Threads view is there in the page's panel too. Not localStorage: a draft
// belongs to the tab it is written in, and it goes when that tab closes or the person logs out.

export interface CommentDraft {
  text: string
  /** user id → name, agent connection → label: who was picked from the @ list */
  mentions: [string, string][]
  agents: [string, string][]
}

const KEY = 'inkling:comment-drafts'
const MAX = 30

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function store(): Store | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function readAll(s: Store | null): Record<string, CommentDraft> {
  try {
    const v: unknown = JSON.parse(s?.getItem(KEY) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, CommentDraft>) : {}
  } catch {
    return {}
  }
}

const pairs = (v: unknown): [string, string][] =>
  Array.isArray(v) ? v.filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') : []

export function loadCommentDraft(key: string, s: Store | null = store()): CommentDraft | null {
  const all = readAll(s)
  const d = Object.hasOwn(all, key) ? all[key] : null
  return d && typeof d.text === 'string' && d.text ? { text: d.text, mentions: pairs(d.mentions), agents: pairs(d.agents) } : null
}

/** Null or an empty text removes the draft. */
export function saveCommentDraft(key: string, draft: CommentDraft | null, s: Store | null = store()): void {
  if (!s) return
  const all = readAll(s)
  const had = Object.hasOwn(all, key)
  delete all[key]
  if (draft?.text) {
    // the newest is last: the oldest go first when there are too many
    all[key] = draft
    for (const k of Object.keys(all).slice(0, -MAX)) delete all[k]
  } else if (!had) return
  try {
    if (Object.keys(all).length === 0) s.removeItem(KEY)
    else s.setItem(KEY, JSON.stringify(all))
  } catch {
    // storage full or off: the text is still in the box
  }
}

export function clearCommentDrafts(s: Store | null = store()): void {
  try {
    s?.removeItem(KEY)
  } catch {
    // ignore
  }
}
