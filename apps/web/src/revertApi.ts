import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ActivityItemDTO, RevertResultDTO } from '@inkling/shared'
import { api, useWorkspaces } from './api'

// Reverting logged changes (docs/adr/1620-* .. 1624-*): the page's own change list for the right
// panel, and one call shape for preview (dryRun) and run, for one change, an agent's changes on a
// page, or in the workspace.

export const qkRevert = {
  pageChanges: (pageId: string) => ['pageChanges', pageId] as const,
}

export function usePageChanges(pageId: string, enabled: boolean) {
  return useQuery({
    queryKey: qkRevert.pageChanges(pageId),
    queryFn: () => api<{ items: ActivityItemDTO[]; next: string | null }>(`/api/pages/${pageId}/changes?limit=8`),
    enabled: !!pageId && enabled,
    refetchOnWindowFocus: true,
  })
}

export type RevertTarget =
  | { kind: 'change'; seq: string }
  | { kind: 'page'; pageId: string; via: string; actorId?: string | null; since: string; include?: string[] }
  | { kind: 'workspace'; wsId: string; via: string; actorId?: string | null; since: string; include?: string[] }

function request(target: RevertTarget, dryRun: boolean, expect?: string): Promise<RevertResultDTO> {
  const init = (body: object) => ({ method: 'POST', body: JSON.stringify({ ...body, dryRun, expect }) })
  if (target.kind === 'change') return api<RevertResultDTO>(`/api/changes/${target.seq}/revert`, init({}))
  const body = { via: target.via, since: target.since, ...(target.actorId ? { actorId: target.actorId } : {}), ...(target.include?.length ? { include: target.include } : {}) }
  if (target.kind === 'page') return api<RevertResultDTO>(`/api/pages/${target.pageId}/revert`, init(body))
  return api<RevertResultDTO>(`/api/workspaces/${target.wsId}/revert`, init(body))
}

/** The preview: what a revert would apply and what conflicts, nothing written. */
export function useRevertPreview(target: RevertTarget | null) {
  const same = (a: RevertTarget | null, b: RevertTarget | null) => JSON.stringify({ ...a, include: 0 }) === JSON.stringify({ ...b, include: 0 })
  return useQuery({
    queryKey: ['revertPreview', target],
    queryFn: () => request(target!, true),
    enabled: !!target,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // another choice of the same changes: the last answer stays until the new one is here
    placeholderData: (last, query) => (query && same(query.queryKey[1] as RevertTarget | null, target) ? last : undefined),
  })
}

export function useRunRevert() {
  const queryClient = useQueryClient()
  return useMutation({
    /** `expect`: the mark of the preview on the screen; when the text changed since, nothing is written and the new preview comes back. */
    mutationFn: ({ target, expect }: { target: RevertTarget; expect?: string }) => request(target, false, expect),
    onSettled: (r, _err, { target }) => {
      if (r?.changed) {
        queryClient.setQueryData(['revertPreview', target], r)
        return
      }
      void queryClient.invalidateQueries({ queryKey: ['activity'] })
      void queryClient.invalidateQueries({ queryKey: ['pageChanges'] })
      void queryClient.invalidateQueries({ queryKey: ['revertPreview'] })
    },
  })
}

/** Owners and admins may revert an agent's changes across the workspace. */
export function useCanRevertWorkspace(wsId: string): boolean {
  const { data } = useWorkspaces()
  const role = data?.find((w) => w.id === wsId)?.role
  return role === 'owner' || role === 'admin'
}
