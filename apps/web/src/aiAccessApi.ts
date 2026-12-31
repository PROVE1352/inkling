import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { AiAccessRequestDTO, AiSetPreviewDTO, PageAiAccessDTO, SetAiAccessInput, SetAiAccessResult } from '@inkling/shared'
import { api, qk } from './api'
import { toAnswer } from './lib/aiRequests'

// What AI connections may do on a page or a sidebar section (docs/adr/2760-*, 2763-*).

const accessKey = (pageId: string) => ['aiAccess', pageId] as const
const requestsKey = (wsId: string) => ['aiAccessRequests', wsId] as const

export function useAiAccess(pageId: string, enabled = true) {
  return useQuery({
    queryKey: accessKey(pageId),
    queryFn: () => api<{ access: PageAiAccessDTO }>(`/api/pages/${pageId}/ai-access`).then((r) => r.access),
    enabled,
  })
}

export type AiChoice = Pick<SetAiAccessInput, 'level' | 'format' | 'templateId'>

/** What a choice would open to AI, asked before it is applied. Always fresh: someone else may just have changed it. */
export function useAiPreview(pageId: string, target: SetAiAccessInput['target'], choice: AiChoice | null) {
  const q = new URLSearchParams(choice ? { target, level: choice.level ?? 'inherit', format: choice.format, ...(choice.templateId ? { templateId: choice.templateId } : {}) } : {}).toString()
  return useQuery({
    queryKey: ['aiAccess', pageId, 'preview', q],
    queryFn: () => api<{ preview: AiSetPreviewDTO }>(`/api/pages/${pageId}/ai-access/preview?${q}`).then((r) => r.preview),
    enabled: !!choice,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

function useRefresh(wsId: string) {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: requestsKey(wsId) })
    void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
    return qc.invalidateQueries({ queryKey: ['aiAccess'] })
  }
}

export function useSetAiAccess(wsId: string, pageId: string) {
  return useMutation({
    mutationFn: (input: Partial<SetAiAccessInput> & { level: SetAiAccessInput['level'] }) =>
      api<SetAiAccessResult>(`/api/pages/${pageId}/ai-access`, { method: 'PUT', body: JSON.stringify(input) }),
    onSettled: useRefresh(wsId),
  })
}

/** What agents asked for and a person has not answered. */
export function useAiRequests(wsId: string, enabled: boolean) {
  return useQuery({
    queryKey: requestsKey(wsId),
    queryFn: () => api<{ requests: AiAccessRequestDTO[] }>(`/api/workspaces/${wsId}/ai-access/requests`).then((r) => r.requests),
    enabled: enabled && !!wsId,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
  })
}

/**
 * The requests this person can answer, from what the sidebar has already fetched (it is mounted while it is out of
 * sight, and asks nothing for a guest): never a call of its own. `pageId`: only those about that page.
 */
export function useAiRequestsToAnswer(wsId: string, pageId?: string): AiAccessRequestDTO[] {
  return toAnswer(useAiRequests(wsId, false).data, pageId)
}

/** The same once, for a menu that is built when it opens. */
export const aiRequestsToAnswer = (qc: QueryClient, wsId: string, pageId?: string) => toAnswer(qc.getQueryData<AiAccessRequestDTO[]>(requestsKey(wsId)), pageId)

export function useDecideAiRequest(wsId: string) {
  return useMutation({
    mutationFn: ({ id, accept, seen }: { id: string; accept: boolean; seen?: string }) =>
      api(`/api/ai-access-requests/${id}/decide`, { method: 'POST', body: JSON.stringify(accept ? { accept, seen } : { accept }) }),
    onSettled: useRefresh(wsId),
  })
}
