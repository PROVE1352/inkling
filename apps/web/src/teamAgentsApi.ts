import { useEffect } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { agentPropKey, agentRefOfCell } from '@inkling/shared'
import type { AgentRulesDTO, AgentTimelineDTO, DecideRuleInput, OldSuggestionDTO, SuggestionDTO, SuggestOnlyDTO, TaskOutcome, TeamAgentsDTO, UpdateRuleInput, WorkspaceConnectionDTO } from '@inkling/shared'
import { api, ApiError, useMemberScope } from './api'
import { t } from './i18n'
import { refresh, rowsOf } from './lib/liveNotices'
import { onPageNotice } from './lib/pageNotices'
import { toast } from './lib/toast'

// Team agents (docs/adr/1860-* .. 1866-*): the members' live agent connections (mention and assignee
// pickers) and the workspace board. Kept out of api.ts like suggestionsApi.ts.

export const qkTeamAgents = {
  connections: (wsId: string) => ['agentConnections', wsId] as const,
  board: (wsId: string, since: string) => ['teamAgents', wsId, since] as const,
  old: (wsId: string) => ['teamAgents', wsId, 'old-suggestions'] as const,
  rules: (wsId: string) => ['agentRules', wsId] as const,
  timeline: (wsId: string, userId: string, client: string) => ['agentTimeline', wsId, userId, client] as const,
}

/** Live connections of the workspace's members ("Bob · Claude Code"). Members only; empty for guests. */
export function useAgentConnections(wsId: string | undefined) {
  const member = useMemberScope(wsId)
  return useQuery({
    queryKey: qkTeamAgents.connections(wsId ?? ''),
    queryFn: () => api<{ connections: WorkspaceConnectionDTO[] }>(`/api/workspaces/${wsId}/agent-connections`).then((r) => r.connections),
    enabled: !!wsId && member,
    staleTime: 60_000,
  })
}

/** Start of today in the viewer's time zone (what the board calls "today"). */
export function startOfToday(now = new Date()): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.toISOString()
}

/** The board is made of much more than the goals: it is read again for them at most this often. */
const GOALS_MS = 5_000

export function useTeamAgents(wsId: string | undefined, since: string) {
  const qc = useQueryClient()
  const member = useMemberScope(wsId)
  const board = useQuery({
    queryKey: qkTeamAgents.board(wsId ?? '', since),
    queryFn: () => api<TeamAgentsDTO>(`/api/workspaces/${wsId}/team-agents?since=${encodeURIComponent(since)}`),
    enabled: !!wsId && member,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  })
  // the goals and their little flows follow the databases they stand in (docs/adr/3183-*); everything else waits for the clock
  const databases = [...new Set(board.data?.runs?.map((r) => r.boardId))].sort().join(' ')
  useEffect(() => {
    if (!databases || !wsId) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let last = 0
    const heard = () => {
      timer ??= setTimeout(() => {
        timer = null
        last = Date.now()
        refresh(qc, qkTeamAgents.board(wsId, since))
      }, Math.max(200 + Math.random() * 300, last + GOALS_MS - Date.now()))
    }
    const off = databases.split(' ').map((id) => onPageNotice(rowsOf(id), heard))
    return () => {
      for (const f of off) f()
      if (timer) clearTimeout(timer)
    }
  }, [databases, qc, since, wsId])
  return board
}

/** What one AI of a person did here (docs/adr/3221-*), newest first, in parts. */
export function useAgentTimeline(wsId: string, userId: string, client: string) {
  const member = useMemberScope(wsId)
  return useInfiniteQuery({
    queryKey: qkTeamAgents.timeline(wsId, userId, client),
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ userId, client, tz: String(-new Date().getTimezoneOffset()), ...(pageParam ? { before: pageParam } : {}) })
      return api<AgentTimelineDTO>(`/api/workspaces/${wsId}/agent-timeline?${q}`)
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: member && !!userId && !!client,
    refetchOnWindowFocus: true,
  })
}

/** Rules learned from corrections (docs/adr/3225-*): what agents propose, and what was approved. */
export function useAgentRules(wsId: string) {
  const member = useMemberScope(wsId)
  return useQuery({ queryKey: qkTeamAgents.rules(wsId), queryFn: () => api<AgentRulesDTO>(`/api/workspaces/${wsId}/agent-rules`), enabled: !!wsId && member, refetchOnWindowFocus: true })
}

/** Both answer with the lists as they are then. After a refusal they are read again: somebody else may have decided. */
function useRuleChange<T>(wsId: string, send: (input: T) => Promise<AgentRulesDTO>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: send,
    onSuccess: (d) => qc.setQueryData(qkTeamAgents.rules(wsId), d),
    onError: (err) => {
      toast({ message: err instanceof ApiError ? err.message : t('agentRules.notSaved') })
      void qc.invalidateQueries({ queryKey: qkTeamAgents.rules(wsId) })
    },
  })
}
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) })
export const useDecideRule = (wsId: string) => useRuleChange(wsId, (d: DecideRuleInput) => api<AgentRulesDTO>(`/api/workspaces/${wsId}/agent-rules`, json('POST', d)))
export const useUpdateRule = (wsId: string) => useRuleChange(wsId, ({ id, ...d }: UpdateRuleInput & { id: string }) => api<AgentRulesDTO>(`/api/agent-rules/${id}`, json('PATCH', d)))

/** The reader has looked at a result (docs/adr/3163-*). When it does not arrive the result is new again on the next visit, which is right. */
export function markRunSeen(rowId: string): void {
  void api<void>(`/api/pages/${rowId}/run-seen`, { method: 'PUT' }).catch(() => {})
}

/** Suggestions that have waited too long (docs/adr/3140-*); read when their list is opened. */
export function useOldSuggestions(wsId: string) {
  const member = useMemberScope(wsId)
  return useQuery({
    queryKey: qkTeamAgents.old(wsId),
    queryFn: () => api<{ suggestions: OldSuggestionDTO[] }>(`/api/workspaces/${wsId}/old-suggestions`).then((r) => r.suggestions),
    enabled: !!wsId && member,
  })
}

/**
 * Rejects these suggestions one after the other, each by the route of a single one, which asks for the right to do so.
 * Answers how many it rejected; what was decided meanwhile, or may not be decided by this person any more, is passed over.
 */
export function useRejectSuggestions(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (ids: string[]) => {
      let done = 0
      for (const id of ids) {
        try {
          await api<{ suggestion: SuggestionDTO }>(`/api/suggestions/${id}/reject`, { method: 'POST', body: '{}' })
          done++
        } catch (err) {
          if (!(err instanceof ApiError) || ![403, 404, 409].includes(err.status)) throw err
        }
      }
      return done
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['teamAgents', wsId] })
      qc.invalidateQueries({ queryKey: ['pageSuggestions'] })
    },
  })
}

/** Give back a row one of the reader's own agents has claimed (docs/adr/3080-*), with a word on how it went or without (docs/adr/3220-*). */
export function useReleaseRow(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ rowId, outcome }: { rowId: string; outcome?: TaskOutcome }) =>
      api<{ released: boolean }>(`/api/pages/${rowId}/claims${outcome ? `?outcome=${outcome}` : ''}`, { method: 'DELETE' }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['teamAgents', wsId] })
      qc.invalidateQueries({ queryKey: ['collection'] })
    },
  })
}

/**
 * Lift a connection's suggest-only state for this workspace's content (docs/adr/2042-*): workspace
 * owners/admins, or the connection's owner. The answer's `suggestOnly` is still set when the flagged
 * content was in another workspace.
 */
export function useReleaseConnectionHere(wsId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (connection: string) =>
      api<{ released: number; suggestOnly: SuggestOnlyDTO | null }>(`/api/workspaces/${wsId}/agent-connections/release`, {
        method: 'POST',
        body: JSON.stringify({ connection }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['teamAgents', wsId] })
      qc.invalidateQueries({ queryKey: qkTeamAgents.connections(wsId) })
    },
  })
}

/** The suggest-only state of an agent row: the first of its live connections that is suggest-only here. */
export function suggestOnlyOf(
  connections: string[],
  states: Record<string, SuggestOnlyDTO> | undefined,
): { key: string; state: SuggestOnlyDTO } | null {
  if (!states) return null
  for (const key of connections) {
    const state = states[key]
    if (state) return { key, state }
  }
  return null
}

/** "Bob · Claude Code" — the label a chip or a cell shows for a person's connection. */
export function connectionLabel(c: Pick<WorkspaceConnectionDTO, 'userName' | 'client'>): string {
  return `${c.userName} · ${c.client}`
}

/** The live connection a person cell is assigned to (null when none, gone, or not the cell's person). */
export function cellAgent(
  props: Record<string, unknown> | undefined,
  fieldId: string,
  connections: WorkspaceConnectionDTO[] | undefined,
): WorkspaceConnectionDTO | null {
  const ref = agentRefOfCell(props, fieldId)
  if (!ref || !connections) return null
  return connections.find((c) => c.key === ref.connection && c.userId === ref.userId) ?? null
}

export { agentPropKey }
