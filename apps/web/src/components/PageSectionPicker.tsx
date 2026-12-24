import { useId, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PageMetaDTO } from '@inkling/shared'
import { api, usePages } from '../api'
import { useT } from '../i18n'
import { headingsKey, type PageHeading } from '../lib/sectionLinks'
import { PageIconGlyph } from './PageIconGlyph'

// Picks one page of the shared section and, optionally, one section of it. The section is the id of
// its heading block (not the anchor), so the choice survives a rename of the heading. Pages in the
// trash or in a private section are never offered.

export interface PageSectionValue {
  pageId: string
  blockId: string | null
}

/** Pages listed at once; the filter narrows the rest. */
const LISTED = 50

const field =
  'w-full rounded-md border border-line bg-app px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent disabled:opacity-60'

const pickable = (p: PageMetaDTO) => p.kind === 'doc' && p.scope === 'shared' && !p.deletedAt

export function PageSectionPicker({
  wsId,
  value,
  onChange,
  allowSection = true,
  disabled = false,
  sectionPlaceholder,
  id,
}: {
  wsId: string
  value: PageSectionValue | null
  onChange: (v: PageSectionValue | null) => void
  /** false: a page only, no section list. */
  allowSection?: boolean
  disabled?: boolean
  /** Where a section must be chosen: the first entry of the list, instead of "Whole page". */
  sectionPlaceholder?: string
  /** id of the page control, for an outer <label htmlFor>. */
  id?: string
}) {
  const t = useT()
  const autoId = useId()
  const pageId = id ?? autoId
  const pages = usePages(wsId)
  const [query, setQuery] = useState('')

  const byId = useMemo(() => new Map((pages.data ?? []).map((p) => [p.id, p])), [pages.data])
  const parentTitle = (p: PageMetaDTO) => (p.parentId ? (byId.get(p.parentId)?.title ?? '') : '')
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (pages.data ?? [])
      .filter((p) => pickable(p) && (!q || p.title.toLowerCase().includes(q) || (p.aliases ?? []).some((a) => a.toLowerCase().includes(q))))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [pages.data, query])

  if (!value) {
    const more = matches.length - LISTED
    return (
      <div className="flex min-w-0 flex-col gap-1.5" data-testid="page-section-picker">
        <input
          id={pageId}
          type="search"
          value={query}
          disabled={disabled}
          onChange={(e) => setQuery(e.target.value)}
          // inside a form: Enter searches, it must not submit
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
          placeholder={t('pagePicker.search')}
          aria-label={t('pagePicker.search')}
          autoComplete="off"
          className={field}
        />
        {matches.length > 0 ? (
          <ul className="max-h-48 overflow-y-auto rounded-lg border border-line p-1.5" aria-label={t('pagePicker.results')}>
            {matches.slice(0, LISTED).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setQuery('')
                    onChange({ pageId: p.id, blockId: null })
                  }}
                  className="nd-menu-row flex w-full min-w-0 items-center gap-2 py-1.5 text-left text-xs text-ink hover:bg-hover disabled:opacity-60"
                >
                  <span className="shrink-0 leading-none">
                    <PageIconGlyph page={p} size={13} />
                  </span>
                  <span className="min-w-0 truncate">{p.title || t('common.untitled')}</span>
                  {parentTitle(p) && <span className="ml-auto max-w-[40%] shrink-0 truncate text-[11px] text-sub">{parentTitle(p)}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-sub">{pages.isLoading ? t('pagePicker.loading') : t('pagePicker.none')}</p>
        )}
        <p className="text-xs text-sub">{more > 0 ? t('pagePicker.more', { count: more }) : t('pagePicker.sharedOnly')}</p>
      </div>
    )
  }

  const page = byId.get(value.pageId)
  const known = !!page && page.scope === 'shared' && !page.deletedAt
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="page-section-picker">
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-line px-2.5 py-1.5">
        {page && (
          <span className="shrink-0 leading-none">
            <PageIconGlyph page={page} size={14} />
          </span>
        )}
        <span className={`min-w-0 flex-1 truncate text-sm ${known || pages.isLoading ? 'text-ink' : 'text-sub'}`}>
          {known ? page.title || t('common.untitled') : pages.isLoading ? t('pagePicker.loading') : t('pagePicker.unavailable')}
        </span>
        <button
          id={pageId}
          type="button"
          disabled={disabled}
          onClick={() => onChange(null)}
          className="shrink-0 rounded-md border border-line px-2 py-0.5 text-xs text-ink transition duration-150 hover:bg-hover disabled:opacity-60"
        >
          {t('pagePicker.change')}
        </button>
      </div>
      {allowSection && known && page.kind === 'doc' && (
        <SectionSelect value={value} onChange={onChange} disabled={disabled} placeholder={sectionPlaceholder} />
      )}
    </div>
  )
}

function SectionSelect({
  value,
  onChange,
  disabled,
  placeholder,
}: {
  value: PageSectionValue
  onChange: (v: PageSectionValue) => void
  disabled: boolean
  placeholder?: string
}) {
  const t = useT()
  const selectId = useId()
  const headings = useQuery({
    queryKey: headingsKey(value.pageId),
    queryFn: () => api<{ headings: PageHeading[] }>(`/api/pages/${value.pageId}/headings`).then((r) => r.headings),
    staleTime: 30_000,
    // the list is opened right after writing headings in another tab
    refetchOnMount: 'always',
  })
  const list = headings.data ?? []
  const gone = value.blockId !== null && headings.isSuccess && !list.some((h) => h.blockId === value.blockId)
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <label htmlFor={selectId} className="shrink-0 text-xs text-sub">
          {t('pagePicker.section')}
        </label>
        <select
          id={selectId}
          value={value.blockId ?? ''}
          disabled={disabled || headings.isLoading}
          onChange={(e) => onChange({ pageId: value.pageId, blockId: e.target.value || null })}
          className={`${field} min-w-0 flex-1`}
        >
          <option value="">{placeholder ?? t('pagePicker.wholePage')}</option>
          {value.blockId !== null && (gone || !headings.isSuccess) && (
            <option value={value.blockId}>{gone ? t('pagePicker.sectionGone') : '…'}</option>
          )}
          {list.map((h) => (
            <option key={h.blockId} value={h.blockId}>
              {`${'\u2003'.repeat(Math.max(0, Math.min(h.level, 6) - 1))}${h.text.trim() || t('pagePicker.untitledSection')}`}
            </option>
          ))}
        </select>
      </div>
      {headings.isError && <p className="text-xs text-red-600">{t('pagePicker.sectionsFailed')}</p>}
      {headings.isSuccess && list.length === 0 && !gone && <p className="text-xs text-sub">{t('pagePicker.noSections')}</p>}
    </div>
  )
}
