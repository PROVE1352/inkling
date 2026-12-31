import { useSyncExternalStore } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SaveSettingsInput, ServerSettingDTO, ServerSettingsDTO, ServerUsageDTO, ServiceDTO, ServiceTestDTO, ServiceTestResult, SettingChangeInput, SettingChangesDTO, SettingEffectDTO, SettingService } from '@inkling/shared'
import { ApiError, api, qk } from '../../../api'

// The settings of the server (docs/adr/3210-*): what the server says, and what was changed here and not saved yet. The
// unsaved ones outlive the section and the window, so nothing typed is lost by looking at something else.

const KEY = ['admin', 'settings'] as const

export const useServerSettings = (enabled = true) =>
  useQuery({ queryKey: KEY, queryFn: () => api<ServerSettingsDTO>('/api/admin/settings'), enabled, staleTime: 10_000, refetchInterval: (q) => (q.state.data?.services.some((s) => s.test?.state === 'waiting') ? 3000 : false) })

export const useServerUsage = () =>
  useQuery({ queryKey: [...KEY, 'usage'], queryFn: () => api<ServerUsageDTO>('/api/admin/settings/usage'), staleTime: 60_000, retry: false })

/** The value as typed: `null` = back to the default. `bad`: typed, but not a value it can have. */
export type Draft = { value: string | null; rev: number; bad?: boolean }

let drafts: Readonly<Record<string, Draft>> = {}
const listeners = new Set<() => void>()
function put(next: Readonly<Record<string, Draft>>) {
  const had = Object.keys(drafts).length > 0
  const has = Object.keys(next).length > 0
  drafts = next
  if (has && !had) window.addEventListener('beforeunload', stay)
  if (!has && had) window.removeEventListener('beforeunload', stay)
  for (const l of listeners) l()
}
const stay = (e: BeforeUnloadEvent) => e.preventDefault()

export const useDrafts = () =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => drafts,
  )

export const clearDrafts = () => put({})

/** A draft that says what the server has already is none. */
export function setDraft(s: ServerSettingDTO, value: string | null, bad = false) {
  const { [s.name]: was, ...rest } = drafts
  // a stored secret does not come here: any text is a change, and none is one while there is something to take away
  const same = !bad && !s.broken && (s.kind === 'secret' ? value === null && !s.set : (value ?? s.default) === s.value)
  put(same ? rest : { ...rest, [s.name]: { value, rev: was?.rev ?? s.rev, ...(bad ? { bad } : {}) } })
}

/** Back to what the server has. */
export function dropDraft(name: string) {
  const { [name]: _, ...rest } = drafts
  put(rest)
}

/** Somebody else saved one of these: the next save is over the value that is shown now. */
export function rebase(settings: ServerSettingDTO[]) {
  const rev = new Map(settings.filter((s) => !s.lockedBy).map((s) => [s.name, s.rev]))
  put(Object.fromEntries(Object.entries(drafts).flatMap(([name, d]) => (rev.has(name) ? [[name, { ...d, rev: rev.get(name)! }]] : []))))
}

const changesOf = (d: Readonly<Record<string, Draft>>): SettingChangeInput[] => Object.entries(d).map(([name, { value, rev }]) => ({ name, value, rev }))

// ---------------------------------------------------------------------------
// Trying a service out (docs/adr/3214-*)
// ---------------------------------------------------------------------------

const isOf = (id: SettingService, s: ServerSettingDTO) => s.service === id && !s.name.endsWith('.on')
const typedOf = (id: SettingService, settings: ServerSettingDTO[], d: typeof drafts) => Object.fromEntries(settings.filter((s) => isOf(id, s) && d[s.name]).map((s) => [s.name, d[s.name]]))
const mark = (typed: Record<string, Draft>) => JSON.stringify(Object.entries(typed).map(([name, { value }]) => [name, value]))
/** What stood in the fields when the last test of each service was started. */
const triedWith = new Map<SettingService, { test: string; mark: string }>()

/** The last test, if it was one of the values that stand here now, saved or not; and whether they may be turned on. */
export function useTried(service: ServiceDTO, settings: ServerSettingDTO[]): { test: ServiceTestDTO | null; ready: boolean } {
  const typed = typedOf(service.id, settings, useDrafts())
  const none = Object.keys(typed).length === 0
  const mine = triedWith.get(service.id)
  const same = !!service.test && (mine?.test === service.test.id && !(none && service.test.current) ? mine.mark === mark(typed) : none && service.test.current)
  return { test: same ? service.test : null, ready: (none && service.tested) || (same && service.test?.state === 'passed') }
}

export function useTryOut(id: SettingService, settings: ServerSettingDTO[]) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const typed = typedOf(id, settings, drafts)
      // who may come in counts in a trial sign-in, too
      const also = id === 'oidc' ? Object.fromEntries(['OIDC_ALLOWED_DOMAINS', 'OIDC_REQUIRE_MFA'].flatMap((n) => (drafts[n] ? [[n, drafts[n]]] : []))) : {}
      const r = await api<ServiceTestResult>(`/api/admin/settings/test/${id}`, { method: 'POST', body: JSON.stringify({ changes: changesOf({ ...typed, ...also }) }) })
      triedWith.set(id, { test: r.test.id, mark: mark(typed) })
      return r
    },
    onSuccess: ({ test }) => qc.setQueryData<ServerSettingsDTO>(KEY, (d) => d && { ...d, services: d.services.map((s) => (s.id === id ? { ...s, test } : s)) }),
    onError: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}

/** After any save: everything that shows a setting. */
function useAfterSave() {
  const qc = useQueryClient()
  return (next: ServerSettingsDTO) => {
    qc.setQueryData(KEY, next)
    void qc.invalidateQueries({ queryKey: qk.authMode })
    void qc.invalidateQueries({ queryKey: [...KEY, 'changes'] })
    void qc.invalidateQueries({ queryKey: ['admin', 'status'] })
  }
}

export type Proof = Pick<SaveSettingsInput, 'password' | 'code' | 'agreed'>

export function useSaveSettings() {
  const after = useAfterSave()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (proof: Proof) => {
      const sent = drafts
      return api<ServerSettingsDTO>('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ changes: changesOf(sent), ...proof }) }).then((next) => {
        after(next)
        // what was typed while it was being saved stays
        const kept = Object.entries(drafts).filter(([name, d]) => sent[name] !== d)
        put(Object.fromEntries(kept))
        if (kept.length) rebase(next.settings)
      })
    },
    onError: async (err) => {
      if (!(err instanceof ApiError) || !['SETTINGS_CHANGED', 'SETTING_LOCKED'].includes(err.code)) return
      const next = await qc.fetchQuery({ queryKey: KEY, queryFn: () => api<ServerSettingsDTO>('/api/admin/settings') })
      rebase(next.settings)
    },
  })
}

const SHORTENS = ['LIMIT_TRASH_DAYS', 'WORKSPACE_RESTORE_DAYS', 'LIMIT_VERSIONS_PER_PAGE']

/** What the smaller numbers typed here would delete, counted by the server. */
export function useSettingEffect(): SettingEffectDTO | undefined {
  const changes = changesOf(Object.fromEntries(Object.entries(useDrafts()).filter(([name, d]) => SHORTENS.includes(name) && !d.bad)))
  return useQuery({
    queryKey: [...KEY, 'effect', changes],
    queryFn: () => api<SettingEffectDTO>('/api/admin/settings/effect', { method: 'POST', body: JSON.stringify({ changes }) }),
    enabled: changes.length > 0,
    staleTime: 0,
    retry: false,
  }).data
}

export const useSettingChanges = (before: number | null) =>
  useQuery({ queryKey: [...KEY, 'changes', before], queryFn: () => api<SettingChangesDTO>(`/api/admin/settings/changes${before ? `?before=${before}` : ''}`) })

export function useUndoChange() {
  const after = useAfterSave()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...proof }: Proof & { id: number }) =>
      api<ServerSettingsDTO>(`/api/admin/settings/changes/${id}/undo`, { method: 'POST', body: JSON.stringify(proof) }).then((next) => {
        after(next)
        if (Object.keys(drafts).length) rebase(next.settings)
      }),
    onError: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}
