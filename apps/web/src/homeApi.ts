import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { HomeDTO } from '@inkling/shared'
import { api, qk, usePages } from './api'
import { listIsNews } from './lib/homeWeek'
import { INBOX, pollEvery, refresh, rowsOf, useLiveSince } from './lib/liveNotices'
import { noticeKind, onPageNotice } from './lib/pageNotices'

// The first screen of a workspace (docs/adr/3233-*): one question for everything the lists of the app do not hold already.

const qkHome = (wsId: string) => ['home', wsId] as const
/** Several notices for one change, and the list of pages that follows it, are one question. */
const SETTLE_MS = 400

export function useHome(wsId: string) {
  const qc = useQueryClient()
  const since = useLiveSince(INBOX, 'rows')
  const home = useQuery({
    queryKey: qkHome(wsId),
    queryFn: () => api<HomeDTO>(`/api/workspaces/${wsId}/home`),
    enabled: !!wsId,
    // coming back shows what was there, and asks behind it
    staleTime: 5_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    // A claim that runs out is announced by nobody, and the server tells of a database only to who asked for it lately (docs/adr/3183-*): while AIs are
    // at work as rarely as every other list, else never.
    refetchInterval: (q) => (q.state.data?.boards.length ? pollEvery<HomeDTO>(60_000, since)(q) : false),
  })

  // The list of pages is told of changes (docs/adr/3126-*); when it came back different, this and what is due are read again.
  const pages = usePages(wsId).data
  const boards = home.data?.boards.join(' ') ?? ''
  useEffect(() => {
    if (!wsId) return
    let timer: number | undefined
    const ask = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined
        refresh(qc, qkHome(wsId))
      }, SETTLE_MS)
    }
    const offs = [
      onPageNotice(INBOX, (payload) => {
        const kind = noticeKind(payload)
        if (kind === 'notifications' || kind === 'threads') ask()
      }),
      ...boards.split(' ').filter(Boolean).map((id) => onPageNotice(rowsOf(id), ask)),
    ]
    return () => {
      offs.forEach((off) => off())
      window.clearTimeout(timer)
    }
  }, [boards, qc, wsId])
  const known = useRef<string>(undefined)
  useEffect(() => {
    if (!pages) return
    const first = known.current !== wsId
    known.current = wsId
    const mine = qc.getQueryState(qkHome(wsId))
    const list = qc.getQueryState(qk.pages(wsId))
    if (!listIsNews({ first, loads: list?.dataUpdateCount ?? 0, listed: list?.dataUpdatedAt ?? 0, answered: mine?.dataUpdatedAt ?? 0, asking: mine?.fetchStatus === 'fetching' })) return
    const timer = window.setTimeout(() => {
      refresh(qc, qkHome(wsId))
      refresh(qc, qk.due(wsId))
    }, SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [pages, qc, wsId])
  return home
}
