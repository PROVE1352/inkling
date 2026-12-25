// What saving the properties would do to the cells (docs/adr/2730-*): the server plans the same change it will
// make and answers with counts and examples.
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { CollectionField, FieldChangesDTO } from '@inkling/shared'
import { api } from '../api'

/** The properties whose cells a save would touch: another type, or an option less. */
export function fieldsToCheck(before: CollectionField[], after: CollectionField[]): Pick<CollectionField, 'id' | 'type' | 'options'>[] {
  const old = new Map(before.map((f) => [f.id, f]))
  return after.flatMap((f) => {
    const o = old.get(f.id)
    if (!o) return []
    const kept = new Set((f.options ?? []).map((x) => x.id))
    const lost = o.type === f.type && (o.options ?? []).some((x) => !kept.has(x.id))
    return o.type !== f.type || lost ? [{ id: f.id, type: f.type, ...(f.options ? { options: f.options } : {}) }] : []
  })
}

/** `checking`: an answer for the list as it is now is still on its way. Without an answer (offline) nothing is said. */
export function useFieldsCheck(pageId: string, open: boolean, before: CollectionField[], after: CollectionField[]): { data?: FieldChangesDTO; checking: boolean } {
  const now = open ? JSON.stringify(fieldsToCheck(before, after)) : '[]'
  const [asked, setAsked] = useState(now)
  useEffect(() => {
    // an option name being typed asks once, a type at once enough
    const timer = setTimeout(() => setAsked(now), 200)
    return () => clearTimeout(timer)
  }, [now])
  const q = useQuery({
    queryKey: ['fieldsCheck', pageId, asked],
    queryFn: () => api<FieldChangesDTO>(`/api/pages/${pageId}/collection/fields/check`, { method: 'POST', body: `{"fields":${asked}}` }),
    enabled: open && asked !== '[]' && asked === now,
    gcTime: 0,
    retry: false,
  })
  return { data: asked === now ? q.data : undefined, checking: now !== '[]' && (asked !== now || q.isFetching) }
}
