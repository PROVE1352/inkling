import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useTagPages, useTags } from '../api'
import { Spinner } from '../components/Spinner'
import { ArrowLeftIcon, TagIcon } from '../components/Icons'
import { PageIconGlyph } from '../components/PageIconGlyph'
import { Button, buttonClass } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Input } from '../components/ui/Field'
import { Group, ListRow } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { relativeTime } from '../lib/time'
import { useT } from '../i18n'

/** From this many on, a field finds a tag by its letters. */
const FIND_FROM = 16

// Global tag index: /w/:wsId/tags (+ /:tag selected). Tags in columns, the most used first; a chosen one shows its pages
// on top and the other tags under them.
export function TagsView() {
  const { wsId, tag } = useParams()
  const t = useT()
  const ws = wsId ?? ''
  const selected = tag ? decodeURIComponent(tag) : undefined
  const [find, setFind] = useState('')

  const tags = useTags(ws)
  const tagPages = useTagPages(ws, selected)
  const all = tags.data ?? []
  const shown = useMemo(() => {
    const q = find.trim().replace(/^#/, '').toLowerCase()
    return (tags.data ?? []).filter((x) => x.tag !== selected && (!q || x.tag.toLowerCase().includes(q)))
  }, [tags.data, find, selected])

  return (
    <Screen

      title={selected ? `#${selected}` : t('tags.title')}
      back={
        selected ? (
          <Link to={`/w/${ws}/tags`} className={`${buttonClass('quiet', 'sm')} shrink-0`}>
            <ArrowLeftIcon size={15} /> {t('tags.title')}
          </Link>
        ) : undefined
      }
    >
      {selected &&
        (tagPages.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner size={20} />
          </div>
        ) : (tagPages.data?.length ?? 0) === 0 ? (
          <EmptyState icon={<TagIcon size={20} />} title={t('tags.noPages')} />
        ) : (
          <Group title={t('common.pages')} count={tagPages.data!.length} testId="tag-pages">
            {tagPages.data!.map((p) => (
              <ListRow
                key={p.id}
                to={`/w/${ws}/p/${p.id}`}
                icon={<PageIconGlyph page={p} size={16} />}
                title={p.title || t('common.untitled')}
                end={relativeTime(p.updatedAt)}
              />
            ))}
          </Group>
        ))}

      {tags.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : tags.isError ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void tags.refetch()}>{t('common.retry')}</Button>}>
          {t('lists.loadFailed')}
        </Notice>
      ) : all.length === 0 ? (
        !selected && <EmptyState icon={<TagIcon size={20} />} title={t('tags.empty')} hint={t('tags.emptyHint')} />
      ) : (
        <div className="flex flex-col gap-3">
          {all.length >= FIND_FROM && (
            <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('tags.find')} aria-label={t('tags.find')} />
          )}
          {shown.length > 0 ? (
            <Group title={selected ? t('tags.others') : t('tags.allTags')} count={shown.length} testId="tag-list">
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))] gap-x-1">
                {shown.map((x) => (
                  <li key={x.tag} className="min-w-0">
                    <Link to={`/w/${ws}/tags/${encodeURIComponent(x.tag)}`} className="nd-row" title={`#${x.tag}`}>
                      <span className="min-w-0 flex-1 truncate">
                        <span className="text-sub">#</span>
                        {x.tag}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-sub">{x.count}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Group>
          ) : (
            find && <EmptyState title={t('common.noResults')} />
          )}
        </div>
      )}
    </Screen>
  )
}
