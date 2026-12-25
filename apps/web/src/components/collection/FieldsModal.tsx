import { useEffect, useRef, useState } from 'react'
import type { CollectionField, FieldType, SelectOption } from '@inkling/shared'
import { isAutoFieldType } from '@inkling/shared'
import { useT } from '../../i18n'
import {
  OPTION_COLORS,
  OPTION_COLOR_LABEL,
  OPTION_DOT_CLASS,
} from '../../lib/optionColors'
import type { OptionColor } from '../../lib/optionColors'
import { askConfirm } from '../../lib/confirm'
import { fieldConflicts, rebase } from '../../lib/fieldConflicts'
import { useFieldsCheck } from '../../lib/fieldsCheck'
import { useDismiss } from '../../lib/useDismiss'
import { ConfirmPopover } from '../ConfirmPopover'
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, PlusIcon, TrashIcon, XIcon } from '../Icons'
import { FieldChangeNote } from './FieldChangeNote'
import { FormulaEditor, RelationEditor, RollupEditor, UniqueIdEditor, uniqueIdPrefixValid, VotesEditor } from './FieldConfigEditors'
import { FIELD_TYPE_LABEL as TYPE_LABEL } from './strings'

const TYPE_ORDER: FieldType[] = [
  'text',
  'number',
  'select',
  'multiSelect',
  'date',
  'checkbox',
  'person',
  'votes',
  'url',
  'email',
  'phone',
  'relation',
  'rollup',
  'formula',
  // automatic values (docs/adr/2140-*)
  'createdTime',
  'editedTime',
  'createdBy',
  'editedBy',
  'uniqueId',
]

/** Types with something to set (or say) under their line. */
function hasDetails(type: FieldType): boolean {
  return (
    type === 'select' ||
    type === 'multiSelect' ||
    type === 'relation' ||
    type === 'rollup' ||
    type === 'formula' ||
    isAutoFieldType(type)
  )
}

/** relation needs a target, rollup needs a configuration — otherwise the server rejects it */
function isIncomplete(f: CollectionField): boolean {
  return (
    (f.type === 'relation' && !f.relation?.targetPageId) ||
    (f.type === 'rollup' && !f.rollup) ||
    (f.type === 'formula' && !f.formula?.expression.trim()) ||
    (f.type === 'uniqueId' && !uniqueIdPrefixValid(f.uniqueId?.prefix ?? ''))
  )
}

function newId(): string {
  return crypto.randomUUID().slice(0, 8)
}

function OptionEditor({
  options,
  onChange,
}: {
  options: SelectOption[]
  onChange: (next: SelectOption[]) => void
}) {
  const t = useT()
  const [colorFor, setColorFor] = useState<string | null>(null)

  const update = (id: string, patch: Partial<SelectOption>) =>
    onChange(options.map((o) => (o.id === id ? { ...o, ...patch } : o)))
  const remove = (id: string) => onChange(options.filter((o) => o.id !== id))
  const add = () =>
    onChange([...options, { id: newId(), name: t('fields.defaultOptionName'), color: 'gray' }])

  return (
    <div className="mt-2 rounded-md border border-line p-2">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-sub">
        {t('fields.options')}
      </div>
      <div className="flex flex-col gap-1">
        {options.map((o) => (
          <div key={o.id} className="flex items-center gap-1.5">
            <div className="relative">
              <button
                type="button"
                onClick={() => setColorFor((v) => (v === o.id ? null : o.id))}
                aria-label={t('fields.color')}
                title={OPTION_COLOR_LABEL[o.color]}
                className={`h-4 w-4 rounded-full ${OPTION_DOT_CLASS[o.color]}`}
              />
              {colorFor === o.id && (
                <div className="nd-pop nd-menu absolute left-0 top-full z-10 mt-1 origin-top-left flex w-max gap-1">
                  {OPTION_COLORS.map((c: OptionColor) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        update(o.id, { color: c })
                        setColorFor(null)
                      }}
                      aria-label={OPTION_COLOR_LABEL[c]}
                      title={OPTION_COLOR_LABEL[c]}
                      className={`h-5 w-5 rounded-full ${OPTION_DOT_CLASS[c]} ${
                        o.color === c ? 'ring-2 ring-accent ring-offset-1' : ''
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
            <input
              value={o.name}
              onChange={(e) => update(o.id, { name: e.target.value })}
              className="min-w-0 flex-1 rounded border border-line bg-app px-1.5 py-1 text-sm text-ink outline-none focus-visible:border-accent"
            />
            <button
              type="button"
              onClick={() => remove(o.id)}
              aria-label={t('fields.deleteOption')}
              className="rounded p-1 text-sub hover:bg-hover hover:text-red-600"
            >
              <XIcon size={14} />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={add}
        className="mt-1.5 flex items-center gap-1 rounded px-1.5 py-1 text-xs text-sub hover:bg-hover hover:text-ink"
      >
        <PlusIcon size={13} /> {t('fields.addOption')}
      </button>
    </div>
  )
}

export function FieldsModal({
  open,
  onClose,
  fields,
  onSave,
  saving,
  wsId,
  pageId,
  error,
  votedIn,
}: {
  open: boolean
  onClose: () => void
  fields: CollectionField[]
  /** `base`: the list the draft started from, so what others saved meanwhile stays (docs/adr/2720-*) */
  onSave: (fields: CollectionField[], base: CollectionField[]) => void
  saving?: boolean
  /** needed by the relation/rollup editors */
  wsId: string
  pageId: string
  /** why the last save failed: a server validation message, or properties someone else changed too */
  error?: Error | null
  /** votes properties somebody has voted in */
  votedIn?: string[]
}) {
  const t = useT()
  // One line per property; its options and settings open on request, or when a type that needs them is
  // chosen. An unfinished one stays open: it is the reason "Save" is off.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (open) setUnfolded(new Set())
  }, [open])
  const toggleDetails = (id: string) =>
    setUnfolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const [draft, setDraft] = useState<CollectionField[]>(fields)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  // Reset to the server state every time it opens
  const opened = useRef(fields)
  const base = useRef(fields)
  const conflicts = fieldConflicts(error)
  useEffect(() => {
    if (!open) return
    opened.current = fields
    base.current = fields
    setDraft(fields)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const { data: check, checking } = useFieldsCheck(pageId, open, opened.current, draft)
  const empties = !!check && (check.removedOptions.length > 0 || check.changes.some((c) => c.misfits > 0))

  // Escape, a press outside and the ✕ close it at once when nothing was changed, and ask otherwise
  const boxRef = useRef<HTMLDivElement>(null)
  const leave = async () => {
    if (saving) return
    const changed = JSON.stringify(draft) !== JSON.stringify(opened.current)
    if (!changed || (await askConfirm(t('fields.discardConfirm'), t('fields.discard')))) onClose()
  }
  useDismiss(boxRef, open, () => void leave(), false)

  if (!open) return null

  const update = (id: string, patch: Partial<CollectionField>) =>
    setDraft((d) => d.map((f) => (f.id === id ? { ...f, ...patch } : f)))

  const changeType = (id: string, type: FieldType) => {
    const needsOptions = type === 'select' || type === 'multiSelect'
    if (hasDetails(type)) setUnfolded((prev) => new Set(prev).add(id))
    setDraft((d) => {
      const firstRel = d.find((x) => x.type === 'relation' && x.relation?.targetPageId && x.id !== id)
      // back to the type it had: with the options and settings it had, or saving would take them away
      const was = opened.current.find((x) => x.id === id)
      if (was?.type === type) return d.map((f) => (f.id === id ? { ...was, name: f.name } : f))
      return d.map((f) =>
        f.id === id
          ? {
              ...f,
              type,
              options: needsOptions ? f.options ?? was?.options ?? [] : undefined,
              relation: type === 'relation' ? f.relation : undefined,
              formula: type === 'formula' ? f.formula ?? { expression: '' } : undefined,
              uniqueId: type === 'uniqueId' ? f.uniqueId ?? {} : undefined,
              votes: type === 'votes' ? f.votes ?? was?.votes ?? {} : undefined,
              rollup:
                type === 'rollup'
                  ? f.rollup ??
                    (firstRel
                      ? { relationFieldId: firstRel.id, targetFieldId: 'title', fn: 'count' }
                      : undefined)
                  : undefined,
            }
          : f,
      )
    })
  }

  const remove = (id: string) => {
    setConfirmId(null)
    setDraft((d) => d.filter((f) => f.id !== id))
  }

  const move = (idx: number, dir: -1 | 1) => {
    setDraft((d) => {
      const next = [...d]
      const j = idx + dir
      if (j < 0 || j >= next.length) return d
      ;[next[idx], next[j]] = [next[j], next[idx]]
      return next
    })
  }

  const addField = () =>
    setDraft((d) => [...d, { id: newId(), name: t('fields.newFieldName'), type: 'text' }])

  const incomplete = draft.some(isIncomplete)

  const save = () => {
    if (incomplete || checking) return
    // Guard against empty names: fall back to the localized 'Property' after trimming
    const cleaned = draft.map((f) => ({
      ...f,
      name: f.name.trim() || t('fields.fallbackName'),
      ...(f.type === 'uniqueId' ? { uniqueId: f.uniqueId?.prefix?.trim() ? { prefix: f.uniqueId.prefix.trim() } : {} } : {}),
    }))
    // saved again after a conflict: mine, on top of what is stored now
    if (conflicts) base.current = rebase(base.current, conflicts)
    onSave(cleaned, base.current)
  }

  return (
    <div
      className="nd-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void leave()
      }}
    >
      <div ref={boxRef} role="dialog" aria-modal="true" aria-label={t('fields.title')} className="nd-dialog flex max-h-[85dvh] w-full max-w-lg flex-col rounded-xl border border-line bg-app shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold text-ink">{t('fields.title')}</h2>
          <button
            type="button"
            onClick={() => void leave()}
            aria-label={t('common.close')}
            className="rounded-md p-1 text-sub hover:bg-hover hover:text-ink"
          >
            <XIcon size={17} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {draft.length === 0 ? (
            <p className="py-6 text-center text-sm text-sub">{t('fields.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {draft.map((f, idx) => {
                const unfinished = isIncomplete(f)
                const showDetails = hasDetails(f.type) && (unfinished || unfolded.has(f.id))
                return (
                <li key={f.id} className="rounded-md border border-line p-1.5">
                  <div className="flex items-center gap-1.5">
                    <div className="flex flex-col">
                      <button
                        type="button"
                        onClick={() => move(idx, -1)}
                        disabled={idx === 0}
                        aria-label={t('fields.moveUp')}
                        className="px-1 py-0.5 text-sub hover:text-ink disabled:opacity-30"
                      >
                        <ArrowUpIcon size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => move(idx, 1)}
                        disabled={idx === draft.length - 1}
                        aria-label={t('fields.moveDown')}
                        className="px-1 py-0.5 text-sub hover:text-ink disabled:opacity-30"
                      >
                        <ArrowDownIcon size={12} />
                      </button>
                    </div>
                    {hasDetails(f.type) ? (
                      <button
                        type="button"
                        onClick={() => toggleDetails(f.id)}
                        disabled={unfinished}
                        aria-expanded={showDetails}
                        aria-label={t('fields.details', { name: f.name })}
                        title={t('fields.details', { name: f.name })}
                        className="rounded p-1 text-sub hover:bg-hover hover:text-ink disabled:opacity-40"
                      >
                        {showDetails ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                      </button>
                    ) : (
                      <span className="w-[22px] shrink-0" />
                    )}
                    <input
                      value={f.name}
                      onChange={(e) => update(f.id, { name: e.target.value })}
                      className="min-w-0 flex-1 rounded border border-line bg-app px-2 py-1 text-sm text-ink outline-none focus-visible:border-accent"
                    />
                    <select
                      value={f.type}
                      onChange={(e) => changeType(f.id, e.target.value as FieldType)}
                      className="shrink-0 rounded border border-line bg-app px-1.5 py-1 text-sm text-ink outline-none focus-visible:border-accent sm:w-36"
                    >
                      {TYPE_ORDER.filter(
                        // one ID property per collection: the option stays on the field that is it
                        (ft) => ft !== 'uniqueId' || f.type === 'uniqueId' || !draft.some((x) => x.type === 'uniqueId'),
                      ).map((ft) => (
                        <option key={ft} value={ft}>
                          {TYPE_LABEL[ft]}
                        </option>
                      ))}
                    </select>
                    <div className="relative flex">
                      <ConfirmPopover
                        open={confirmId === f.id}
                        onCancel={() => setConfirmId(null)}
                        onConfirm={() => remove(f.id)}
                        message={t('fields.deleteConfirm')}
                      >
                        <button
                          type="button"
                          onClick={() => setConfirmId(f.id)}
                          aria-label={t('fields.delete')}
                          className="rounded p-1 text-sub hover:bg-hover hover:text-red-600"
                        >
                          <TrashIcon size={15} />
                        </button>
                      </ConfirmPopover>
                    </div>
                  </div>
                  <FieldChangeNote
                    fieldId={f.id}
                    check={check}
                    onKeep={() => changeType(f.id, opened.current.find((x) => x.id === f.id)?.type ?? f.type)}
                  />
                  {showDetails && (
                    <>
                      {(f.type === 'select' || f.type === 'multiSelect') && (
                        <OptionEditor
                          options={f.options ?? []}
                          onChange={(next) => update(f.id, { options: next })}
                        />
                      )}
                      {f.type === 'relation' && f.relation?.subItems ? (
                        // the sub-items "Parent item": a one-way relation to this collection, set from the ⋯ menu
                        <p className="mt-2 text-xs text-sub">{t('fields.parentItem')}</p>
                      ) : f.type === 'relation' && (
                        <RelationEditor
                          wsId={wsId}
                          pageId={pageId}
                          field={f}
                          onChange={(p) => update(f.id, p)}
                        />
                      )}
                      {f.type === 'formula' && (
                        <FormulaEditor field={f} draft={draft} onChange={(p) => update(f.id, p)} />
                      )}
                      {f.type === 'uniqueId' && <UniqueIdEditor field={f} onChange={(p) => update(f.id, p)} />}
                      {f.type === 'votes' && (
                        <VotesEditor
                          field={f}
                          kept={!!votedIn?.includes(f.id) && opened.current.some((x) => x.id === f.id && x.votes?.anonymous)}
                          onChange={(p) => update(f.id, p)}
                        />
                      )}
                      {isAutoFieldType(f.type) && f.type !== 'uniqueId' && f.type !== 'votes' && (
                        <p className="mt-2 text-xs text-sub">{t('fields.automatic')}</p>
                      )}
                      {f.type === 'rollup' && (
                        <RollupEditor
                          field={f}
                          draft={draft}
                          pageId={pageId}
                          onChange={(p) => update(f.id, p)}
                        />
                      )}
                    </>
                  )}
                </li>
                )
              })}
            </ul>
          )}

          <button
            type="button"
            onClick={addField}
            className="mt-3 flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-sub hover:bg-hover hover:text-ink"
          >
            <PlusIcon size={15} /> {t('fields.add')}
          </button>
        </div>

        {conflicts && (
          <div role="alert" className="flex flex-col gap-1 border-t border-line px-4 pt-3 text-xs leading-relaxed text-sub">
            <p className="text-sm font-medium text-ink">{t('fields.conflict')}</p>
            {/* both names: in the list above the property has the name given here */}
            <p>
              {conflicts
                .map((c) => {
                  const mine = draft.find((f) => f.id === c.id)?.name
                  return mine && mine !== c.name ? t('fields.conflictRenamed', { name: c.name, mine }) : c.name
                })
                .join(', ')}
            </p>
            <p>{t('fields.conflictChoice')}</p>
          </div>
        )}
        <div className={`flex items-center justify-end gap-2 px-4 py-3 ${conflicts ? '' : 'border-t border-line'}`}>
          {error && !conflicts && <p className="mr-auto text-xs text-red-600">{error.message}</p>}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-sm text-sub hover:bg-hover hover:text-ink"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || incomplete || checking}
            className="rounded-md bg-accent px-3 py-1.5 text-sm text-white hover:opacity-90 disabled:opacity-60"
          >
            {saving ? t('common.saving') : conflicts ? t('fields.saveMine') : empties ? t('fields.saveAnyway') : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  )
}
