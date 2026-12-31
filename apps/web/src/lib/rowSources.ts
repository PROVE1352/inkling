import type { BasisDTO } from '@inkling/shared'

type Source = BasisDTO['sources'][number]

/** One line per page: a row and its sections may name the same one, and it changed when it did for any of them. Changed pages first. */
export function oneEach(sources: readonly Source[]): Source[] {
  const by = new Map<string, Source>()
  for (const s of sources) {
    const old = by.get(s.id)
    if (!old || (s.changed && (!old.changed || (s.changedAt ?? '') > (old.changedAt ?? '')))) by.set(s.id, s)
  }
  const all = [...by.values()]
  return [...all.filter((s) => s.changed), ...all.filter((s) => !s.changed)]
}
