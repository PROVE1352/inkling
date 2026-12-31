// Two people on one card at the same moment (docs/adr/3170-*). A card is one value, so of two written apart Yjs keeps one and
// drops the other whole. Whoever wrote the dropped one puts back the parts of it that the other person did not touch: the parts
// and the comparison of docs/adr/3146-*, for tabs that have a connection. The stored form stays as it is. Pure Yjs.
import * as Y from 'yjs'
import { baseKey, CARDS, changedIn, entryOf, PARTS, pick, REBASE_ORIGIN, same, sameWords, take, type Card } from '../../lib/offline/reviveCanvas'

/** Origin of what is written here: no undo step, and drawn like somebody else's change. */
export const KEEP_ORIGIN = Symbol('inkling-canvas-keep')
/** The same for a card that is deleted again. The undo of the deletion has to find it: only the last entry of a card comes back. */
export const GONE_ORIGIN = Symbol('inkling-canvas-gone')
/** Values of a card that are remembered: about as many as somebody who types writes in half a minute. */
const SEEN = 40

type Entry = NonNullable<ReturnType<typeof entryOf>>
/** A part I wrote and nobody has replaced knowingly: the entry it is in, and the card in it. */
type Mark = { at: Y.ID; card: Card }
type Memory = {
  mine: Map<string[], Mark>
  /** what the card was before, on this screen */
  seen: Card[]
  /** I deleted it: what it was */
  gone?: Card
}

/** Whether whoever wrote `at` had `id` on the screen, or something put over it: an entry names the one it was put over. */
function saw(doc: Y.Doc, at: Y.ID | null, id: Y.ID): boolean {
  while (at) {
    const item: { id: Y.ID; origin?: Y.ID | null } = Y.getItem(doc.store, at)
    // deleted entries that one person put over each other are one item in Yjs
    if (at.client === id.client && item.id.clock <= id.clock && id.clock <= at.clock) return true
    at = item.origin ?? null
  }
  return false
}

/** The author put it over an entry that had beaten the author's one before: parts put back, not a card brought back by an undo. */
function putBack(doc: Y.Doc, entry: Entry): boolean {
  let before: Entry | undefined
  for (let e = entry.left; e; e = e.left) if (e.id.client === entry.id.client && e.id.clock < entry.id.clock && !(before && before.id.clock > e.id.clock)) before = e
  return !!before && !saw(doc, entry.origin, before.id)
}

/** Watches a canvas until the returned function is called. `mayWrite`: false while the canvas is read-only here. */
export function keepParts(doc: Y.Doc, mayWrite: () => boolean): () => void {
  const cards = doc.getMap<Card>(CARDS)
  const memory = new Map<string, Memory>()
  const prefix = baseKey(CARDS, '')

  const onChange = (tr: Y.Transaction) => {
    if (tr.origin === KEEP_ORIGIN || tr.origin === GONE_ORIGIN || !tr.changed.size) return
    /** what cards are to be, and the marks that move along */
    const writes = new Map<string, { card: Card; marks: Mark[] }>()
    const again: string[] = []
    for (const [key, was] of changedIn(tr)) {
      if (!key.startsWith(prefix)) continue
      const id = key.slice(prefix.length)
      let m = memory.get(id)
      if (!m) {
        // a card that comes from elsewhere has nothing of mine in it and replaces nothing
        if (!was && !tr.local) continue
        memory.set(id, (m = { mine: new Map(), seen: [] }))
      }
      const see = (card: unknown) => {
        if (card && m.seen.at(-1) !== card) m.seen.push(card as Card)
        if (m.seen.length > SEEN) m.seen.shift()
      }
      see(was)
      const entry = entryOf(cards, id)!
      const now = entry.deleted ? null : cards.get(id)!
      const rebased = tr.origin === REBASE_ORIGIN
      if (!now) {
        m.mine.clear()
        m.gone = tr.local && !rebased ? m.seen.at(-1) : undefined
        continue
      }
      if (tr.local && !rebased) {
        m.gone = undefined
        for (const part of PARTS) if (was && !same(pick(was as Card, part), pick(now, part))) m.mine.set(part, { at: entry.id, card: now })
        see(now)
        continue
      }
      // waited here and settled by the gate just now (docs/adr/3146-*): the server's card went by within this transaction
      if (rebased) see(entry.left?.content.getContent()[0])
      if (m.gone && !rebased && mayWrite() && sameWords(now, m.gone) && putBack(doc, entry)) {
        m.gone = now
        again.push(id)
        continue
      }
      m.gone = undefined
      const lost: Mark[] = []
      let out: Card | undefined
      for (const [part, mark] of m.mine) {
        const known = saw(doc, entry.id, mark.at)
        if (same(pick(now, part), pick(mark.card, part))) {
          // the same by itself: what is put over this one was written by somebody who had it on the screen
          if (!known) mark.at = entry.id
        } else if (rebased || known || !mayWrite() || !m.seen.some((c) => same(pick(c, part), pick(now, part)))) {
          // decided by the gate, replaced knowingly, not mine to write, or changed by both: as it is
          m.mine.delete(part)
        } else {
          take((out ??= { ...now }), mark.card, part)
          lost.push(mark)
        }
      }
      see(now)
      if (out) writes.set(id, { card: out, marks: lost })
    }
    if (again.length) doc.transact(() => again.forEach((id) => cards.delete(id)), GONE_ORIGIN)
    if (!writes.size) return
    doc.transact(() => writes.forEach(({ card }, id) => cards.set(id, card)), KEEP_ORIGIN)
    for (const [id, { card, marks }] of writes) {
      for (const mark of marks) Object.assign(mark, { at: entryOf(cards, id)!.id, card })
      memory.get(id)!.seen.push(card)
    }
  }

  doc.on('afterTransaction', onChange)
  return () => doc.off('afterTransaction', onChange)
}
