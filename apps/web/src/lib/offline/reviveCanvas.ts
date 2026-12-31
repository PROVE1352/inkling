// Two versions of a canvas made one, card by card (docs/adr/3145-*, 3146-*): what revive.ts does for the paragraphs of a page.
// Pure Yjs. Used for edits that waited on the device while somebody else worked on the canvas, and for recovery items.
//
// A card is one value under its id, so a plain merge keeps one of two and drops the other whole. Here the parts of a card are
// compared with what it was before this person's edits (`base`, kept by pageCopy.ts): a part only one side changed is taken
// from there. Words both changed are a question; place, size and colour both changed stay as they are on the page.
import * as Y from 'yjs'
import type { Choice, Clash } from './revive'

type Entry = { id: Y.ID; deleted: boolean; origin: Y.ID | null; left: Entry | null; content: { getContent: () => unknown[] } }
export type Card = Record<string, unknown> & { id?: string; x: number; y: number; text?: string; name?: string; url?: string; pageId?: string }
type Line = Record<string, unknown> & { fromNode: string; toNode: string }

export const CARDS = 'cnodes'
const LINES = 'cedges'
/** What cards and lines were before the edits that wait here, by `baseKey`. null: not there. undefined: nothing waits any more. */
export type Base = Map<string, unknown>
export const baseKey = (map: string, id: string) => `${map}\0${id}`

/** Whether a document is a canvas: known by what it holds, a recovery item does not say. */
export const isCanvas = (doc: Y.Doc): boolean => doc.share.has(CARDS) || doc.share.has(LINES)

/** The cards and lines a transaction changed, and what they were. Only in `afterTransaction`: Yjs forgets it next. */
export function changedIn(tr: Y.Transaction): [key: string, was: unknown, added: boolean][] {
  const out: [string, unknown, boolean][] = []
  for (const name of [CARDS, LINES]) {
    const map = tr.doc.share.get(name) as Y.Map<unknown> | undefined
    const keys = map && tr.changed.get(map as never)
    if (!keys) continue
    new Y.YMapEvent(map, tr, keys as Set<string>).changes.keys.forEach((c, id) => out.push([baseKey(name, id), c.oldValue ?? null, c.action === 'add']))
  }
  return out
}

/** What Yjs holds for a key: the last entry, also when it is deleted. `left`: the ones it stands over. */
export const entryOf = <T,>(map: Y.Map<T>, key: string) => (map as unknown as { _map: Map<string, Entry> })._map.get(key)
export const same = (a: unknown, b: unknown): boolean =>
  a === b ||
  (!!a && !!b && typeof a === 'object' && typeof b === 'object' && [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same((a as Card)[k], (b as Card)[k])))
const wordsOf = (c: Card) => c.text ?? c.name ?? c.url ?? ''
const WORDS = ['text', 'name', 'url', 'pageId']
export const PARTS = [['x', 'y'], ['width', 'height'], ['color'], WORDS]
export const pick = (c: Card, part: string[]) => Object.fromEntries(part.map((k) => [k, c[k]]))
export const sameWords = (a: Card, b: Card) => same(pick(a, WORDS), pick(b, WORDS))
export function take(to: Card, from: Card, part: string[]): void {
  for (const k of part) if (from[k] === undefined) delete to[k]
  else to[k] = from[k]
}
/** beside the page's own when both stay, and there only once however often it is pressed */
const BESIDE = 24
const bothId = (id: string) => `${id}-k`

/** Words both sides changed. `mine`: the card with all that is not in question already settled; `current` null: it was deleted. */
export type Ask = { id: string; mine: Card; current: Card | null; was: Card | null | undefined }
/** What the cards and lines this person changed are to be (null: not there). */
export type Plan = { cards: Map<string, Card | null>; lines: Map<string, Line | null>; asks: Ask[] }

/** `kept` holds this person's edits, `page` is the canvas without them. */
export function planCanvas(page: Y.Doc, kept: Y.Doc, clients: ReadonlySet<number>, base: Base = new Map()): Plan {
  const there = Y.decodeStateVector(Y.encodeStateVector(page))
  const here = Y.decodeStateVector(Y.encodeStateVector(kept))
  const knows = (sv: Map<number, number>, e: Entry) => e.id.clock < (sv.get(e.id.client) ?? 0)
  /** what I changed and the page does not have: mine, the page's, what it was, and whether the page's is news to me */
  const changed = <T,>(name: string): { id: string; mine: T | null; theirs: T | null; was: T | null | undefined; news: boolean }[] => {
    const a = kept.getMap(name)
    const b = page.getMap(name)
    const ids = new Set<string>()
    for (const [k, was] of base) if (was !== undefined && k.startsWith(`${name}\0`)) ids.add(k.slice(name.length + 1))
    for (const id of a.keys()) if (clients.has(entryOf(a, id)!.id.client)) ids.add(id)
    return [...ids].flatMap((id) => {
      const mine = a.has(id) ? entryOf(a, id)! : null
      if (mine && knows(there, mine)) return []
      const entry = entryOf(b, id)
      const theirs = b.has(id) ? (b.get(id) as T) : null
      if (!mine && theirs === null) return []
      return [{ id, mine: mine ? (a.get(id) as T) : null, theirs, was: base.get(baseKey(name, id)) as T | null | undefined, news: !!entry && (entry.deleted || !knows(here, entry)) }]
    })
  }

  const cards = new Map<string, Card | null>()
  const asks: Ask[] = []
  for (const { id, mine, theirs, was, news } of changed<Card>(CARDS)) {
    if (!news) cards.set(id, mine)
    else if (!mine) cards.set(id, was && sameWords(theirs!, was) ? null : theirs)
    else if (!theirs) {
      // deleted there. Made again here (an undo), it is a new one; with new words it is a question; just moved, it is gone
      cards.set(id, was === null ? mine : null)
      if (was !== null && !(was && sameWords(mine, was))) asks.push({ id, mine, current: null, was })
    } else {
      const out = { ...theirs }
      let ask = false
      for (const part of PARTS) {
        const [m, t, w] = [mine, theirs, was].map((c) => c && pick(c, part))
        if (same(m, t) || (w && same(w, m))) continue
        if (w && same(w, t)) take(out, mine, part)
        else if (part === WORDS) ask = true
      }
      cards.set(id, out)
      if (ask) {
        const question = { ...out }
        take(question, mine, WORDS)
        asks.push({ id, mine: question, current: theirs, was })
      }
    }
  }
  const lines = new Map<string, Line | null>()
  for (const { id, mine, theirs, was, news } of changed<Line>(LINES)) lines.set(id, !news || (was && same(was, theirs)) || was === null ? mine : theirs)
  return { cards, lines, asks }
}

/** Puts a plan into a canvas; how many cards and lines that changed. A line needs both of its cards. */
export function applyPlan(doc: Y.Doc, plan: Plan): number {
  let changes = 0
  const put = (map: Y.Map<unknown>, id: string, value: object | null) => {
    if (value ? same(map.get(id), value) : !map.has(id)) return
    if (value) map.set(id, value)
    else map.delete(id)
    changes++
  }
  doc.transact(() => {
    const cards = doc.getMap(CARDS)
    const lines = doc.getMap(LINES)
    const whole = (l: Line) => cards.has(l.fromNode) && cards.has(l.toNode)
    for (const [id, card] of plan.cards) put(cards, id, card)
    for (const [id, line] of plan.lines) put(lines, id, line && whole(line) ? line : null)
    for (const [id, l] of [...lines.entries()] as [string, Line][]) if (!whole(l) && (plan.cards.has(l.fromNode) || plan.cards.has(l.toNode))) put(lines, id, null)
  })
  return changes
}

/** The page's card stays and mine goes next to it. */
function beside(plan: Plan, { id, mine, current }: Ask): void {
  if (current) plan.cards.set(bothId(id), { ...mine, id: bothId(id), x: mine.x + BESIDE, y: mine.y + BESIDE })
  else plan.cards.set(id, mine)
}

export function reviveCanvas(page: Y.Doc, kept: Y.Doc, clients: ReadonlySet<number>, choose: ReadonlyMap<string, Choice> = new Map(), base?: Base): { added: number; clashes: Clash[] } {
  const plan = planCanvas(page, kept, clients, base)
  const clashes: Clash[] = []
  for (const ask of plan.asks) {
    const choice = choose.get(ask.id)
    if (!choice) clashes.push({ id: ask.id, mine: wordsOf(ask.mine), current: ask.current && wordsOf(ask.current) })
    else if (choice === 'mine') plan.cards.set(ask.id, ask.mine)
    else if (choice === 'both' && !(ask.current && page.getMap(CARDS).has(bothId(ask.id)))) beside(plan, ask)
  }
  return { added: applyPlan(page, plan), clashes }
}

/** The questions of a plan as a small canvas of their own, for a recovery item. The same questions give the same bytes. */
function questions(asks: Ask[], page: Y.Doc): { state: Uint8Array; localClients: number[]; base: Base } {
  const doc = new Y.Doc()
  const taken = Y.decodeStateVector(Y.encodeStateVector(page))
  doc.clientID = 1
  while (taken.has(doc.clientID)) doc.clientID++
  const base: Base = new Map()
  doc.transact(() => {
    for (const { id, mine, current, was } of asks) {
      doc.getMap(CARDS).set(id, mine)
      if (!was) continue
      const before = current ? { ...mine } : was
      if (current) take(before, was, WORDS)
      base.set(baseKey(CARDS, id), before)
    }
  })
  return { state: Y.encodeStateAsUpdate(doc), localClients: [doc.clientID], base }
}

/** Origin of the changes `rebase` makes. */
export const REBASE_ORIGIN = Symbol('offline-rebase')

/**
 * Before edits that waited here go to a server where others may have worked (docs/adr/3146-*): takes the server's canvas in
 * and writes the changed cards as they are to be, on top of both sides, so that the merge that follows has nothing to choose.
 * Does nothing where a plain merge gives the same. `keep` puts questions into the recovery list; if it cannot, both cards stay.
 */
export async function rebase(opts: {
  doc: Y.Doc
  /** the server's document */
  state: Uint8Array
  copy: { localClients: () => Set<number>; base: () => Base; setBase: (b: Base) => void }
  keep: (item: { state: Uint8Array; localClients: number[]; base: Base }) => Promise<boolean>
}): Promise<void> {
  const { doc, copy } = opts
  const page = new Y.Doc()
  Y.applyUpdate(page, opts.state)
  let plan = planCanvas(page, doc, copy.localClients(), copy.base())
  let kept = true
  for (let asked = ''; plan.asks.length && asked !== JSON.stringify(plan.asks); plan = planCanvas(page, doc, copy.localClients(), copy.base())) {
    asked = JSON.stringify(plan.asks)
    kept = await opts.keep(questions(plan.asks, page))
  }
  // from here to the end nothing waits: the plan is about the document as it is now
  if (!kept) for (const ask of plan.asks) beside(plan, ask)
  const plain = new Y.Doc()
  Y.applyUpdate(plain, Y.encodeStateAsUpdate(doc))
  Y.applyUpdate(plain, opts.state)
  if (applyPlan(plain, plan) === 0) return
  const next: Base = new Map([...copy.base().keys()].map((k) => [k, undefined]))
  for (const [name, wants] of [[CARDS, plan.cards], [LINES, plan.lines]] as const) {
    for (const [id, want] of wants) {
      const was = page.getMap(name).get(id) ?? null
      if (!same(want, was)) next.set(baseKey(name, id), was)
    }
  }
  copy.setBase(next)
  doc.transact((tr) => {
    Y.applyUpdate(doc, opts.state)
    // Yjs took it for somebody else's now, and would give the document another client id for what is written here
    tr.local = true
    applyPlan(doc, plan)
  }, REBASE_ORIGIN)
}

/** The cards of a kept canvas as text, to read and copy. */
export const cardsOf = (doc: Y.Doc): { id: string; text: string }[] =>
  [...(doc.getMap(CARDS) as Y.Map<Card>).entries()].map(([id, c]) => ({ id, text: wordsOf(c) })).filter((c) => c.text)
