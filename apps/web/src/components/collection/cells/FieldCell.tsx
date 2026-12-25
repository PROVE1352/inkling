import { useRef, useState } from 'react'
import type { CollectionField, MemberDTO } from '@inkling/shared'
import { HIDDEN_RELATION_TARGET, isPersonLikeType, isReadOnlyFieldType, phoneHref } from '@inkling/shared'
import { useT } from '../../../i18n'
import { useIsGuest } from '../../../lib/useGuest'
import { CheckIcon, ExternalLinkIcon } from '../../Icons'
import { FieldValue, FormulaValue, OptionBadge } from './FieldValue'
import { useCollectionReadOnly } from '../readOnlyContext'
import { useCellTabIndex } from '../gridContext'
import { CellPopup } from './CellPopup'
import { EmptyMark } from './EmptyMark'
import { RelationCell, RollupValue } from './RelationCell'
import { VoteCell } from './VoteCell'
import { useParams } from 'react-router'
import { agentPropKey, cellAgent, connectionLabel, useAgentConnections } from '../../../teamAgentsApi'

// as tall as its row: a click under a short value in a row made tall by another cell opens this one too
const CELL_BTN =
  'flex h-full min-h-[30px] w-full items-start gap-1 px-2 py-[5px] text-left text-sm hover:bg-hover'

const EDIT_INPUT =
  'min-h-[30px] w-full bg-app px-2 py-1 text-sm text-ink outline-none ring-1 ring-inset ring-accent rounded-sm'

export type FieldCellProps = {
  field: CollectionField
  value: unknown
  members?: MemberDTO[]
  onCommit: (value: unknown) => void
  // Add a select/multiSelect option → returns the new optionId (fields PUT). Omit to hide the add UI.
  onAddOption?: (name: string) => string
  // Display only (page edit lock, docs/adr/0970-*). Also on inside a read-only CollectionView.
  readOnly?: boolean
  /** The row's props: a person cell reads its agent next to it (`agent:<fieldId>`, docs/adr/1861-*). */
  rowProps?: Record<string, unknown>
  /** Several keys at once (person + agent). Without it the person cell offers people only. */
  onCommitPatch?: (patch: Record<string, unknown>) => void
  /** The row's id: the "Parent item" (sub-items) cell leaves the row itself out of its picker. */
  rowId?: string
  /** The row's title, for the name of a votes button. */
  rowTitle?: string
  /** A votes cell on the row's own page names everybody who voted. */
  onRowPage?: boolean
}

// ---------------------------------------------------------------------------
// text / url / number
// ---------------------------------------------------------------------------

function TextCell({ field, value, onCommit }: FieldCellProps) {
  const tabIndex = useCellTabIndex()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const start = () => {
    setDraft(value == null ? '' : String(value))
    setEditing(true)
  }

  const commit = () => {
    setEditing(false)
    const t = draft.trim()
    if (field.type === 'number') {
      if (t === '') {
        if (value != null) onCommit(null)
        return
      }
      const n = Number(t)
      if (Number.isNaN(n)) return
      if (n !== value) onCommit(n)
      return
    }
    const cur = value == null ? '' : String(value)
    if (t === cur) return
    onCommit(t === '' ? null : t)
  }

  if (editing) {
    return (
      <input
        autoFocus
        type={field.type === 'number' ? 'number' : field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
        data-cell-input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // Enter that ends a Korean/Japanese syllable is not "save"
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setEditing(false)
          }
        }}
        className={EDIT_INPUT}
      />
    )
  }

  const linked = field.type === 'url' || field.type === 'email' || field.type === 'phone'
  const text = value == null ? '' : String(value)
  // email / phone: a click edits like the other text cells; the small link next to the value opens it
  const href = text && field.type === 'email' ? `mailto:${text.trim()}` : text && field.type === 'phone' ? phoneHref(text) : null
  const btn = (
    <button type="button" data-cell-edit tabIndex={tabIndex} onClick={start} className={CELL_BTN}>
      {text === '' ? (
        <EmptyMark />
      ) : (
        // one line with an ellipsis; the whole value on hover
        <span className={`truncate ${linked ? 'text-accent' : 'text-ink'}`} title={text}>
          {text}
        </span>
      )}
    </button>
  )
  if (!href) return btn
  return (
    <div className="group/link relative flex min-w-0 items-center">
      {btn}
      <a
        href={href}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        aria-label={text}
        title={text}
        className="absolute right-1 rounded bg-app p-0.5 text-sub opacity-0 hover:text-accent group-hover/link:opacity-100"
      >
        <ExternalLinkIcon size={12} />
      </a>
    </div>
  )
}

// ---------------------------------------------------------------------------
// date
// ---------------------------------------------------------------------------

function DateCell({ value, onCommit }: FieldCellProps) {
  const tabIndex = useCellTabIndex()
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <input
        autoFocus
        type="date"
        data-cell-input
        defaultValue={value ? String(value) : ''}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            setEditing(false)
          }
        }}
        onChange={(e) => {
          const v = e.target.value
          onCommit(v === '' ? null : v)
        }}
        className={EDIT_INPUT}
      />
    )
  }
  return (
    <button type="button" data-cell-edit tabIndex={tabIndex} onClick={() => setEditing(true)} className={CELL_BTN}>
      {value ? (
        <span className="text-ink">{String(value)}</span>
      ) : (
        <EmptyMark />
      )}
    </button>
  )
}

// ---------------------------------------------------------------------------
// checkbox
// ---------------------------------------------------------------------------

// 4px corners like the app's own checkboxes (index.css): the bare `rounded` is 7px, a circle at this size
function CheckboxCell({ value, onCommit }: FieldCellProps) {
  const tabIndex = useCellTabIndex()
  return (
    <div className="flex min-h-[30px] w-full items-center px-2">
      <button
        type="button"
        data-cell-edit
        tabIndex={tabIndex}
        aria-pressed={!!value}
        onClick={() => onCommit(!value)}
        className={`inline-flex h-4 w-4 items-center justify-center rounded-[4px] border ${
          value ? 'border-accent bg-accent text-white' : 'border-line hover:border-sub'
        }`}
      >
        {value ? <CheckIcon size={12} /> : null}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// select
// ---------------------------------------------------------------------------

function SelectCell({ field, value, onCommit, onAddOption }: FieldCellProps) {
  const t = useT()
  const tabIndex = useCellTabIndex()
  const [open, setOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const options = field.options ?? []

  const pick = (id: string | null) => {
    onCommit(id)
    setOpen(false)
  }
  const add = () => {
    const name = newName.trim()
    if (!name || !onAddOption) return
    const id = onAddOption(name)
    setNewName('')
    onCommit(id)
    setOpen(false)
  }

  return (
    <div ref={ref} className="h-full">
      <button type="button" data-cell-edit tabIndex={tabIndex} aria-expanded={open} onClick={() => setOpen((v) => !v)} className={CELL_BTN}>
        {value ? (
          <OptionBadge field={field} optionId={String(value)} />
        ) : (
          <EmptyMark />
        )}
      </button>
      {open && (
        <CellPopup anchorRef={ref} onClose={() => setOpen(false)} className="w-56">
          {!!value && (
            <button
              type="button"
              onClick={() => pick(null)}
              className="nd-menu-row mb-1 w-full py-1 text-left text-xs text-sub hover:bg-hover"
            >
              {t('cell.clear')}
            </button>
          )}
          <div className="nd-scroll max-h-52">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => pick(o.id)}
                className="nd-menu-row flex w-full items-center justify-between gap-2 py-1 text-left hover:bg-hover"
              >
                <OptionBadge field={field} optionId={o.id} />
                {value === o.id && <CheckIcon size={13} />}
              </button>
            ))}
            {options.length === 0 && (
              <p className="px-2 py-1 text-xs text-sub">{t('cell.noOptions')}</p>
            )}
          </div>
          {onAddOption && (
            <div className="mt-1 flex gap-1 border-t border-line pt-1">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    add()
                  }
                }}
                placeholder={t('fields.addOption')}
                className="min-w-0 flex-1 rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              />
              <button
                type="button"
                onClick={add}
                className="rounded bg-accent px-2 py-1 text-xs text-white hover:opacity-90"
              >
                {t('common.add')}
              </button>
            </div>
          )}
        </CellPopup>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// multiSelect
// ---------------------------------------------------------------------------

function MultiSelectCell({ field, value, onCommit, onAddOption }: FieldCellProps) {
  const t = useT()
  const tabIndex = useCellTabIndex()
  const [open, setOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const options = field.options ?? []
  const selected: string[] = Array.isArray(value) ? (value as string[]) : []

  const toggle = (id: string) => {
    const next = selected.includes(id)
      ? selected.filter((x) => x !== id)
      : [...selected, id]
    onCommit(next.length ? next : null)
  }
  const add = () => {
    const name = newName.trim()
    if (!name || !onAddOption) return
    const id = onAddOption(name)
    setNewName('')
    onCommit([...selected, id])
  }

  return (
    <div ref={ref} className="h-full">
      <button type="button" data-cell-edit tabIndex={tabIndex} aria-expanded={open} onClick={() => setOpen((v) => !v)} className={CELL_BTN}>
        {selected.length ? (
          <span className="flex flex-wrap gap-1">
            {selected.map((id) => (
              <OptionBadge key={id} field={field} optionId={id} />
            ))}
          </span>
        ) : (
          <EmptyMark />
        )}
      </button>
      {open && (
        <CellPopup anchorRef={ref} onClose={() => setOpen(false)} className="w-56">
          <div className="nd-scroll max-h-52">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => toggle(o.id)}
                className="nd-menu-row flex w-full items-center justify-between gap-2 py-1 text-left hover:bg-hover"
              >
                <OptionBadge field={field} optionId={o.id} />
                {selected.includes(o.id) && <CheckIcon size={13} />}
              </button>
            ))}
            {options.length === 0 && (
              <p className="px-2 py-1 text-xs text-sub">{t('cell.noOptions')}</p>
            )}
          </div>
          {onAddOption && (
            <div className="mt-1 flex gap-1 border-t border-line pt-1">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    add()
                  }
                }}
                placeholder={t('fields.addOption')}
                className="min-w-0 flex-1 rounded border border-line bg-app px-1.5 py-1 text-xs text-ink outline-none focus-visible:border-accent"
              />
              <button
                type="button"
                onClick={add}
                className="rounded bg-accent px-2 py-1 text-xs text-white hover:opacity-90"
              >
                {t('common.add')}
              </button>
            </div>
          )}
        </CellPopup>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// person
// ---------------------------------------------------------------------------

function PersonCell({ field, value, members, onCommit, rowProps, onCommitPatch }: FieldCellProps) {
  const t = useT()
  const tabIndex = useCellTabIndex()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const list = members ?? []
  // A person's agent connection next to the cell (docs/adr/1861-*, 1864-*); only offered where the
  // caller can write both keys at once.
  const { wsId } = useParams()
  const connections = useAgentConnections(onCommitPatch ? wsId : undefined)
  const agent = cellAgent(rowProps, field.id, connections.data)

  const pick = (id: string | null) => {
    // picking a person (again) takes the cell back from their agent
    if (onCommitPatch && rowProps?.[agentPropKey(field.id)] !== undefined) onCommitPatch({ [field.id]: id, [agentPropKey(field.id)]: null })
    else onCommit(id)
    setOpen(false)
  }
  const pickAgent = (userId: string, agentRef: string) => {
    onCommitPatch?.({ [field.id]: userId, [agentPropKey(field.id)]: agentRef })
    setOpen(false)
  }

  return (
    <div ref={ref} className="h-full">
      <button type="button" data-cell-edit tabIndex={tabIndex} aria-expanded={open} onClick={() => setOpen((v) => !v)} className={CELL_BTN}>
        {value ? (
          <FieldValue field={field} value={value} members={members} />
        ) : (
          <EmptyMark />
        )}
        {agent && <span className="truncate text-xs text-sub" data-testid="cell-agent">→ {agent.client}</span>}
      </button>
      {open && (
        <CellPopup anchorRef={ref} onClose={() => setOpen(false)} className="w-56">
          {!!value && (
            <button
              type="button"
              onClick={() => pick(null)}
              className="nd-menu-row mb-1 w-full py-1 text-left text-xs text-sub hover:bg-hover"
            >
              {t('cell.clear')}
            </button>
          )}
          <div className="nd-scroll max-h-52">
            {list.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => pick(m.id)}
                className="nd-menu-row flex w-full items-center justify-between gap-2 py-1 text-left text-sm hover:bg-hover"
              >
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft text-xs font-medium text-accent">
                    {m.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="truncate text-ink">{m.name}</span>
                </span>
                {value === m.id && !agent && <CheckIcon size={13} />}
              </button>
            )).flatMap((el, i) => {
              const m = list[i]
              const agents = (connections.data ?? []).filter((c) => c.userId === m.id)
              return [
                el,
                ...agents.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    title={t('teamAgents.assignAgent')}
                    onClick={() => pickAgent(m.id, c.ref)}
                    className="nd-menu-row flex w-full items-center justify-between gap-2 py-1 pl-8 pr-2 text-left text-xs text-sub hover:bg-hover hover:text-ink"
                  >
                    <span className="truncate">{connectionLabel(c)}</span>
                    {agent?.key === c.key && <CheckIcon size={12} />}
                  </button>
                )),
              ]
            })}
            {list.length === 0 && (
              <p className="px-2 py-1 text-xs text-sub">{t('cell.noMembers')}</p>
            )}
          </div>
        </CellPopup>
      )}
    </div>
  )
}

function DisplayCell(props: FieldCellProps) {
  const v = props.value
  if (props.field.type !== 'checkbox' && (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))) {
    return (
      <div className="flex min-h-[30px] w-full min-w-0 items-center px-2 py-1">
        <EmptyMark />
      </div>
    )
  }
  return (
    <div className="flex min-h-[30px] w-full min-w-0 items-center px-2 py-1">
      <FieldValue
        field={props.field}
        value={props.value}
        members={props.members}
        rowProps={isPersonLikeType(props.field.type) ? props.rowProps : undefined}
      />
    </div>
  )
}

/**
 * Guests cannot read the member list, so they get no person picker (names come from the
 * collection response's `people`). Only person cells ask, not every cell of the grid.
 */
function PersonOrDisplayCell(props: FieldCellProps) {
  const guest = useIsGuest()
  return guest ? <DisplayCell {...props} /> : <PersonCell {...props} />
}

// Dispatches to the inline cell editor for each field type.
export function FieldCell(props: FieldCellProps) {
  const ctxReadOnly = useCollectionReadOnly()
  const type = props.field.type
  // a vote is not an edit: also in a locked database (docs/adr/2901-*)
  if (type === 'votes') {
    return (
      <VoteCell field={props.field} rowId={props.rowId} rowTitle={props.rowTitle} props={props.rowProps} members={props.members} place={props.onRowPage ? 'page' : 'cell'} />
    )
  }
  // automatic values (created/edited time and by, ID) are never written: display only, no editor
  if (props.readOnly || ctxReadOnly || (isReadOnlyFieldType(type) && type !== 'formula' && type !== 'rollup')) {
    return <DisplayCell {...props} />
  }
  switch (type) {
    case 'checkbox':
      return <CheckboxCell {...props} />
    case 'select':
      return <SelectCell {...props} />
    case 'multiSelect':
      return <MultiSelectCell {...props} />
    case 'person':
      return <PersonOrDisplayCell {...props} />
    case 'date':
      return <DateCell {...props} />
    case 'relation':
      // a guest has nothing to pick from a database they cannot open
      if (props.field.relation?.targetPageId === HIDDEN_RELATION_TARGET) return <DisplayCell {...props} />
      return <RelationCell field={props.field} value={props.value} onCommit={props.onCommit} rowId={props.rowId} />
    case 'formula':
      // computed (server and web, docs/adr/1823-*) — read-only
      return (
        <div className="flex min-h-[30px] w-full items-center px-2 py-1">
          <FormulaValue value={props.value} />
        </div>
      )
    case 'rollup':
      // computed on the server — read-only
      return (
        <div className="flex min-h-[30px] w-full items-center px-2 py-1">
          <RollupValue value={props.value} />
        </div>
      )
    default:
      return <TextCell {...props} />
  }
}
