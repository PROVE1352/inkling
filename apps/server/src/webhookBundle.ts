import type { ChangeWhere } from './context/sectionLineage'

/**
 * What a page_updated delivery carries while it is being collected (docs/adr/2601-*). Pure: the rows
 * live in the outbox (webhookUpdates.ts), the text is made at delivery (webhooks.ts).
 *
 * One entry per section, keyed by its heading block, with the digest it had before the batch and the
 * one it has now: what happened to the section is the difference of the two, so a section edited ten
 * times is one entry and one that was edited back is none.
 */

/** Sections kept per batch; changes of further sections are left out (`sectionsTotal` stops there). */
export const BUNDLE_MAX_SECTIONS = 1_000
export const BUNDLE_MAX_EDITORS = 20

export interface BundleSection {
  /** Heading block id, or the anchor of a section without one. */
  k: string
  a: string
  t: string
  /** Has a heading block, so it can be linked to. */
  b: string | null
  h0: string | null
  h1: string | null
}

export interface BundleEditor {
  id: string
  via: string | null
}

export interface UpdateBundle {
  /** The hook's section when the batch was started: a batch of another section is not delivered. */
  block: string | null
  sections: BundleSection[]
  /** Everyone who edited, first edit first. */
  editors: BundleEditor[]
}

export type BundleChange = 'added' | 'modified' | 'removed'

/** A logged change of one section, as the batch takes it. */
export interface BundleInput {
  anchor: string
  where: ChangeWhere
}

/** `w` is about the section of `block`: the section itself or one under its heading. */
export function inSection(w: ChangeWhere, block: string): boolean {
  return w.b === block || w.p === block || w.up.includes(block)
}

/** Net effect on a section since the batch began; null = back where it was. */
export function sectionChange(s: BundleSection): BundleChange | null {
  if (s.h0 === s.h1) return null
  if (s.h0 === null) return 'added'
  return s.h1 === null ? 'removed' : 'modified'
}

/** Add changes and their editors to a batch (a new object; `prev` null = a new batch). */
export function mergeBundle(prev: UpdateBundle | null, block: string | null, changes: BundleInput[], editors: BundleEditor[]): UpdateBundle {
  const sections = (prev?.sections ?? []).map((s) => ({ ...s }))
  const byKey = new Map(sections.map((s) => [s.k, s]))
  for (const { anchor, where: w } of changes) {
    const k = w.b ?? anchor
    const cur = byKey.get(k) ?? (w.p ? byKey.get(w.p) : undefined)
    if (cur) {
      if (cur.k !== k) {
        byKey.delete(cur.k)
        cur.k = k
        byKey.set(k, cur)
      }
      Object.assign(cur, { a: anchor, t: w.t, b: w.b, h1: w.h1 })
    } else if (sections.length < BUNDLE_MAX_SECTIONS) {
      const s: BundleSection = { k, a: anchor, t: w.t, b: w.b, h0: w.h0, h1: w.h1 }
      sections.push(s)
      byKey.set(k, s)
    }
  }
  const people = [...(prev?.editors ?? [])]
  for (const e of editors) {
    if (people.length < BUNDLE_MAX_EDITORS && !people.some((x) => x.id === e.id && x.via === e.via)) people.push(e)
  }
  return { block, sections, editors: people }
}

/** The sections to report, in the order they were first changed. */
export function changedSections(b: UpdateBundle): (BundleSection & { change: BundleChange })[] {
  return b.sections.flatMap((s) => {
    const change = sectionChange(s)
    return change ? [{ ...s, change }] : []
  })
}
