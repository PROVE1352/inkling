import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CollectionField,
  CollectionViewDTO,
  MemberDTO,
  RowDTO,
  ViewConfig,
} from '@inkling/shared'
import { COLUMN_WIDTH, isPersonLikeType, isReadOnlyFieldType } from '@inkling/shared'
import { useT } from '../../i18n'
import { applyView, formatValue, isShownOnlyToGuests, orderedFields } from '../../lib/collection'
import { viewTree } from '../../lib/collectionTree'
import { TITLE_KEY } from '../../lib/cellUndo'
import { mayTakeFocus } from '../../lib/databasePlace'
import {
  FIELD_MIN,
  TITLE_MIN,
  clampColumnWidth,
  columnTracks,
  columnWidthForKey,
  withColumnWidth,
} from '../../lib/columnWidths'
import { parseClipboardGrid, toHtmlTable, toTsv, viewGrid } from '../../lib/spreadsheet'
import { matchCommand } from '../../lib/shortcuts'
import { endsAtRight } from '../../lib/listColumns'
import { toast } from '../../lib/toast'
import { useIsGuest } from '../../lib/useGuest'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { scrollParent, useWindowedRows } from '../../lib/useWindowedRows'
import { ConfirmPopover } from '../ConfirmPopover'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
  TrashIcon,
} from '../Icons'
import { Popover, popoverAnchor } from '../Popover'
import { ResizeHandle } from '../ResizeHandle'
import { FieldCell } from './cells/FieldCell'
import { useCellDraft } from './cells/useCellDraft'
import { CollectionEmbedContext, useOpenRow, useWindowThreshold } from './embedContext'
import { InGridContext } from './gridContext'
import { MENU_ROW, MENU_ROW_DANGER } from './panel'
import { useCollectionReadOnly, useCollectionSetupLocked } from './readOnlyContext'
import { TreeToggle, useCollapsedRows } from './subItems'
import { RowMarks } from './RowMarks'

/** A row's place in the sub-items tree (nested table, docs/adr/2144-*). */
type RowTree = {
  depth: number
  childCount: number
  collapsed: boolean
  onToggle: () => void
  /** create a row under this one; omitted when read-only or not offered */
  onAddSub?: () => void
}

type Handlers = {
  wsId: string
  members?: MemberDTO[]
  onCommitProps: (rowId: string, patch: Record<string, unknown>) => void
  /** omitted: may not add options (a page guest) */
  onAddOption?: (fieldId: string, name: string) => string
  onUpdateTitle: (rowId: string, title: string) => void
  /** cells of several rows at once, the title under TITLE_KEY (lib/cellUndo.ts) */
  onCommitMany: (list: { rowId: string; patch: Record<string, unknown> }[]) => void
  /** omitted: may not delete rows (a page guest) */
  onDeleteRow?: (rowId: string) => void
  /** paste a copied spreadsheet range at (display row, table column); col 0 = title */
  onPasteGrid?: (grid: string[][], rows: RowDTO[], cols: CollectionField[], anchorRow: number, anchorCol: number) => void
  refs?: Record<string, import('@inkling/shared').RowRefDTO> | null
}

function TitleCell({
  row,
  wsId,
  onUpdateTitle,
  onDeleteRow,
  onAsked,
  tree,
}: {
  row: RowDTO
  wsId: string
  onUpdateTitle: (rowId: string, title: string) => void
  onDeleteRow?: (rowId: string) => void
  /** the row menu or its question was closed with nothing done; the focus is on this cell now */
  onAsked: () => void
  tree?: RowTree
}) {
  const t = useT()
  const openRow = useOpenRow(wsId)
  const readOnly = useCollectionReadOnly()
  const { draft, start, change, commit, cancel } = useCellDraft(row.title, (title) => onUpdateTitle(row.id, title))
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const open = () => openRow(row.id)

  return (
    <div className="group/title relative flex min-h-[34px] items-center gap-1 px-2">
      {tree && (
        <TreeToggle depth={tree.depth} childCount={tree.childCount} collapsed={tree.collapsed} onToggle={tree.onToggle} />
      )}

      {draft !== null ? (
        <input
          autoFocus
          data-cell-input
          value={draft}
          onChange={(e) => change(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            // Enter that ends a Korean/Japanese syllable is not "save"
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
          className="min-w-0 flex-1 rounded-sm bg-app px-1 py-0.5 text-sm text-ink outline-none ring-1 ring-inset ring-accent"
        />
      ) : (
        <button
          type="button"
          data-cell-edit
          tabIndex={-1}
          onClick={readOnly ? open : start}
          className="min-w-0 flex-auto truncate py-1 text-left text-[length:var(--nd-row-text)] font-medium text-ink"
          title={row.title || t('common.untitled')}
        >
          {row.title || <span className="text-sub">{t('common.untitled')}</span>}
        </button>
      )}

      {draft === null && <RowMarks row={row} />}

      {/* The row's own tools stand over the end of the title, on hover. Under a finger one arrow opens the row
          (its page has the rest); the menu stays there only where sub-items are added from it. */}
      {draft === null && (
        <div className={`nd-grid-tools ${menuOpen || confirmOpen ? 'opacity-100!' : ''}`} data-print-hide>
          {!readOnly && (
            <div ref={menuRef} className={`flex shrink-0 ${tree?.onAddSub ? '' : 'pointer-coarse:hidden'}`}>
              <ConfirmPopover
                open={confirmOpen}
                onCancel={() => {
                  setConfirmOpen(false)
                  onAsked()
                }}
                onConfirm={() => {
                  setConfirmOpen(false)
                  onDeleteRow?.(row.id)
                }}
                message={t('table.deleteRowConfirm')}
                align="end"
              >
                <button type="button" tabIndex={-1} onClick={() => setMenuOpen((v) => !v)} aria-label={t('table.rowMenu')} title={t('table.rowMenu')} className="nd-grid-tool">
                  <MoreHorizontalIcon size={15} />
                </button>
              </ConfirmPopover>
              {menuOpen && (
                <Popover
                  anchorRef={menuRef}
                  onClose={() => {
                    setMenuOpen(false)
                    onAsked()
                  }}
                  autoFocus
                  className="w-36"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      open()
                    }}
                    className={MENU_ROW}
                  >
                    {t('common.open')}
                  </button>
                  {tree?.onAddSub && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        tree.onAddSub?.()
                      }}
                      className={MENU_ROW}
                    >
                      <PlusIcon size={14} /> {t('subItems.add')}
                    </button>
                  )}
                  {onDeleteRow && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        setConfirmOpen(true)
                      }}
                      className={MENU_ROW_DANGER}
                    >
                      <TrashIcon size={14} /> {t('common.delete')}
                    </button>
                  )}
                </Popover>
              )}
            </div>
          )}
          <button type="button" tabIndex={-1} onClick={open} className="nd-grid-tool" aria-label={t('common.open')} title={t('table.openRowPage')}>
            <span className="px-0.5 text-xs font-medium pointer-coarse:hidden">{t('common.open')}</span>
            <ChevronRightIcon size={16} className="hidden pointer-coarse:block" />
          </button>
        </div>
      )}
    </div>
  )
}

/** Rows above this count are windowed. Every row is one line of --nd-grid-row (collection.css): 36px, 44px under a finger. */
const WINDOW_THRESHOLD = 150
const ROW_H = 36
const ROW_H_TOUCH = 44

type Sel = { r0: number; c0: number; r1: number; c1: number }

function inSel(sel: Sel | null, r: number, c: number): boolean {
  if (!sel) return false
  const [ra, rb] = sel.r0 <= sel.r1 ? [sel.r0, sel.r1] : [sel.r1, sel.r0]
  const [ca, cb] = sel.c0 <= sel.c1 ? [sel.c0, sel.c1] : [sel.c1, sel.c0]
  return r >= ra && r <= rb && c >= ca && c <= cb
}

function TableRow({
  row,
  rowIndex,
  cols,
  gridStyle,
  handlers,
  sel,
  tabCell,
  onCellDown,
  onAsked,
  tree,
  gap = 0,
  gapBefore = 0,
}: {
  row: RowDTO
  rowIndex: number
  cols: CollectionField[]
  gridStyle: React.CSSProperties
  handlers: Handlers
  sel: Sel | null
  /** the column whose cell is this row's Tab stop (roving tabindex), or null */
  tabCell: number | null
  onCellDown: (e: React.MouseEvent, r: number, c: number) => void
  onAsked: () => void
  tree?: RowTree
  /** px left out after or before a row kept outside the rows in sight */
  gap?: number
  gapBefore?: number
}) {
  // a grid cell (docs/adr/1407-*): one Tab stop for the whole table, the arrows move between cells
  const cell = (c: number) => ({
    role: 'gridcell',
    'aria-colindex': c + 1,
    'aria-selected': inSel(sel, rowIndex, c),
    'data-cell': `${rowIndex}:${c}`,
    tabIndex: tabCell === c ? 0 : -1,
  })
  return (
    <div
      role="row"
      aria-rowindex={rowIndex + 2}
      className="nd-grid-row"
      style={gap || gapBefore ? { ...gridStyle, marginBottom: gap, marginTop: gapBefore } : gridStyle}
    >
      <div {...cell(0)} className="nd-grid-cell" onMouseDown={(e) => onCellDown(e, rowIndex, 0)}>
        <TitleCell
          row={row}
          wsId={handlers.wsId}
          onUpdateTitle={handlers.onUpdateTitle}
          onDeleteRow={handlers.onDeleteRow}
          onAsked={onAsked}
          tree={tree}
        />
      </div>
      {cols.map((f, ci) => (
        <div
          key={f.id}
          {...cell(ci + 1)}
          className={`nd-grid-cell ${endsAtRight(f) ? 'nd-grid-num' : ''}`}
          // Rows are one line high: what is cut off (many tags, long text) is whole in the tooltip (docs/adr/0709-*).
          title={
            f.type !== 'votes'
              ? formatValue(
                  f,
                  row.props[f.id],
                  (id) => handlers.members?.find((m) => m.id === id)?.name,
                ) || undefined
              : undefined
          }
          onMouseDown={(e) => onCellDown(e, rowIndex, ci + 1)}
        >
          <FieldCell
            field={f}
            value={row.props[f.id]}
            members={handlers.members}
            onCommit={(v) => handlers.onCommitProps(row.id, { [f.id]: v })}
            rowProps={isPersonLikeType(f.type) || f.type === 'votes' ? row.props : undefined}
            rowId={row.id}
            rowTitle={row.title}
            onCommitPatch={f.type === 'person' ? (patch) => handlers.onCommitProps(row.id, patch) : undefined}
            onAddOption={
              handlers.onAddOption && (f.type === 'select' || f.type === 'multiSelect')
                ? (name) => handlers.onAddOption!(f.id, name)
                : undefined
            }
          />
        </div>
      ))}
      <div role="presentation" />
    </div>
  )
}

/** The open picker list of a cell (a portal, so not inside the cell in the DOM). */
function popupOf(cell: HTMLElement): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[data-cell-popup]')].find((p) => cell.contains(popoverAnchor(p)))
}

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}

export function TableView({
  view,
  fields,
  rows,
  handlers,
  onUpdateConfig,
  onOpenFields,
  onCreateRow,
  creatingRow,
  collectionId,
  onCreateSubItem,
  createdRow,
  onCreatedRowShown,
  empty,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  rows: RowDTO[]
  handlers: Handlers
  onUpdateConfig: (config: ViewConfig) => void
  onOpenFields: () => void
  onCreateRow: () => void
  creatingRow?: boolean
  /** the collection's page id: narrows the sub-items field to a relation to itself */
  collectionId?: string
  /** "Add sub-item" in a row's menu (nested tables); omit to hide it */
  onCreateSubItem?: (parentRowId: string) => void
  /** a row this screen just created: scrolled to, with its title open for typing, once it is in the rows */
  createdRow?: { id: string; until: number } | null
  onCreatedRowShown?: () => void
  /** under the heading of a database without a row, instead of "No rows" and the new-row line */
  empty?: React.ReactNode
}) {
  const t = useT()
  const openRow = useOpenRow(handlers.wsId)
  const readOnly = useCollectionReadOnly()
  const setupLocked = useCollectionSetupLocked()
  const guest = useIsGuest(handlers.wsId)
  const cols = useMemo(() => orderedFields(fields, view.config), [fields, view.config])
  const filtered = useMemo(
    () => applyView(rows, fields, view.config),
    [rows, fields, view.config],
  )
  // Sub-items (docs/adr/2144-*): the filtered, sorted rows as a tree unless the view says 'flat'.
  // `display` stays the one flat list every index below (selection, focus, windowing, paste) uses.
  const [collapsed, toggleCollapsed, expandRow] = useCollapsedRows(view.id)
  const tree = useMemo(
    () => viewTree(filtered, fields, view.config, collapsed, collectionId),
    [filtered, fields, view.config, collapsed, collectionId],
  )
  const display = tree.rows
  const rowTree = (row: RowDTO): RowTree | undefined => {
    const meta = tree.meta?.get(row.id)
    if (!meta) return undefined
    return {
      ...meta,
      collapsed: collapsed.has(row.id),
      onToggle: () => toggleCollapsed(row.id),
      onAddSub:
        readOnly || !onCreateSubItem
          ? undefined
          : () => {
              expandRow(row.id)
              onCreateSubItem(row.id)
            },
    }
  }

  const sorts = view.config.sorts ?? []
  const sortFor = (fieldId: string) => sorts.find((s) => s.fieldId === fieldId)

  const toggleSort = (fieldId: string) => {
    const cur = sortFor(fieldId)
    // most votes first; everything else starts at the low end
    const first = fields.find((f) => f.id === fieldId)?.type === 'votes' ? 'desc' : 'asc'
    let next: ViewConfig['sorts']
    if (!cur) next = [{ fieldId, dir: first }]
    else if (cur.dir === first) next = [{ fieldId, dir: first === 'asc' ? 'desc' : 'asc' }]
    else next = []
    onUpdateConfig({ ...view.config, sorts: next })
  }

  // Column tracks: a minimum width each, and the space left in a wide pane shared out (fr). The grid's
  // min-width is the sum of those minimums, not its max-content width: with `min-width: max-content`
  // the fr tracks were all sized to the widest cell's one-line text, so one long text value made
  // every column that wide (1,331 px each for a 210-character value). Cells clip (truncate) instead.
  // A column dragged to a width keeps that width (a fixed track), saved on the view (docs/adr/1351-*).
  // Someone who cannot edit the view resizes for this screen only: the widths stay local.
  const serverWidths = useMemo(
    () => ({ columnWidths: view.config.columnWidths, titleWidth: view.config.titleWidth }),
    [view.config.columnWidths, view.config.titleWidth],
  )
  const serverWidthsKey = JSON.stringify(serverWidths)
  const [localWidths, setLocalWidths] = useState<typeof serverWidths | null>(null)
  // the view's stored widths changed (saved, another tab, another person) or another view: drop the local copy
  useEffect(() => setLocalWidths(null), [view.id, serverWidthsKey])
  const widths = localWidths ?? serverWidths
  const tracks = useMemo(() => columnTracks(cols, widths), [cols, widths])
  const gridStyle: React.CSSProperties = { gridTemplateColumns: tracks.template }
  const gridMinWidth = `var(--tc-min, ${tracks.minWidth}px)`

  const commitWidth = (fieldId: string | null, width: number | null) => {
    const next = withColumnWidth({ ...view.config, ...widths }, fieldId, width)
    setLocalWidths({ columnWidths: next.columnWidths, titleWidth: next.titleWidth })
    if (!setupLocked) onUpdateConfig(next)
  }
  // drag preview: one CSS variable for the track and one for the grid's minimum width, on the root
  // that holds both the header strip and the rows (no re-render per pointer move)
  const previewWidth = (i: number, w: number) => {
    const root = rootRef.current
    if (!root) return
    const base = i === 0 ? (widths.titleWidth ?? TITLE_MIN) : (widths.columnWidths?.[cols[i - 1].id] ?? FIELD_MIN)
    root.style.setProperty(`--tc-${i}`, `${w}px`)
    root.style.setProperty('--tc-min', `${tracks.minWidth - clampColumnWidth(base, i === 0) + w}px`)
  }
  const endPreview = (i: number) => {
    rootRef.current?.style.removeProperty(`--tc-${i}`)
    rootRef.current?.style.removeProperty('--tc-min')
  }
  const headerWidth = (i: number) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-col="${i}"]`)?.getBoundingClientRect().width ??
    (i === 0 ? TITLE_MIN : FIELD_MIN)
  const resizeHandle = (i: number, name: string) => {
    const title = i === 0
    const fieldId = title ? null : cols[i - 1].id
    const stored = title ? widths.titleWidth : widths.columnWidths?.[fieldId!]
    return (
      <ResizeHandle
        label={t('table.resizeColumn', { name })}
        value={stored ?? (title ? TITLE_MIN : FIELD_MIN)}
        min={title ? TITLE_MIN : FIELD_MIN}
        max={COLUMN_WIDTH.max}
        className="absolute inset-y-0 -right-[3px] z-10 w-[6px] cursor-col-resize touch-none outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/60 active:bg-accent/60"
        startWidth={() => headerWidth(i)}
        clamp={(w) => clampColumnWidth(w, title)}
        onPreview={(w) => previewWidth(i, w)}
        onEnd={() => endPreview(i)}
        onCommit={(w) => commitWidth(fieldId, w)}
        onReset={() => commitWidth(fieldId, null)}
        onKey={(key, shift) => columnWidthForKey(key, headerWidth(i), shift, title)}
      />
    )
  }

  // ---- windowing (large tables) ----
  const listRef = useRef<HTMLDivElement>(null)
  const threshold = useWindowThreshold(WINDOW_THRESHOLD)
  const rowH = useMediaQuery('(pointer: coarse)') ? ROW_H_TOUCH : ROW_H
  const win = useWindowedRows({
    count: display.length,
    rowHeight: rowH,
    listRef,
    threshold,
  })
  const windowed = display.length > threshold && !win.printing
  // the row with the focus stays drawn when it is scrolled out of sight: a field being typed in, or the cell the
  // arrow keys go on from
  const [heldId, setHeldId] = useState<string | null>(null)
  const held = useMemo(() => (heldId && windowed ? display.findIndex((d) => d.id === heldId) : -1), [heldId, windowed, display])

  // ---- cell range selection + clipboard ----
  const [sel, setSel] = useState<Sel | null>(null)
  const selRef = useRef<Sel | null>(null)
  selRef.current = sel
  const rootRef = useRef<HTMLDivElement>(null)
  const headScrollRef = useRef<HTMLDivElement>(null)
  const bodyScrollRef = useRef<HTMLDivElement>(null)

  // ---- keyboard grid (docs/adr/1407-*) ----
  // `focus` is the cell that has (or last had) the keyboard focus: the grid's one Tab stop. A move asks
  // for DOM focus through `pendingRef`; the effect below gives it once the cell is rendered (a windowed
  // row may first have to be scrolled into the rendered range).
  const [focus, setFocus] = useState<{ r: number; c: number; seq: number } | null>(null)
  const seqRef = useRef(0)
  const pendingRef = useRef<{ seq: number; edit: boolean } | null>(null)
  // A row menu, or its "delete this row?", was closed with nothing done: the cell has the focus again, but a Delete or
  // Backspace now is about that question, not an order to empty the cell. Until the next step or press in the table.
  const askedRef = useRef(false)
  const onAsked = useCallback(() => {
    askedRef.current = true
  }, [])
  // the latest requested cell, ahead of the DOM focus while a windowed row is still being rendered: a
  // held arrow key keeps counting from here instead of from the cell that still has the focus
  const focusRef = useRef<{ r: number; c: number } | null>(null)
  const colCount = cols.length + 1

  const onCellDown = useCallback((e: React.MouseEvent, r: number, c: number) => {
    if (e.button !== 0) return
    const cur = selRef.current
    if (e.shiftKey && cur) {
      e.preventDefault()
      setSel({ ...cur, r1: r, c1: c })
    } else setSel({ r0: r, c0: c, r1: r, c1: c })
    askedRef.current = false
    // a click moves the Tab stop too, so the arrows go on from here (the click itself keeps its focus)
    focusRef.current = { r, c }
    pendingRef.current = null
    setFocus({ r, c, seq: ++seqRef.current })
  }, [])

  const focusCell = (r: number, c: number, opts: { extend?: boolean; edit?: boolean } = {}) => {
    if (display.length === 0) return
    const rr = Math.max(0, Math.min(display.length - 1, r))
    const cc = Math.max(0, Math.min(colCount - 1, c))
    const seq = ++seqRef.current
    askedRef.current = false
    pendingRef.current = { seq, edit: !!opts.edit }
    focusRef.current = { r: rr, c: cc }
    setFocus({ r: rr, c: cc, seq })
    if (opts.extend) {
      const cur = selRef.current
      const anchor = cur ? { r0: cur.r0, c0: cur.c0 } : { r0: focus?.r ?? rr, c0: focus?.c ?? cc }
      setSel({ ...anchor, r1: rr, c1: cc })
    } else setSel({ r0: rr, c0: cc, r1: rr, c1: cc })
  }

  /** Enter/F2: what a click on the cell does (open the editor, the picker, toggle the box, open the row read-only). */
  const startEdit = (el: HTMLElement) => {
    const opener = el.querySelector<HTMLElement>('[data-cell-edit]')
    if (!opener) return
    opener.click()
    // a picker opened (select, person, relation): its list takes the focus unless it focused its own field
    requestAnimationFrame(() => {
      const popup = popupOf(el)
      if (popup && !popup.contains(document.activeElement)) popup.querySelector<HTMLElement>('button, input')?.focus()
    })
  }

  useEffect(() => {
    const p = pendingRef.current
    if (!focus || !p || p.seq !== focus.seq) return
    const root = rootRef.current
    if (!root) return
    const el = root.querySelector<HTMLElement>(`[data-cell="${focus.r}:${focus.c}"]`)
    if (!el) {
      // a windowed row outside the rendered range: scroll it to the middle; the range changes and this runs again
      const list = listRef.current
      if (!list) return
      const sc = scrollParent(list)
      const rowTop = list.getBoundingClientRect().top + focus.r * rowH
      if (sc instanceof Window) window.scrollBy(0, rowTop - window.innerHeight / 2)
      else sc.scrollTop += rowTop - sc.getBoundingClientRect().top - sc.clientHeight / 2
      return
    }
    pendingRef.current = null
    el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (p.edit) startEdit(el)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, win.start, win.end])

  // A new row (the buttons, ⌘Enter, Enter on the last row, "Add sub-item"): its title opens for typing
  // once the row arrives. The wait ends by itself after a while.
  useEffect(() => {
    if (!createdRow) return
    if (Date.now() > createdRow.until) {
      onCreatedRowShown?.()
      return
    }
    const i = display.findIndex((d) => d.id === createdRow.id)
    if (i < 0) {
      // it arrived but the view's filters leave it out: say so, or the button seems to do nothing
      if (rows.some((d) => d.id === createdRow.id) && !filtered.some((d) => d.id === createdRow.id)) {
        onCreatedRowShown?.()
        toast({ message: t('table.newRowFiltered') })
      }
      return
    }
    onCreatedRowShown?.()
    if (mayTakeFocus(rootRef.current)) focusCell(i, 0, { edit: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display, createdRow])

  /** Delete/Backspace: empties every cell in the selection (computed rollups are skipped). */
  const clearCells = (r: number, c: number) => {
    const s = selRef.current ?? { r0: r, c0: c, r1: r, c1: c }
    const [ra, rb] = s.r0 <= s.r1 ? [s.r0, s.r1] : [s.r1, s.r0]
    const [ca, cb] = s.c0 <= s.c1 ? [s.c0, s.c1] : [s.c1, s.c0]
    const list: { rowId: string; patch: Record<string, unknown> }[] = []
    for (const row of display.slice(ra, rb + 1)) {
      const patch: Record<string, unknown> = {}
      for (let col = ca; col <= cb; col++) {
        if (col === 0) {
          if (row.title) patch[TITLE_KEY] = ''
          continue
        }
        const f = cols[col - 1]
        // computed and automatic values are never written, nor what a guest only sees
        if (!f || isReadOnlyFieldType(f.type) || (guest && isShownOnlyToGuests(f))) continue
        const empty = f.type === 'checkbox' ? false : null
        if ((row.props[f.id] ?? null) !== empty && row.props[f.id] !== undefined) patch[f.id] = empty
      }
      if (Object.keys(patch).length) list.push({ rowId: row.id, patch })
    }
    if (list.length) handlers.onCommitMany(list)
  }

  /** ⌘A: every cell of the table, and nothing around it (docs/adr/2954-*). */
  const selectTable = () => setSel({ r0: 0, c0: 0, r1: Math.max(0, display.length - 1), c1: colCount - 1 })

  /** Next / previous cell in reading order (Tab), or null at the ends so Tab can leave the table. */
  const stepCell = (r: number, c: number, dir: 1 | -1): { r: number; c: number } | null => {
    let nc = c + dir
    let nr = r
    if (nc >= colCount) {
      nc = 0
      nr++
    } else if (nc < 0) {
      nc = colCount - 1
      nr--
    }
    return nr < 0 || nr >= display.length ? null : { r: nr, c: nc }
  }

  const onGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    // a picker's list is a portal: its keys reach here through React, its cell is the anchor's
    const el = (popoverAnchor(target.closest('[data-cell-popup]')) ?? target).closest<HTMLElement>('[data-cell]')
    if (!el || !rootRef.current?.contains(el)) return
    const ne = e.nativeEvent
    if (ne.isComposing || ne.keyCode === 229) return
    const [cellR, cellC] = (el.dataset.cell ?? '0:0').split(':').map(Number)
    // a move still on its way to the DOM (windowed rows) counts as where the focus is
    const ahead = target === el && pendingRef.current ? focusRef.current : null
    const r = ahead?.r ?? cellR
    const c = ahead?.c ?? cellC
    const m = (id: string) => matchCommand(id, e)

    if (target !== el) {
      // inside a cell: an open text field or a picker. The cell's own handler ran first (React bubbles
      // from the field up to here): Enter saved, Esc cancelled or closed.
      const popup = target.closest<HTMLElement>('[data-cell-popup]')
      const input = target.matches('[data-cell-input]')
      if (m('table.selectAll')) {
        // the text of the field first; once it is all selected (or there is none), the table
        const f = target as HTMLInputElement
        const typed = target.matches('input, textarea')
        if (typed && f.value !== '' && !(f.selectionStart === 0 && f.selectionEnd === f.value.length)) return
        e.preventDefault()
        focusCell(r, c)
        selectTable()
        return
      }
      if (e.key === 'Escape') {
        focusCell(r, c)
        return
      }
      if ((input || popup) && (m('table.nextCell') || m('table.prevCell'))) {
        // leaving the field saves it (blur)
        const n = stepCell(r, c, m('table.nextCell') ? 1 : -1)
        if (!n) return
        e.preventDefault()
        focusCell(n.r, n.c)
        return
      }
      if (input && e.key === 'Enter') {
        if (m('table.newRow')) {
          if (!readOnly) onCreateRow()
          return
        }
        if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
        e.preventDefault()
        if (r >= display.length - 1 && !readOnly) onCreateRow()
        else focusCell(r + 1, c)
        return
      }
      if (popup && (e.key === 'Enter' || e.key === ' ')) {
        // a pick that closes the list (select, person) hands the focus back to the cell; a multi-select stays open
        requestAnimationFrame(() => {
          if (!popupOf(el)) focusCell(r, c)
        })
        return
      }
      if (popup && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const items = [...popup.querySelectorAll<HTMLElement>('button, input')]
        const next = items[items.indexOf(target) + (e.key === 'ArrowDown' ? 1 : -1)]
        if (next) {
          e.preventDefault()
          next.focus()
        }
      }
      return
    }

    const go = (r2: number, c2: number, extend = false) => {
      e.preventDefault()
      focusCell(r2, c2, { extend })
    }
    if (m('table.up')) return go(r - 1, c)
    if (m('table.down')) return go(r + 1, c)
    if (m('table.left')) return go(r, c - 1)
    if (m('table.right')) return go(r, c + 1)
    if (m('table.extendUp')) return go((selRef.current?.r1 ?? r) - 1, selRef.current?.c1 ?? c, true)
    if (m('table.extendDown')) return go((selRef.current?.r1 ?? r) + 1, selRef.current?.c1 ?? c, true)
    if (m('table.extendLeft')) return go(selRef.current?.r1 ?? r, (selRef.current?.c1 ?? c) - 1, true)
    if (m('table.extendRight')) return go(selRef.current?.r1 ?? r, (selRef.current?.c1 ?? c) + 1, true)
    if (m('table.selectAll')) {
      e.preventDefault()
      window.getSelection()?.removeAllRanges()
      selectTable()
      return
    }
    if (m('table.rowStart')) return go(r, 0)
    if (m('table.rowEnd')) return go(r, colCount - 1)
    if (m('table.nextCell') || m('table.prevCell')) {
      const n = stepCell(r, c, m('table.nextCell') ? 1 : -1)
      // at either end Tab leaves the table (no trap)
      if (n) go(n.r, n.c)
      return
    }
    if (m('table.edit')) {
      e.preventDefault()
      if (ahead) focusCell(r, c, { edit: true })
      else startEdit(el)
      return
    }
    if (m('table.toggle')) {
      e.preventDefault()
      const f = c > 0 ? cols[c - 1] : undefined
      const row = display[r]
      if (f?.type === 'votes') startEdit(el)
      else if (!readOnly && row && f?.type === 'checkbox') handlers.onCommitProps(row.id, { [f.id]: !row.props[f.id] })
      return
    }
    if (m('table.clear')) {
      if (readOnly) return
      e.preventDefault()
      if (!askedRef.current) clearCells(r, c)
      return
    }
    if (m('table.newRow')) {
      if (readOnly) return
      e.preventDefault()
      onCreateRow()
      return
    }
    if (m('table.openRow')) {
      const row = display[r]
      if (!row) return
      e.preventDefault()
      openRow(row.id)
      return
    }
    if (e.key === 'Escape') {
      askedRef.current = false
      setSel(null)
    }
  }

  // the Tab stop: the focused cell while its row is rendered, else the first rendered row's title
  const tabPos =
    focus && focus.r >= win.start && focus.r < Math.min(win.end, display.length)
      ? { r: focus.r, c: Math.min(focus.c, colCount - 1) }
      : { r: win.start, c: 0 }

  useEffect(() => {
    const inside = (t: EventTarget | null) => !!rootRef.current && rootRef.current.contains(t as Node)
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) setSel(null)
    }
    const onKey = (e: KeyboardEvent) => {
      // inside the table the grid's own handler decides (Esc in a cell editor keeps the cell selected)
      if (e.key === 'Escape' && !isEditableTarget(e.target) && !inside(e.target)) setSel(null)
      // cells are chosen and the focus is on nothing (a list has closed): still the table's
      if (e.target === document.body && selRef.current && !e.defaultPrevented && matchCommand('table.selectAll', e)) {
        e.preventDefault()
        setSel({ r0: 0, c0: 0, r1: Math.max(0, display.length - 1), c1: cols.length })
      }
    }
    const onCopy = (e: ClipboardEvent) => {
      const s = selRef.current
      if (!s || !e.clipboardData) return
      // text copied in a dialog over the table, whose cells are still chosen
      const over = e.target instanceof Element ? e.target.closest('[aria-modal="true"]') : null
      if (over && !over.contains(rootRef.current)) return
      const multi = s.r0 !== s.r1 || s.c0 !== s.c1
      if (isEditableTarget(e.target) && !multi) return
      if (!multi && (window.getSelection()?.toString() ?? '') !== '') return
      const [ra, rb] = s.r0 <= s.r1 ? [s.r0, s.r1] : [s.r1, s.r0]
      const [ca, cb] = s.c0 <= s.c1 ? [s.c0, s.c1] : [s.c1, s.c0]
      const grid = viewGrid({
        fields: cols,
        rows: display.slice(ra, rb + 1),
        members: handlers.members,
        refs: handlers.refs,
      })
        .slice(1)
        .map((line) => line.slice(ca, cb + 1))
      e.preventDefault()
      e.clipboardData.setData('text/plain', toTsv(grid))
      e.clipboardData.setData('text/html', toHtmlTable(grid))
    }
    const onPaste = (e: ClipboardEvent) => {
      const s = selRef.current
      if (!s || !e.clipboardData || !handlers.onPasteGrid) return
      if (!inside(e.target) && e.target !== document.body) return
      const grid = parseClipboardGrid(e.clipboardData)
      if (!grid || grid.length === 0) return
      const single = grid.length === 1 && grid[0].length === 1
      if (single && isEditableTarget(e.target)) return // normal text paste into an editor
      e.preventDefault()
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      const r = Math.min(s.r0, s.r1)
      const c = Math.min(s.c0, s.c1)
      // an open field was saved by the blur; the keyboard (undo, the arrows) goes on from the cell
      rootRef.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`)?.focus({ preventScroll: true })
      handlers.onPasteGrid(grid, display, cols, r, c)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    document.addEventListener('copy', onCopy)
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('paste', onPaste)
    }
  }, [cols, display, handlers])

  const above = held >= 0 && held < win.start
  const below = held >= win.end
  const drawn = (above || below ? [held] : []).concat(Array.from({ length: Math.max(0, Math.min(win.end, display.length) - win.start) }, (_, i) => win.start + i))
  if (below) drawn.push(drawn.shift()!)

  // Inside a page the button stands under the table and shows on hover (index.css .nd-dbview): in the frame
  // its hidden line would look like an empty row.
  const embedded = !!useContext(CollectionEmbedContext) && !readOnly
  const endsAtRows = readOnly || embedded
  const newRow = (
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
  )

  return (
    <InGridContext.Provider value={true}>
      <div
        ref={rootRef}
        role="grid"
        aria-label={view.name}
        aria-rowcount={display.length + 1}
        aria-multiselectable="true"
        aria-readonly={readOnly || undefined}
        onKeyDown={onGridKeyDown}
        onFocus={(e) => {
          const at = (e.target as HTMLElement).closest<HTMLElement>('[data-cell]')?.dataset.cell
          if (windowed) setHeldId((at && display[Number(at.split(':')[0])]?.id) || null)
        }}
        onBlur={(e) => {
          // another window in front takes the focus from the page, not from the cell
          if (heldId && !e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.contains(document.activeElement)) setHeldId(null)
        }}
      >
        {/* Header in its own strip: sticky to the page while the rows scroll under it. It cannot sit in
            the rows' horizontal scroller (overflow-x makes that the sticky container, which never scrolls
            vertically), so it clips and follows the rows' scrollLeft instead (docs/adr/1322-*). */}
        <div
          ref={headScrollRef}
          role="rowgroup"
          className="nd-wide-scroll sticky top-0 z-10 overflow-x-hidden bg-app"
          onWheel={(e) => {
            // a sideways trackpad swipe over the header scrolls the rows
            if (bodyScrollRef.current && e.deltaX) bodyScrollRef.current.scrollLeft += e.deltaX
          }}
        >
          <div
            role="row"
            aria-rowindex={1}
            className="nd-grid-head grid overflow-clip"
            style={{ ...gridStyle, minWidth: gridMinWidth }}
          >
            <div
              data-col={0}
              role="columnheader"
              aria-colindex={1}
              className="relative flex min-w-0 items-center px-2 py-1.5 pointer-coarse:min-h-11"
            >
              <span className="truncate">{t('table.title')}</span>
              {resizeHandle(0, t('table.title'))}
            </div>
            {cols.map((f, ci) => {
              const s = sortFor(f.id)
              // Sorts are saved on the view: the header is static for whoever may not change it.
              // The resize handle sits next to the sort button (a handle inside a button would be a
              // control inside a control); their widths stay on this screen.
              return (
                <div
                  key={f.id}
                  data-col={ci + 1}
                  role="columnheader"
                  aria-colindex={ci + 2}
                  aria-sort={s ? (s.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className="relative flex min-w-0"
                >
                  {setupLocked ? (
                    <div className={`flex min-w-0 flex-1 items-center gap-1 px-2 py-1.5 ${endsAtRight(f) ? 'justify-end' : ''}`}>
                      <span className="truncate">{f.name}</span>
                      {s && (s.dir === 'asc' ? <ArrowUpIcon size={12} className="shrink-0 text-accent" /> : <ArrowDownIcon size={12} className="shrink-0 text-accent" />)}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggleSort(f.id)}
                      className={`flex min-w-0 flex-1 items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1.5 -outline-offset-2 hover:bg-hover hover:text-ink ${endsAtRight(f) ? 'justify-end' : 'text-left'}`}
                      title={t('table.clickToSort')}
                    >
                      <span className="truncate">{f.name}</span>
                      {s && (s.dir === 'asc' ? <ArrowUpIcon size={12} className="shrink-0 text-accent" /> : <ArrowDownIcon size={12} className="shrink-0 text-accent" />)}
                    </button>
                  )}
                  {resizeHandle(ci + 1, f.name)}
                </div>
              )
            })}
            {setupLocked ? (
              <div role="presentation" />
            ) : (
              <div role="columnheader" className="flex">
                <button
                  type="button"
                  onClick={onOpenFields}
                  aria-label={t('fields.title')}
                  title={t('fields.title')}
                  data-print-hide
                  className="flex w-full items-center justify-center rounded-[var(--radius-sm)] py-1.5 -outline-offset-2 hover:bg-hover hover:text-ink"
                >
                  <PlusIcon size={15} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div
          ref={bodyScrollRef}
          className="nd-wide-scroll overflow-x-auto"
          onScroll={(e) => {
            if (headScrollRef.current) headScrollRef.current.scrollLeft = e.currentTarget.scrollLeft
          }}
        >
          {/* the width is on the content, not on the scroller, which runs out into the page's margins */}
          <div className="pt-0.5" style={{ minWidth: gridMinWidth }}>
            {/* rows */}
            <div
              ref={listRef}
              role="rowgroup"
              style={{ paddingTop: above ? held * rowH : win.padTop, paddingBottom: below ? (display.length - held - 1) * rowH : win.padBottom }}
            >
              {drawn.map((i) => (
                <TableRow
                  key={display[i].id}
                  row={display[i]}
                  rowIndex={i}
                  gap={i === held && above ? (win.start - held - 1) * rowH : 0}
                  gapBefore={i === held && below ? (held - win.end) * rowH : 0}
                  cols={cols}
                  gridStyle={gridStyle}
                  handlers={handlers}
                  sel={sel}
                  tabCell={tabPos.r === i ? tabPos.c : null}
                  onCellDown={onCellDown}
                  onAsked={onAsked}
                  tree={rowTree(display[i])}
                />
              ))}
            </div>

            {rows.length === 0 && empty}
            {display.length === 0 && !(rows.length === 0 && empty) && (
              <div className="px-2 py-3 text-sm text-sub">
                {rows.length === 0 ? t('table.noRows') : t('table.noMatches')}
              </div>
            )}

            {!endsAtRows && !(rows.length === 0 && empty) && newRow}
          </div>
        </div>
        {embedded && newRow}
      </div>
    </InGridContext.Provider>
  )
}
