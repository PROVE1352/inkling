import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { CollectionField, MemberDTO, RowHistoryCallDTO, RowHistoryCellDTO, RowHistoryRowDTO } from '@inkling/shared'
import { useT } from '../../i18n'
import { callCanUndo, callIsOneCell, rowCanUndo, undoMessage } from '../../lib/rowHistory'
import { useRowHistory, useUndoRows } from '../../lib/rowHistoryApi'
import type { UndoVars } from '../../lib/rowHistoryApi'
import { relativeTime } from '../../lib/time'
import { toast } from '../../lib/toast'
import { ArrowRightIcon, RestoreIcon } from '../Icons'
import { Modal } from '../Modal'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { FieldValue } from './cells/FieldValue'

/**
 * What was done to a row, or to the rows of a database: one block per call (a person's edit, a paste, one
 * tool call of an agent, one automation run), each value old and new, with undo for a value, a row or the
 * whole call (docs/adr/2820-* .. 2823-*). Values someone changed since say so and have no button.
 */
export function RowHistoryModal({
  open,
  onClose,
  pageId,
  collectionId,
  fields,
  members,
  readOnly,
  lead,
}: {
  open: boolean
  onClose: () => void
  /** a row, or the database itself */
  pageId: string
  collectionId: string
  fields: CollectionField[]
  members?: MemberDTO[]
  /** the page's edit lock: read only, no undo */
  readOnly?: boolean
  /** above the changes */
  lead?: ReactNode
}) {
  const t = useT()
  const history = useRowHistory(pageId, open)
  const undo = useUndoRows(pageId, collectionId)
  const single = pageId !== collectionId
  // the keyboard goes into the dialog and back to the button that opened it
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const from = document.activeElement
    body.current?.focus()
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus()
    }
  }, [open])
  const calls = history.data?.pages.flatMap((p) => p.calls) ?? []

  const run = (vars: UndoVars, redo = false) =>
    undo.mutate(vars, {
      onSuccess: (r) =>
        toast({
          message: undoMessage(r, t),
          wrap: true,
          duration: 8000,
          ...(r.undoCall && !redo ? { actionLabel: t('rowHistory.redo'), onAction: () => run({ call: r.undoCall! }, true) } : {}),
        }),
      onError: (e) => toast({ message: (e as Error).message, wrap: true }),
    })

  return (
    <Modal open={open} onClose={onClose} size="lg" title={single ? t('rowHistory.titleRow') : t('rowHistory.titleDatabase')}>
      <div ref={body} tabIndex={-1} className="outline-none">
        {lead}
        {history.data?.pages[0]?.behind && (
          <p role="status" className="mb-4 text-sm text-sub">
            {t('rowHistory.behind')}
          </p>
        )}
        {history.isLoading ? (
          <div className="flex justify-center py-10">
            <Spinner size={18} />
          </div>
        ) : history.isError ? (
          <p className="py-10 text-center text-sm text-red-600">{t('rowHistory.loadFailed')}</p>
        ) : calls.length === 0 ? history.data?.pages[0]?.behind ? null : (
          <p className="py-10 text-center text-sm text-sub">{t('rowHistory.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-5" aria-busy={undo.isPending}>
            {calls.map((c) => (
              <CallBlock key={c.call} c={c} single={single} fields={fields} members={members} busy={undo.isPending} onUndo={readOnly ? undefined : run} />
            ))}
          </ul>
        )}
        {history.hasNextPage && (
          <Button variant="quiet" className="mt-4 w-full" busy={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {t('rowHistory.more')}
          </Button>
        )}
      </div>
    </Modal>
  )
}

function CallBlock({
  c,
  single,
  fields,
  members,
  busy,
  onUndo,
}: {
  c: RowHistoryCallDTO
  single: boolean
  fields: CollectionField[]
  members?: MemberDTO[]
  busy: boolean
  onUndo?: (vars: UndoVars) => void
}) {
  const t = useT()
  const name = c.actor?.name ?? t('rowHistory.unknown')
  // a personal API token has no client name of its own
  const client = c.via ?? (c.source === 'api' ? 'API' : null)
  const who = client ? t('history.byVia', { name, client }) : name
  const whole = onUndo && !callIsOneCell(c) && !(c.rowCount === 1 && c.rows[0].event !== 'changed') && callCanUndo(c)
  return (
    <li data-row-call={c.call}>
      <div className="flex min-h-7 items-center gap-2 text-xs text-sub">
        <span className="min-w-0 truncate font-medium text-ink">{who}</span>
        <time className="shrink-0" dateTime={c.at} title={new Date(c.at).toLocaleString()}>
          {relativeTime(c.at)}
        </time>
        {(c.undoOf || c.undone) && <span className="shrink-0 rounded bg-hover px-1.5 py-0.5">{c.undone ? t('rowHistory.undone') : t('rowHistory.isUndo')}</span>}
        <span className="flex-1" />
        {whole && <UndoButton label={t('rowHistory.undoAll')} title={t('rowHistory.undoAllLabel', { name: who })} disabled={busy} onClick={() => onUndo({ call: c.call })} />}
      </div>
      <ul className="mt-1 flex flex-col gap-2">
        {c.rows.map((r) => (
          <RowBlock key={r.pageId} r={r} call={c.call} single={single} fields={fields} members={members} busy={busy} onUndo={onUndo} />
        ))}
      </ul>
      {c.rowCount > c.rows.length && <p className="mt-1.5 text-xs text-sub">{t('rowHistory.moreRows', { count: c.rowCount - c.rows.length })}</p>}
    </li>
  )
}

function RowBlock({
  r,
  call,
  single,
  fields,
  members,
  busy,
  onUndo,
}: {
  r: RowHistoryRowDTO
  call: string
  single: boolean
  fields: CollectionField[]
  members?: MemberDTO[]
  busy: boolean
  onUndo?: (vars: UndoVars) => void
}) {
  const t = useT()
  const title = r.title.trim() || t('rowHistory.untitled')
  const event = r.event === 'changed' ? null : t(`rowHistory.${r.event}`)
  return (
    <li className="rounded-lg bg-hover px-3 py-1.5">
      {(!single || event) && (
        <div className="flex min-h-8 items-center gap-2 text-sm">
          {!single && <span className="min-w-0 truncate font-medium text-ink">{title}</span>}
          {event && <span className={single ? 'text-ink' : 'shrink-0 text-xs text-sub'}>{event}</span>}
          {r.trashed && r.event !== 'trashed' && <span className="shrink-0 text-xs text-sub">{t('rowHistory.inTrash')}</span>}
          <span className="flex-1" />
          {/* on its own page a row is moved to the trash from the page menu, not from here */}
          {event && onUndo && rowCanUndo(r) && !(single && !r.trashed) && <UndoButton label={t('rowHistory.undo')} title={t('rowHistory.undoRow', { title })} disabled={busy} onClick={() => onUndo({ call, rowId: r.pageId })} />}
        </div>
      )}
      {r.cells.map((cell) => (
        <CellLine
          key={cell.fieldId}
          cell={cell}
          field={fields.find((f) => f.id === cell.fieldId)}
          members={members}
          busy={busy}
          onUndo={onUndo && !r.trashed && !cell.blocked ? () => onUndo({ call, rowId: r.pageId, fields: [cell.fieldId] }) : undefined}
        />
      ))}
      {!!r.deletedProperties && <p className="py-1 text-xs text-sub">{t('rowHistory.deletedProps', { count: r.deletedProperties })}</p>}
    </li>
  )
}

function CellLine({ cell, field, members, busy, onUndo }: { cell: RowHistoryCellDTO; field?: CollectionField; members?: MemberDTO[]; busy: boolean; onUndo?: () => void }) {
  const t = useT()
  const name = cell.type === 'title' ? t('rowHistory.rowTitle') : cell.name
  return (
    <div className="flex min-h-8 items-center gap-x-3 py-0.5 text-sm" data-row-cell={cell.fieldId}>
      <div className="flex min-w-0 flex-1 flex-col gap-x-3 sm:flex-row sm:items-center">
        <span className="shrink-0 truncate text-xs text-sub sm:w-28" title={name}>
          {name}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <Side cell={cell} side="before" field={field} members={members} />
          <ArrowRightIcon size={14} className="shrink-0 text-sub" aria-hidden />
          <span className="sr-only">{t('rowHistory.to')}</span>
          <Side cell={cell} side="after" field={field} members={members} />
        </span>
      </div>
      {onUndo ? (
        <UndoButton label={t('rowHistory.undo')} title={t('rowHistory.undoCell', { name })} disabled={busy} onClick={onUndo} />
      ) : (
        cell.blocked && <span className="shrink-0 text-xs text-sub">{t(`rowHistory.reason.${cell.blocked}` as 'rowHistory.reason.changed')}</span>
      )}
    </div>
  )
}

/** One side of a change: options and ticks drawn as in the table, everything else as text. */
function Side({ cell, side, field, members }: { cell: RowHistoryCellDTO; side: 'before' | 'after'; field?: CollectionField; members?: MemberDTO[] }) {
  const t = useT()
  const text = side === 'before' ? cell.beforeText : cell.afterText
  const tone = side === 'before' ? 'text-sub' : 'text-ink'
  if (field && field.type === cell.type && field.type === 'checkbox') return <FieldValue field={field} value={cell[side]} members={members} />
  if (!text) return <span className="text-xs text-sub">{cell.gone?.includes(side) ? t('rowHistory.gone') : t('rowHistory.blank')}</span>
  if (field && field.type === cell.type && (field.type === 'select' || field.type === 'multiSelect')) return <FieldValue field={field} value={cell[side]} members={members} />
  return (
    <span className={`line-clamp-3 min-w-0 max-w-full break-words ${tone}`} title={text}>
      {text}
    </span>
  )
}

function UndoButton({ label, title, disabled, onClick }: { label: string; title: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button size="sm" variant="quiet" icon={<RestoreIcon size={14} />} onClick={onClick} disabled={disabled} aria-label={title} title={title} className="shrink-0">
      {label}
    </Button>
  )
}
