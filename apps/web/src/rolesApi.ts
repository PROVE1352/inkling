import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { CreateRoleInput, LimitChangeDTO, PageLimitDTO, RoleDTO, SetPageLimitInput, UpdateRoleInput } from '@inkling/shared'
import { api, qk } from './api'

// Roles of a workspace and the pages only some of them see (docs/adr/3012-*). Kept out of api.ts like pageAccessApi.ts.

export const qkRoles = {
  roles: (wsId: string) => ['roles', wsId] as const,
  limit: (pageId: string) => ['pageLimit', pageId] as const,
  preview: (pageId: string, input: SetPageLimitInput) => ['pageLimit', pageId, 'preview', JSON.stringify(input)] as const,
}

/** What someone sees in a workspace changed, by their hand or another's: everything read from it is read again. */
export function refreshSight(qc: QueryClient, wsId: string): void {
  qc.invalidateQueries({ queryKey: qk.pages(wsId) })
  for (const key of ['roles', 'pageLimit', 'pageAccess', 'collection', 'search', 'trash', 'graph', 'backlinks', 'share', 'wsAudit', 'sharedLinks', 'notifications', 'later']) {
    qc.invalidateQueries({ queryKey: [key] })
  }
}

export function useRoles(wsId: string, enabled = true) {
  return useQuery({
    queryKey: qkRoles.roles(wsId),
    queryFn: () => api<{ roles: RoleDTO[] }>(`/api/workspaces/${wsId}/roles`).then((r) => r.roles),
    enabled: !!wsId && enabled,
  })
}

export function useCreateRole(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateRoleInput) =>
      api<{ role: RoleDTO }>(`/api/workspaces/${wsId}/roles`, { method: 'POST', body: JSON.stringify(input) }).then((r) => r.role),
    onSuccess: (role) => qc.setQueryData<RoleDTO[]>(qkRoles.roles(wsId), (old) => [...(old ?? []), role]),
  })
}

export function useUpdateRole(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateRoleInput }) => api<{ role: RoleDTO }>(`/api/roles/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    onSuccess: () => refreshSight(qc, wsId),
  })
}

export function useDeleteRole(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<void>(`/api/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => refreshSight(qc, wsId),
  })
}

/** All the roles a member has from now on. */
export function useSetMemberRoles(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, roleIds }: { userId: string; roleIds: string[] }) =>
      api<{ roles: RoleDTO[] }>(`/api/workspaces/${wsId}/members/${userId}/roles`, { method: 'PUT', body: JSON.stringify({ roleIds }) }).then((r) => r.roles),
    onSuccess: (roles) => {
      qc.setQueryData(qkRoles.roles(wsId), roles)
      refreshSight(qc, wsId)
    },
  })
}

export function usePageLimit(pageId: string, enabled = true) {
  return useQuery({
    queryKey: qkRoles.limit(pageId),
    queryFn: () => api<{ limit: PageLimitDTO }>(`/api/pages/${pageId}/limit`).then((r) => r.limit),
    enabled: !!pageId && enabled,
    retry: false,
  })
}

export function fetchLimitChange(pageId: string, input: SetPageLimitInput): Promise<LimitChangeDTO> {
  return api<{ change: LimitChangeDTO }>(`/api/pages/${pageId}/limit/preview`, { method: 'POST', body: JSON.stringify(input) }).then((r) => r.change)
}

/** What the change would do; asked while it is being chosen. */
export function useLimitChange(pageId: string, input: SetPageLimitInput | null) {
  return useQuery({
    queryKey: qkRoles.preview(pageId, input ?? {}),
    queryFn: () => fetchLimitChange(pageId, input!),
    enabled: !!input,
    staleTime: 10_000,
    retry: false,
  })
}

export function useSetPageLimit(pageId: string, wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: SetPageLimitInput) => api<{ limit: PageLimitDTO }>(`/api/pages/${pageId}/limit`, { method: 'PUT', body: JSON.stringify(input) }).then((r) => r.limit),
    onSuccess: (limit) => {
      refreshSight(qc, wsId)
      qc.setQueryData(qkRoles.limit(pageId), limit)
    },
  })
}
