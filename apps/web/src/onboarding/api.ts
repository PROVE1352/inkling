import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  FirstTaskDTO,
  OnboardingClientEvent,
  OnboardingDTO,
  OnboardingItemId,
  SamplePageResultDTO,
  UpdateOnboardingInput,
} from '@inkling/shared'
import { api, qk, useMe } from '../api'
import type { SidebarMenuId } from '@inkling/shared'
import { observeAgentConnected } from './agentNotice'
import { sidebarDefaultHidden } from './sidebarDefault'

// Onboarding state per person on the server (docs/adr/2380-*). Kept out of api.ts like sidebarApi.ts.
// Offline or unanswered: the query fails at once (networkMode 'always', no retry) and every caller
// treats a missing answer as "show nothing", so a start without the server is never blocked by it.

export const qkOnboarding = (userId: string) => ['onboarding', userId] as const

// What the last answer said, for noteOnboarding() calls from the editor (no hook there).
let latest: OnboardingDTO | null = null
let latestKey: readonly unknown[] | null = null
let client: QueryClient | null = null
const sent = new Set<string>()

/** How often the connections screen asks again while no agent has connected yet (docs/adr/2390-*). */
export const AGENT_WAIT_POLL_MS = 5_000
/** After ten minutes the person is doing something else: twice a minute. A window in the back asks nothing, and at once when it comes to the front. */
export const AGENT_WAIT_LONG_MS = 30_000
export const agentWaitMs = (waitedMs: number): number => (waitedMs < 10 * 60_000 ? AGENT_WAIT_POLL_MS : AGENT_WAIT_LONG_MS)

/**
 * The person's onboarding, or null while unknown, offline, turned off by the server or failed.
 * `waitForAgent` (the screens where an AI is connected): ask again every few seconds while the answer says no
 * agent has connected yet, so the "connected" line shows soon after the agent's first request. `'signIn'`: until an app has signed in.
 */
export function useOnboarding(opts: { waitForAgent?: boolean | 'signIn' } = {}): OnboardingDTO | null {
  const qc = useQueryClient()
  const [since] = useState(Date.now)
  const userId = useMe().data?.id ?? ''
  const key = qkOnboarding(userId)
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<OnboardingDTO>('/api/me/onboarding'),
    enabled: !!userId,
    staleTime: 30_000,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: opts.waitForAgent
      ? (query) => {
          const d = query.state.data
          const waits = !!d?.enabled && !d.agentConnected && !(opts.waitForAgent === 'signIn' && d.agentSignedIn)
          return waits ? agentWaitMs(Date.now() - since) : false
        }
      : false,
  })
  useEffect(() => {
    client = qc
    if (q.data) {
      latest = q.data
      latestKey = key
      if (q.data.enabled) observeAgentConnected(userId, q.data.agentConnected)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, qc])
  return q.data?.enabled ? q.data : null
}

/** The sidebar's default hidden menus for the signed-in person (docs/adr/2390-*; unknown or off = no agent). */
export function useSidebarDefaultHidden(): readonly SidebarMenuId[] {
  return sidebarDefaultHidden(useOnboarding()?.agentConnected)
}

/** For the sentence that hands a new AI its first task (docs/adr/3270-*). Asked once, when it is shown; without an answer the other sentence is. */
export function useFirstTask(wsId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['first-task', wsId],
    queryFn: () => api<FirstTaskDTO>(`/api/workspaces/${wsId}/first-task`),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
}

export function useUpdateOnboarding() {
  const qc = useQueryClient()
  const key = qkOnboarding(useMe().data?.id ?? '')
  return useMutation({
    networkMode: 'always',
    mutationFn: (body: UpdateOnboardingInput) =>
      api<OnboardingDTO>('/api/me/onboarding', { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: (dto) => qc.setQueryData(key, dto),
  })
}

export function useCreateSample() {
  const qc = useQueryClient()
  const userId = useMe().data?.id ?? ''
  return useMutation({
    networkMode: 'always',
    mutationFn: (workspaceId: string) =>
      api<SamplePageResultDTO>('/api/me/onboarding/sample', { method: 'POST', body: JSON.stringify({ workspaceId }) }),
    onSuccess: (r) => {
      qc.setQueryData<OnboardingDTO>(qkOnboarding(userId), (d) => (d ? { ...d, samples: { ...d.samples, [r.workspaceId]: r.pageId } } : d))
      void qc.invalidateQueries({ queryKey: qk.pages(r.workspaceId) })
      void qc.invalidateQueries({ queryKey: qkOnboarding(userId) })
    },
  })
}

/** Whether the open checklist still waits for this item (so a browser event is worth sending). */
export function wantsItem(dto: OnboardingDTO | null, id: OnboardingItemId): boolean {
  return !!dto?.enabled && !dto.checklist.dismissed && dto.checklist.items.some((i) => i.id === id && !i.done)
}

/**
 * Record something only the browser sees (slash menu opened, link inserted from the [[ menu, someone
 * else's page opened, app installed; the AI agent item is the server's, docs/adr/2390-*). Cheap enough for a keystroke handler:
 * nothing is sent unless the open checklist still waits for that item, and each event at most once
 * per page load.
 */
export function noteOnboarding(event: OnboardingClientEvent): void {
  if (sent.has(event) || !wantsItem(latest, event)) return
  sent.add(event)
  const key = latestKey
  void api<OnboardingDTO>('/api/me/onboarding', { method: 'PATCH', body: JSON.stringify({ event }) }).then(
    (dto) => {
      latest = dto
      if (client && key) client.setQueryData(key, dto)
    },
    () => sent.delete(event),
  )
}

/** Ask the host (onboarding/Host.tsx) to play the intro, e.g. from Settings or the card. */
export const INTRO_EVENT = 'inkling:intro'
export function playIntro(): void {
  window.dispatchEvent(new Event(INTRO_EVENT))
}
