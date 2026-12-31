import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { SectionProvenanceResponseDTO } from '@inkling/shared'
import { api } from './api'
import { pollEvery, refresh, useLiveSince, watchNotices } from './lib/liveNotices'
import { useIsGuest } from './lib/useGuest'

// Section marks (docs/adr/1627-*): the newest logged change of each section of a page. The key
// sits under ['pageChanges', pageId], so a revert (useRunRevert invalidates ['pageChanges'])
// refreshes the marks too. The change log is filled by a consumer (about a second after a server
// write, 8–30 s after live typing). The server announces new rows on the page's document
// (docs/adr/3125-*); without that the marks poll every 30 s. They refresh on focus, and SectionMarkers
// refreshes them when a suggestion is decided and when a mark is opened.

export const qkSectionProvenance = (pageId: string) => ['pageChanges', pageId, 'sections'] as const

export function useSectionProvenance(pageId: string) {
  const guest = useIsGuest()
  const queryClient = useQueryClient()
  const since = useLiveSince(pageId, 'sections')
  useEffect(() => {
    if (pageId && !guest) return watchNotices(queryClient, pageId, 'sections', () => refresh(queryClient, qkSectionProvenance(pageId)))
  }, [queryClient, pageId, guest])
  return useQuery({
    queryKey: qkSectionProvenance(pageId),
    queryFn: () => api<SectionProvenanceResponseDTO>(`/api/pages/${pageId}/section-provenance`),
    enabled: !!pageId && !guest,
    refetchInterval: pollEvery(30_000, since),
    refetchOnWindowFocus: true,
  })
}
