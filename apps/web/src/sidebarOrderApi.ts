import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChildSort, PageMetaDTO, RootSortDTO, WorkspaceDTO, WorkspaceSettingsDTO } from '@inkling/shared'
import { orderPageTree } from '@inkling/shared'
import { ApiError, api, qk } from './api'
import { t } from './i18n'
import { askAboutLeft } from './lib/aiAsk'
import { cutsOpened, leftBehind, sectionPages } from './lib/aiLevel'
import { toast } from './lib/toast'

// Sidebar order (docs/adr/2590-*, 2591-*, 2592-*): pin a page for everyone, sort a parent's children by
// title, sort a section's top level by title, and the page agents' new pages go under. Dividers above a
// page's row (docs/adr/2598-*). Browser only; the
// server checks who may (people who may edit the page; members; owners and admins).

type SettingsResponse = { settings: WorkspaceSettingsDTO }

/** Writes one page's fields into the cached tree right away; the next poll brings the server's copy. */
function patchPage(qc: ReturnType<typeof useQueryClient>, wsId: string, id: string, patch: Partial<PageMetaDTO>) {
  qc.setQueryData<PageMetaDTO[]>(qk.pages(wsId), (old) => old?.map((p) => (p.id === id ? { ...p, ...patch } : p)))
}

export function usePinPage(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      api<{ page: PageMetaDTO }>(`/api/pages/${id}/pin`, { method: 'PUT', body: JSON.stringify({ pinned }) }).then((r) => r.page),
    onSuccess: (page) => patchPage(qc, wsId, page.id, { pinned: page.pinned }),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.pages(wsId) }),
  })
}

export function useChildSort(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, childSort }: { id: string; childSort: ChildSort }) =>
      api<{ page: PageMetaDTO }>(`/api/pages/${id}/child-sort`, { method: 'PUT', body: JSON.stringify({ childSort }) }).then((r) => r.page),
    onSuccess: (page) => patchPage(qc, wsId, page.id, { childSort: page.childSort }),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.pages(wsId) }),
  })
}

const putDivider = (id: string, body: Record<string, unknown>) =>
  api<{ page: PageMetaDTO }>(`/api/pages/${id}/divider`, { method: 'PUT', body: JSON.stringify(body) }).then((r) => r.page)

/** The page's list as the sidebar shows it, from the cached tree. */
function listOf(qc: ReturnType<typeof useQueryClient>, wsId: string, id: string): PageMetaDTO[] {
  const rootSort = qc.getQueryData<WorkspaceDTO[]>(qk.workspaces)?.find((w) => w.id === wsId)?.rootSort
  const pages = orderPageTree(qc.getQueryData<PageMetaDTO[]>(qk.pages(wsId)) ?? [], rootSort)
  const page = pages.find((p) => p.id === id)
  return page ? pages.filter((p) => p.parentId === page.parentId && p.scope === page.scope) : []
}

const orderFailed = (err: unknown) => toast({ message: err instanceof ApiError ? err.message : t('tree.orderFailed') })

/** A divider above the page's row, with an optional label (docs/adr/2598-*). on:false clears the label. */
export function useSetDivider(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, on, label }: { id: string; on: boolean; label?: string | null }) => putDivider(id, { on, label: label ?? null }),
    // drawn right away, so the line does not blink out between closing the label field and the answer
    onMutate: ({ id, on, label }) => {
      const cuts = on && cutsOpened(listOf(qc, wsId, id), id)
      patchPage(qc, wsId, id, { dividerBefore: on ? true : undefined, dividerLabel: on && label ? label : undefined })
      return { cuts }
    },
    onSuccess: (page, _v, ctx) => {
      patchPage(qc, wsId, page.id, { dividerBefore: page.dividerBefore, dividerLabel: page.dividerLabel })
      if (ctx.cuts) toast({ message: t('aiAccess.cutClosed'), wrap: true })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: qk.pages(wsId) }),
  })
}

/** Moves a line to another row of its list, with its name and its AI level (docs/adr/2764-*). */
export function useMoveDivider(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ from, to }: { from: PageMetaDTO; to: string }) => putDivider(to, { on: true, from: from.id }),
    onMutate: ({ from, to }) => {
      const before = from.aiSection ? sectionPages(listOf(qc, wsId, from.id), from.id) : []
      patchPage(qc, wsId, from.id, { dividerBefore: undefined, dividerLabel: undefined, aiSection: undefined })
      patchPage(qc, wsId, to, { dividerBefore: true, dividerLabel: from.dividerLabel, aiSection: from.aiSection })
      return { left: from.aiSection ? leftBehind(before, listOf(qc, wsId, to), from.aiSection) : [] }
    },
    onSuccess: (page, _v, ctx) => {
      void askAboutLeft(ctx.left, () => putDivider(page.id, { on: true, label: page.dividerLabel ?? null, openToAi: ctx.left.map((p) => p.id) })).then((opened) => {
        if (opened) void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
      })
    },
    onError: orderFailed,
    onSettled: () => qc.invalidateQueries({ queryKey: qk.pages(wsId) }),
  })
}

/** Removes a line, with an undo. Its pages keep the AI level it gave them unless a person says otherwise. */
export function useRemoveDivider(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (page: PageMetaDTO) => putDivider(page.id, { on: false }),
    onMutate: (page) => {
      const before = page.aiSection ? sectionPages(listOf(qc, wsId, page.id), page.id) : []
      patchPage(qc, wsId, page.id, { dividerBefore: undefined, dividerLabel: undefined, aiSection: undefined })
      return { left: page.aiSection ? leftBehind(before, listOf(qc, wsId, page.id), page.aiSection) : [] }
    },
    onSuccess: (_r, page, ctx) => {
      const refresh = () => void qc.invalidateQueries({ queryKey: qk.pages(wsId) })
      const undo = async () => {
        await putDivider(page.id, { on: true, label: page.dividerLabel ?? null })
        const ai = page.aiSection
        // the headings of a template were a copy that went with the line: back as the stricter "read"
        if (ai) {
          const back = ai.format === 'template' ? { level: 'read' } : ai
          await api(`/api/pages/${page.id}/ai-access`, { method: 'PUT', body: JSON.stringify({ target: 'section', ...back }) })
        }
      }
      void askAboutLeft(ctx.left, () => putDivider(page.id, { on: false, openToAi: ctx.left.map((p) => p.id) })).then((opened) => {
        if (opened) refresh()
        toast({ message: t('tree.dividerRemoved'), actionLabel: t('toast.undo'), onAction: () => void undo().catch(orderFailed).finally(refresh) })
      })
    },
    onError: orderFailed,
    onSettled: () => qc.invalidateQueries({ queryKey: qk.pages(wsId) }),
  })
}

export function useRootSort(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { section: 'shared' | 'private'; childSort: ChildSort }) =>
      api<{ rootSort: RootSortDTO }>(`/api/workspaces/${wsId}/root-sort`, { method: 'PUT', body: JSON.stringify(input) }).then((r) => r.rootSort),
    onSuccess: (rootSort) => {
      qc.setQueryData<WorkspaceDTO[]>(qk.workspaces, (old) =>
        old?.map((w) => (w.id === wsId ? { ...w, rootSort: rootSort.shared || rootSort.private ? rootSort : undefined } : w)),
      )
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.workspaces })
      qc.invalidateQueries({ queryKey: qk.pages(wsId) })
    },
  })
}

export function useSetAgentDefaultParent(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (pageId: string | null) =>
      api<SettingsResponse>(`/api/workspaces/${wsId}/settings/agent-default-parent`, { method: 'PUT', body: JSON.stringify({ pageId }) }),
    onSuccess: (data) => {
      qc.setQueryData<SettingsResponse>(['wsSettings', wsId], (prev) => (prev ? { ...prev, settings: data.settings } : prev))
      const id = data.settings.agentDefaultParent?.id
      qc.setQueryData<WorkspaceDTO[]>(qk.workspaces, (old) =>
        old?.map((w) => (w.id === wsId ? { ...w, agentDefaultParentId: id } : w)),
      )
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.workspaces })
      qc.invalidateQueries({ queryKey: ['wsAudit', wsId] })
    },
  })
}
