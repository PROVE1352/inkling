import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import type { PageMetaDTO } from '@inkling/shared'
import { useCreatePage, usePageLock, usePages } from '../api'
import { PageIconGlyph } from './PageIconGlyph'
import { outbox } from '../lib/offline/runtime'
import { relativeTime } from '../lib/time'
import { FolderIcon, FolderPlusIcon, PlusIcon } from './Icons'
import { Spinner } from './Spinner'
import { EmptyState } from './ui/EmptyState'
import { Group, ListRow } from './ui/Group'
import { useT } from '../i18n'

// Child list shown when a folder page is opened via a deep link (/w/:ws/p/:id).
export function FolderView({ wsId, page }: { wsId: string; page: PageMetaDTO }) {
  const navigate = useNavigate()
  const t = useT()
  const pages = usePages(wsId)
  const createPage = useCreatePage(wsId)
  // locked, or only for reading: nothing can be made in here
  const canEdit = usePageLock(page.id).data?.canEdit !== false

  const children = useMemo(
    () =>
      (pages.data ?? [])
        .filter((p) => p.parentId === page.id)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [pages.data, page.id],
  )
  /** How many each folder in here holds: said in place of a time, which a folder does not have to speak of. */
  const inside = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of pages.data ?? []) if (p.parentId) m.set(p.parentId, (m.get(p.parentId) ?? 0) + 1)
    return m
  }, [pages.data])

  const create = (kind: 'doc' | 'folder') => {
    createPage.mutate(
      { workspaceId: wsId, parentId: page.id, kind },
      {
        onSuccess: (created) => {
          if (kind === 'doc') navigate(`/w/${wsId}/p/${created.id}`)
        },
      },
    )
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-3 pb-16 pt-4 sm:px-6 sm:pt-8">
      <h1 className="flex items-center gap-2.5 px-2 text-2xl font-bold text-ink [overflow-wrap:anywhere]">
        <span className="shrink-0 text-[24px] leading-none">
          <PageIconGlyph page={page} size={24} />
        </span>
        {page.title || t('common.untitled')}
      </h1>

      {canEdit && (
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" onClick={() => create('doc')} disabled={createPage.isPending} className="nd-tile">
            <PlusIcon size={16} className="shrink-0 text-sub" /> <span className="truncate">{t('folder.newPage')}</span>
          </button>
          <button type="button" onClick={() => create('folder')} disabled={createPage.isPending} className="nd-tile">
            <FolderPlusIcon size={16} className="shrink-0 text-sub" /> <span className="truncate">{t('folder.newFolder')}</span>
          </button>
        </div>
      )}

      {pages.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner size={20} />
        </div>
      ) : children.length === 0 ? (
        <EmptyState icon={<FolderIcon size={20} />} title={t('folder.empty')} />
      ) : (
        <Group title={t('common.pages')} count={children.length}>
          {children.map((child) => (
            <ListRow
              key={child.id}
              to={`/w/${wsId}/p/${child.id}`}
              icon={<PageIconGlyph page={child} size={16} />}
              title={child.title || t('common.untitled')}
              end={outbox.unmade(child.id) ? t('offline.onlyHere') : child.kind === 'folder' ? t('folder.inside', { count: inside.get(child.id) ?? 0 }) : relativeTime(child.updatedAt)}
            />
          ))}
        </Group>
      )}
    </div>
  )
}
