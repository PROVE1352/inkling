import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { PageMetaDTO } from '@inkling/shared'
import { qk } from '../../api'
import { t } from '../../i18n'
import { toast } from '../toast'
import { onKeptInkSent } from './inkJournal'
import type { OutboxEvent } from './outbox'
import { outbox } from './runtime'

/** Brings the page tree in line with what the outbox did (docs/adr/3041-*). */
export function applyToTree(qc: QueryClient, e: OutboxEvent): void {
  if (e.type === 'made') {
    const { page } = e
    qc.setQueryData<PageMetaDTO[]>(qk.pages(page.workspaceId), (old) => old && [...old.filter((p) => p.id !== page.id), page])
    // whatever asked about the page before the server had it got "not found"
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'pages' && q.queryKey.includes(page.id) })
  } else if (e.type === 'changed') {
    qc.setQueryData<PageMetaDTO[]>(qk.pages(e.wsId), (old) => old && outbox.mergeInto(e.wsId, e.without ? old.filter((p) => p.id !== e.without) : old))
    if (e.without) void qc.invalidateQueries({ queryKey: qk.pages(e.wsId) })
  }
}

/** Renders nothing: keeps the tree and the person informed while pages written here go up. */
export function OfflineUploads() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  useEffect(() => onKeptInkSent((pageId) => void qc.invalidateQueries({ queryKey: qk.ink(pageId) })), [qc])
  useEffect(
    () =>
      outbox.subscribe((e) => {
        applyToTree(qc, e)
        if (e.type === 'moved') {
          toast({
            message: t('offline.movedToPrivate', { title: e.page.title || t('common.untitled') }),
            wrap: true,
            duration: 12_000,
            actionLabel: t('common.open'),
            onAction: () => navigate(`/w/${e.page.workspaceId}/p/${e.page.id}`),
          })
        } else if (e.type === 'unplaced') {
          toast({ message: t('offline.unplacedKept', { title: e.title || t('common.untitled') }), wrap: true, duration: 12_000 })
        }
      }),
    [qc, navigate],
  )
  return null
}
