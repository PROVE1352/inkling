import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CollectionField, CollectionViewDTO, MemberDTO, RowDTO } from '@inkling/shared'
import { isPersonLikeType } from '@inkling/shared'
import { applyView, formatValue, orderedFields } from '../../lib/collection'
import { viewTree } from '../../lib/collectionTree'
import { endsAtRight, listColumns } from '../../lib/listColumns'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { useWindowedRows } from '../../lib/useWindowedRows'
import { useT } from '../../i18n'
import { FileTextIcon, PlusIcon } from '../Icons'
import { FieldValue } from './cells/FieldValue'
import { VoteCell } from './cells/VoteCell'
import { useOpenRow, useWindowThreshold } from './embedContext'
import { useCollectionReadOnly } from './readOnlyContext'
import { TreeToggle, useCollapsedRows } from './subItems'
import { RowMarks } from './RowMarks'

/** One line per row; above this many rows the list is windowed. */
const ROW_H = 36
/** Narrow lists put the properties on a second line under the title. */
const ROW_H_TWO_LINES = 58
const ROW_H_VOTE_TOUCH = 46
const NARROW_WIDTH = 560
/** px at 100 % zoom of a vote at the end of a line: the count, three letters and how many more, or the count alone */
const voteWidth = (f: CollectionField) => (f.votes?.anonymous ? 64 : 176)
/** Assumed before the list is measured (the measured width is there before the first paint). */
const UNMEASURED_WIDTH = 900
const WINDOW_THRESHOLD = 150
/** properties shown inline after the title */
const MAX_PROPS = 8

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
}

/**
 * A row's values on one line of fixed height. A value is never squeezed: one that does not fit wraps
 * to the next line, which is clipped, so the last properties disappear whole instead of "2000"
 * showing as "200". The tags inside one value drop off the same way.
 */
const PROPS_LINE =
  'flex h-6 min-w-0 flex-wrap content-start items-center gap-x-3 overflow-hidden text-xs [&_*]:text-xs'
const PROP =
  'flex h-6 shrink-0 items-center overflow-hidden whitespace-nowrap [&_.flex-wrap]:max-h-5 [&_.flex-wrap]:overflow-hidden'

const rootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

/** Width of the list's own box in steps of 16 px, 0 before it is measured. Narrow: a phone, or a small pane on a wide screen. */
function useListWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWidth(Math.floor(el.clientWidth / 16) * 16)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return width
}

/**
 * List view (0.17): compact rows — icon and title, then the view's shown properties as small
 * inline values (the same columnOrder / hiddenFields, sorts and filter keys as a table), or on a
 * second line where the list is narrow. Wide, each property has its own column (lib/listColumns.ts). Properties without room are left out from the end. Sub-items
 * show as a tree like the table (docs/adr/2144-*). A click opens the row.
 */
export function ListView({
  view,
  fields,
  rows,
  members,
  wsId,
  onCreateRow,
  creatingRow,
  collectionId,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  rows: RowDTO[]
  members?: MemberDTO[]
  wsId: string
  onCreateRow?: () => void
  creatingRow?: boolean
  /** the collection's page id: narrows the sub-items field to a relation to itself */
  collectionId?: string
}) {
  const t = useT()
  const openRow = useOpenRow(wsId)
  const readOnly = useCollectionReadOnly()
  const config = view.config
  const shown = useMemo(() => orderedFields(fields, config).slice(0, MAX_PROPS), [fields, config])
  const votes = useMemo(() => shown.filter((f) => f.type === 'votes'), [shown])
  const filtered = useMemo(() => applyView(rows, fields, config), [rows, fields, config])
  const [collapsed, toggle] = useCollapsedRows(view.id)
  const tree = useMemo(
    () => viewTree(filtered, fields, config, collapsed, collectionId),
    [filtered, fields, config, collapsed, collectionId],
  )
  const display = tree.rows

  const listRef = useRef<HTMLDivElement>(null)
  const listWidth = useListWidth(listRef)
  const twoLines = listWidth > 0 && listWidth < NARROW_WIDTH && shown.length > votes.length
  const memberName = useCallback(
    (id: string) => members?.find((m) => m.id === id)?.name ?? t('cell.unknownPerson'),
    [members, t],
  )
  // nested: the tree already shows the parent; a vote is a button of its own at the end of the line
  const parentId = tree.meta ? tree.parentField?.id : undefined
  const listed = useMemo(() => shown.filter((f) => f.type !== 'votes' && f.id !== parentId), [shown, parentId])
  // the same width on every line, or the columns before the votes would not stand under each other
  const votesWidth = votes.reduce((w, f) => w + voteWidth(f) + 4, 0)
  const columns = useMemo(
    // the columns are in rem: with a larger zoom setting fewer of them fit
    () => (twoLines ? [] : listColumns(listed, filtered, (listWidth ? (listWidth * 16) / rootPx() : UNMEASURED_WIDTH) - votesWidth, memberName)),
    [twoLines, listed, filtered, listWidth, votesWidth, memberName],
  )
  // a vote is pressed in the line itself: tall enough for a finger
  const lineH = useMediaQuery('(pointer: coarse)') && votes.length ? ROW_H_VOTE_TOUCH : ROW_H
  const rowH = twoLines ? ROW_H_TWO_LINES : lineH
  const threshold = useWindowThreshold(WINDOW_THRESHOLD)
  const windowed = display.length > threshold
  const win = useWindowedRows({ count: display.length, rowHeight: rowH, listRef, threshold })
  const visible = display.slice(win.start, win.end)

  return (
    <div className="pt-1">
      <div
        ref={listRef}
        role="list"
        aria-label={view.name}
        style={{ paddingTop: win.padTop, paddingBottom: win.padBottom }}
      >
        {visible.map((row) => {
          const meta = tree.meta?.get(row.id)
          const props = listed.filter((f) => !isEmpty(row.props[f.id]))
          const value = (f: CollectionField, width?: number) => {
            const v = row.props[f.id]
            // the whole value on hover ('' for relations: their chips carry the titles)
            const text = isEmpty(v) ? '' : formatValue(f, v, memberName)
            return (
              <span
                key={f.id}
                className={`${PROP} ${width === undefined ? 'max-w-[14rem]' : endsAtRight(f) ? 'justify-end tabular-nums' : ''}`}
                style={width === undefined ? undefined : { width: `${width / 16}rem` }}
                title={isEmpty(v) ? undefined : text ? `${f.name}: ${text}` : f.name}
              >
                {!isEmpty(v) && (
                  <FieldValue field={f} value={v} members={members} rowProps={isPersonLikeType(f.type) ? row.props : undefined} />
                )}
              </span>
            )
          }
          return (
            <div
              key={row.id}
              role="listitem"
              className="nd-menu-row group/li flex min-w-0 items-center gap-1 hover:bg-hover"
              // windowed rows all have the same height; a short list gives a row without values one line
              style={{ height: windowed || props.length > 0 ? rowH : lineH }}
            >
              {meta && (
                <TreeToggle
                  depth={meta.depth}
                  childCount={meta.childCount}
                  collapsed={collapsed.has(row.id)}
                  onToggle={() => toggle(row.id)}
                />
              )}
              <button
                type="button"
                onClick={() => openRow(row.id)}
                className={`flex min-w-0 flex-1 overflow-hidden py-1 text-left ${
                  twoLines ? 'flex-col justify-center' : 'items-center gap-3'
                }`}
              >
                {/* one line: the columns take up to 60% of the row (listColumns); the title has the rest */}
                <span className={`flex items-center gap-1.5 min-w-0 ${twoLines ? '' : 'flex-1'}`}>
                  <span className="shrink-0 text-sub">{row.icon ?? <FileTextIcon size={14} />}</span>
                  <span className="truncate text-[length:var(--nd-row-text)] font-medium text-ink">
                    {row.title || <span className="text-sub">{t('common.untitled')}</span>}
                  </span>
                  <RowMarks row={row} />
                </span>
                {twoLines
                  ? props.length > 0 && <span className={`${PROPS_LINE} pl-5`}>{props.map((f) => value(f))}</span>
                  : columns.length > 0 && (
                      <span className="flex h-6 shrink-0 items-center gap-x-3 text-xs [&_*]:text-xs" data-list-columns>
                        {columns.map((c) => value(c.field, c.width))}
                      </span>
                    )}
              </button>
              {/* its own button, next to the one that opens the row */}
              {votes.map((f) => (
                <span key={f.id} className="flex shrink-0" style={twoLines ? undefined : { width: `${voteWidth(f) / 16}rem` }}>
                  <VoteCell field={f} rowId={row.id} rowTitle={row.title} props={row.props} members={members} place="line" />
                </span>
              ))}
            </div>
          )
        })}
      </div>
      {display.length === 0 && (
        <div className="px-2 py-4 text-sm text-sub">
          {rows.length === 0 ? t('table.noRows') : t('table.noMatches')}
        </div>
      )}
      {!readOnly && onCreateRow && (
        <button
          type="button"
          onClick={onCreateRow}
          disabled={creatingRow}
          data-print-hide
          data-new-row
          className="nd-grid-new"
        >
          <PlusIcon size={15} /> {t('table.newRow')}
        </button>
      )}
    </div>
  )
}
