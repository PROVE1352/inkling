import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { RowHistoryDTO, RowUndoResultDTO } from '@inkling/shared'
import { api, qk } from '../api'

/** What was done to the rows of a database, and undoing it (docs/adr/2820-* .. 2823-*). `id`: a row or the database. */

export const qkRowHistory = (id: string) => ['rowHistory', id] as const

export function useRowHistory(id: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: qkRowHistory(id),
    queryFn: ({ pageParam }) => api<RowHistoryDTO>(`/api/pages/${id}/row-history?limit=20${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
    enabled,
    // opened to see what just happened: always asked for again
    staleTime: 0,
    gcTime: 0,
    // changes still on their way to the history: asked again until they are in it
    refetchInterval: (q) => (q.state.data?.pages[0]?.behind ? 3_000 : false),
  })
}

export interface UndoVars {
  call: string
  rowId?: string
  fields?: string[]
}

export function useUndoRows(id: string, collectionId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: UndoVars) => api<RowUndoResultDTO>(`/api/pages/${id}/row-history/undo`, { method: 'POST', body: JSON.stringify(vars) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['rowHistory'] })
      void qc.invalidateQueries({ queryKey: qk.collection(collectionId) })
      void qc.invalidateQueries({ queryKey: ['pages'] })
    },
  })
}
