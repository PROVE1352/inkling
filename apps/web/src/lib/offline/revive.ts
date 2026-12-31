// Puts kept edits back into the page (docs/adr/3044-*). Pure Yjs, no network.
//
// A recovery item is a whole device copy: text of the server that may since have been restored, split or
// rewritten, and what this person wrote on top. Only the second goes back. Which is which is in the
// document itself: every letter carries the client that typed it, and the item knows the clients whose
// edits were never sent. Paragraphs are compared by their block id, so doing it twice changes nothing.
import * as Y from 'yjs'
import { INLINE_IMAGE_TYPE } from '@inkling/shared'

export type Clash = {
  /** block id */
  id: string
  mine: string
  /** null: the paragraph is not on the page any more */
  current: string | null
}
export type Choice = 'mine' | 'current' | 'both'

type Box = Y.XmlElement // blockContainer: [content element, optional nested blockGroup]
type Content = { str?: string; key?: string; value?: unknown; embed?: unknown; arr?: unknown[] }
type Item = { id: { client: number; clock: number }; deleted: boolean; right: Item | null; content: Content }

const itemOf = (t: Y.XmlElement | Y.XmlText) => (t as unknown as { _item: Item | null })._item
const firstOf = (t: Y.XmlText) => (t as unknown as { _start: Item | null })._start
const idOf = (b: Box) => b.getAttribute('id') ?? ''
const isEl = (n: unknown): n is Y.XmlElement => n instanceof Y.XmlElement
const contentOf = (b: Box) => b.toArray().filter(isEl).find((e) => e.nodeName !== 'blockGroup')

function topGroup(doc: Y.Doc): Y.XmlElement | null {
  return doc.getXmlFragment('document').toArray().filter(isEl).find((e) => e.nodeName === 'blockGroup') ?? null
}

function eachBox(group: Y.XmlElement | null, visit: (b: Box, parent: Box | null, before: Box[]) => boolean | void, parent: Box | null = null): void {
  const before: Box[] = []
  for (const b of group?.toArray().filter(isEl) ?? []) {
    if (visit(b, parent, before) !== false) {
      // side by side (docs/adr/2420-*): columnList > column > blocks, without a container of its own
      const columns = b.nodeName === 'columnList'
      for (const g of b.toArray().filter(isEl)) if (columns || g.nodeName === 'blockGroup') eachBox(g, visit, columns ? null : b)
    }
    before.push(b)
  }
}

/** What this person wrote and the page never got. Letters of theirs that did arrive are the page's by now. */
type Mine = (client: number, clock: number) => boolean

/**
 * Everything in an element, for comparing: letters, formatting, links, mentions, rows and their attributes. `without`: as it
 * was before those edits.
 */
function contentIn(el: Y.XmlElement | undefined, without?: Mine): string {
  const out: string[] = []
  const say = (kind: string, v: unknown) => out.push(kind + JSON.stringify(v))
  const walk = (n: Y.XmlElement | Y.XmlText) => {
    const at = itemOf(n)?.id
    if (at && without?.(at.client, at.clock)) return
    if (isEl(n)) {
      say('<', [n.nodeName, Object.entries(n.getAttributes()).sort()])
      for (const c of n.toArray()) if (isEl(c) || c instanceof Y.XmlText) walk(c)
      return say('>', 0)
    }
    let text = ''
    const flush = () => {
      if (text) say('"', text)
      text = ''
    }
    for (let i = firstOf(n); i; i = i.right) {
      if (i.deleted) continue
      if (i.content.str !== undefined) {
        // one piece may hold letters from before and after the last sync
        text += without ? Array.from({ length: i.content.str.length }, (_, k) => (without(i.id.client, i.id.clock + k) ? '' : i.content.str![k])).join('') : i.content.str
      } else if (!without?.(i.id.client, i.id.clock)) {
        flush()
        say('*', i.content.key !== undefined ? [i.content.key, i.content.value] : (i.content.embed ?? i.content.arr ?? null))
      }
    }
    flush()
  }
  if (el) walk(el)
  return out.join('')
}

/** The text of a content element, to show and to see whether there is any. */
function textOf(el: Y.XmlElement | undefined): string {
  let out = ''
  const walk = (n: unknown) => {
    if (n instanceof Y.XmlText) {
      for (let i = firstOf(n); i; i = i.right) if (!i.deleted) out += i.content.str ?? ''
    } else if (isEl(n)) {
      if (n.nodeName === INLINE_IMAGE_TYPE) out += `[${n.getAttribute('name') || 'image'}]`
      n.toArray().forEach(walk)
    }
  }
  walk(el)
  return out
}

/** Whether any of `mine` made something in the element (typed, formatted, or the element itself). */
function touched(el: Y.XmlElement | undefined, mine: Mine): boolean {
  if (!el) return false
  const by = (i: Item | null) => !!i && mine(i.id.client, i.id.clock + Math.max(0, (i.content.str?.length ?? 1) - 1))
  if (by(itemOf(el))) return true
  return el.toArray().some((n) => {
    if (n instanceof Y.XmlText) {
      if (by(itemOf(n))) return true
      for (let i = firstOf(n); i; i = i.right) if (!i.deleted && by(i)) return true
      return false
    }
    return isEl(n) && touched(n, mine)
  })
}

const shape = (el: Y.XmlElement | undefined) => (el ? `${el.nodeName} ${JSON.stringify(Object.entries(el.getAttributes()).sort())}` : '')
const same = (a: Y.XmlElement | undefined, b: Y.XmlElement | undefined) => (a?.toString() ?? '') === (b?.toString() ?? '')

function boxesOf(doc: Y.Doc): Map<string, Box> {
  const out = new Map<string, Box>()
  eachBox(topGroup(doc), (b) => void out.set(idOf(b), b))
  return out
}

/** Puts a copy of `box` where it stood: after the nearest neighbour above that is still there, else at the end. */
function place(doc: Y.Doc, box: Box, parent: Box | null, before: Box[], id?: string): void {
  const now = boxesOf(doc)
  const copy = box.clone() as Box
  if (id) copy.setAttribute('id', id)
  for (const b of [...before].reverse()) {
    const here = now.get(idOf(b))
    const group = here?.parent
    if (here && isEl(group)) {
      group.insert(group.toArray().indexOf(here) + 1, [copy])
      return
    }
  }
  const home = parent ? now.get(idOf(parent)) : null
  if (home) {
    let group = home.toArray().filter(isEl).find((e) => e.nodeName === 'blockGroup')
    if (!group) {
      group = new Y.XmlElement('blockGroup')
      home.insert(home.length, [group])
    }
    group.insert(0, [copy])
    return
  }
  append(doc, [copy])
}

/** Adds blocks at the end of the page, in front of the empty last line if that is all there is. */
export function append(doc: Y.Doc, boxes: Box[]): void {
  let group = topGroup(doc)
  if (!group) {
    group = new Y.XmlElement('blockGroup')
    doc.getXmlFragment('document').insert(0, [group])
  }
  const last = group.length ? (group.get(group.length - 1) as Box) : null
  const blank = last && last.length === 1 && contentOf(last)?.nodeName === 'paragraph' && !contentOf(last)!.toString().replace(/<\/?paragraph[^>]*>/g, '')
  group.insert(blank ? group.length - 1 : group.length, boxes)
}

function setContent(box: Box, el: Y.XmlElement): void {
  const old = contentOf(box)
  box.insert(0, [el.clone()])
  if (old) box.delete(1, 1)
}

/**
 * Merges what `mine` wrote in `kept` into the live page and returns what both sides changed. Those are left
 * alone until `choose` says something for them.
 */
export function revive(page: Y.Doc, kept: Y.Doc, clients: ReadonlySet<number>, choose: ReadonlyMap<string, Choice> = new Map()): { added: number; clashes: Clash[] } {
  const arrived = Y.decodeStateVector(Y.encodeStateVector(page))
  const mine: Mine = (client, clock) => clients.has(client) && clock >= (arrived.get(client) ?? 0)
  let added = 0
  const clashes: Clash[] = []
  page.transact(() => {
    eachBox(topGroup(kept), (box, parent, before) => {
      const id = idOf(box)
      const el = contentOf(box)
      const here = boxesOf(page).get(id)
      const now = here && contentOf(here)
      const at = itemOf(box)?.id
      const wrote = !!at && mine(at.client, at.clock)
      if (wrote && !here) {
        // an empty line nobody wrote on is not worth a place
        if (!textOf(el) && el?.nodeName === 'paragraph' && box.length === 1) return
        place(page, box, parent, before)
        added++
        return false // with everything under it
      }
      if (box.nodeName === 'columnList') return // its paragraphs one by one
      if (!touched(el, mine) || (here && same(el, now))) return
      const theirs = textOf(now)
      // only if nothing but my edits is different: a word made bold, a link, a mention or an empty row of somebody else's is a change too
      if (here && !wrote && shape(el) === shape(now) && contentIn(el, mine) === contentIn(now)) {
        setContent(here, el!)
        added++
        return
      }
      const pick = choose.get(id)
      if (!pick) {
        clashes.push({ id, mine: textOf(el), current: here ? theirs : null })
        return
      }
      if (pick === 'current') return
      if (pick === 'mine' && here) setContent(here, el!)
      else {
        const alone = new Y.XmlElement('blockContainer')
        alone.setAttribute('id', bothId(id))
        alone.insert(0, [el!.clone() as Y.XmlElement])
        if (boxesOf(page).has(bothId(id))) return
        if (here && isEl(here.parent)) here.parent.insert(here.parent.toArray().indexOf(here) + 1, [alone])
        else place(page, detached(alone), parent, before, bothId(id))
      }
      added++
    })
  })
  return { added, clashes }
}

/** The id of the second copy when both stay: the same each time, so a repeated press adds none. */
const bothId = (id: string) => (id.endsWith('-k') ? id : `${id}-k`)

/** clone() needs an element that belongs to a document. */
function detached(box: Box): Box {
  const d = new Y.Doc()
  d.getXmlFragment('x').insert(0, [box])
  return box
}

/** Copies of the blocks of `from` that `to` does not have, for "add to another page". */
export function missingBlocks(from: Y.Doc, to: Y.Doc): Box[] {
  const there = boxesOf(to)
  return (topGroup(from)?.toArray().filter(isEl) ?? []).filter((b) => !there.has(idOf(b)) && (textOf(contentOf(b)) || b.length > 1 || contentOf(b)?.nodeName !== 'paragraph')).map((b) => b.clone() as Box)
}

export const hasBlock = (doc: Y.Doc, id: string): boolean => boxesOf(doc).has(id)

/** Whether the page's first paragraph begins with `text`. */
export function startsWith(doc: Y.Doc, text: string): boolean {
  const first = topGroup(doc)?.toArray().find(isEl)
  return !!first && textOf(contentOf(first)).startsWith(text)
}
