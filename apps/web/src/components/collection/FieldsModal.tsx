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
import { useDialogFocus } from '../../lib/dialogFocus'
import { ConfirmPopover } from '../ConfirmPopover'
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, PlusIcon, XIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import { FieldChangeNote } from './FieldChangeNote'
import { FormulaEditor, RelationEditor, RollupEditor, UniqueIdEditor, uniqueIdPrefixValid, VotesEditor } from './FieldConfigEditors'
import { PANEL_FIELD, PanelAdd } from './panel'
import { FIELD_TYPE_LABEL as TYPE_LABEL } from './strings'

const TYPE_ORDER: FieldType[] = [
  'text',
  'number',
  'select',
  'multiSelect',
  'date',
  'checkbox',
  'person',
  'files',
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
    <div className="flex flex-col gap-1.5">
      <div className="text-xs font-medium text-sub">{t('fields.options')}</div>
      <div className="flex flex-col gap-1.5">
        {options.map((o) => (
          <div key={o.id} className="flex items-center gap-2">
            <div className="relative flex">
              <button
                type="button"
                onClick={() => setColorFor((v) => (v === o.id ? null : o.id))}
                aria-label={t('fields.color')}
                title={OPTION_COLOR_LABEL[o.color]}
                className={`nd-tap block size-4 rounded-full ${OPTION_DOT_CLASS[o.color]}`}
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
              className={`${PANEL_FIELD} flex-1`}
            />
            <IconButton label={t('fields.deleteOption')} onClick={() => remove(o.id)}>
              <XIcon size={14} />
            </IconButton>
          </div>
        ))}
      </div>
      <span>
        <PanelAdd onClick={add}>{t('fields.addOption')}</PanelAdd>
      </span>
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
  const keys = useDialogFocus({ box: boxRef, open, onClose: () => void leave() })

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
      {...keys}
      className="nd-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void leave()
      }}
    >
      <div ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('fields.title')} className="nd-dialog nd-box flex max-h-[85dvh] w-full max-w-lg flex-col outline-none">
        <div className="flex items-center justify-between px-5 pb-2 pt-4">
          <h2 className="text-base font-semibold text-ink">{t('fields.title')}</h2>
          <IconButton label={t('common.close')} onClick={() => void leave()} className="-mr-1.5">
            <XIcon size={18} />
          </IconButton>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-1">
          {draft.length === 0 ? (
            <p className="py-6 text-center text-sm text-sub">{t('fields.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {draft.map((f, idx) => {
                const unfinished = isIncomplete(f)
                const showDetails = unfinished || unfolded.has(f.id)
                return (
                <li key={f.id} className="nd-db-prop">
                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label={t('fields.name')}
                      value={f.name}
                      onChange={(e) => update(f.id, { name: e.target.value })}
                      className="nd-db-prop-name"
                    />
                    <select
                      aria-label={t('fields.type')}
                      value={f.type}
                      onChange={(e) => changeType(f.id, e.target.value as FieldType)}
                      className={`${PANEL_FIELD} nd-db-prop-type w-32 shrink-0 bg-transparent! text-sub sm:w-36`}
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
                    <IconButton label={t('fields.details', { name: f.name })} aria-expanded={showDetails} disabled={unfinished} onClick={() => toggleDetails(f.id)}>
                      {showDetails ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
                    </IconButton>
                  </div>
                  <FieldChangeNote
                    fieldId={f.id}
                    check={check}
                    onKeep={() => changeType(f.id, opened.current.find((x) => x.id === f.id)?.type ?? f.type)}
                  />
                  {showDetails && (
                    <div className="flex flex-col gap-2.5 px-2 pb-1 pt-2">
                      {(f.type === 'select' || f.type === 'multiSelect') && (
                        <OptionEditor
                          options={f.options ?? []}
                          onChange={(next) => update(f.id, { options: next })}
                        />
                      )}
                      {f.type === 'relation' && f.relation?.subItems ? (
                        // the sub-items "Parent item": a one-way relation to this collection, set from the ⋯ menu
                        <p className="text-xs text-sub">{t('fields.parentItem')}</p>
                      ) : f.type === 'relation' && f.relation?.comesAfter ? (
                        // the order of rows: its target and direction are fixed (docs/adr/3172-*)
                        <p className="text-xs text-sub">{t('fields.comesAfter')}</p>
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
                        <p className="text-xs text-sub">{t('fields.automatic')}</p>
                      )}
                      {f.type === 'rollup' && (
                        <RollupEditor
                          field={f}
                          draft={draft}
                          pageId={pageId}
                          onChange={(p) => update(f.id, p)}
                        />
                      )}
                      <div className="flex items-center gap-1">
                        <Button size="sm" variant="quiet" className="-ml-2.5" icon={<ArrowUpIcon size={14} />} onClick={() => move(idx, -1)} disabled={idx === 0}>
                          {t('fields.moveUp')}
                        </Button>
                        <Button size="sm" variant="quiet" icon={<ArrowDownIcon size={14} />} onClick={() => move(idx, 1)} disabled={idx === draft.length - 1}>
                          {t('fields.moveDown')}
                        </Button>
                        <span className="ml-auto flex">
                          <ConfirmPopover open={confirmId === f.id} onCancel={() => setConfirmId(null)} onConfirm={() => remove(f.id)} message={t('fields.deleteConfirm')}>
                            <Button size="sm" variant="quiet" className="text-red-600 dark:text-red-300" onClick={() => setConfirmId(f.id)}>
                              {t('common.delete')}
                            </Button>
                          </ConfirmPopover>
                        </span>
                      </div>
                    </div>
                  )}
                </li>
                )
              })}
            </ul>
          )}

          <Button variant="quiet" className="mt-2 w-full justify-start!" icon={<PlusIcon size={16} />} onClick={addField}>
            {t('fields.add')}
          </Button>
        </div>

        {conflicts && (
          <div role="alert" className="mx-5 mt-2 flex flex-col gap-1 rounded-[var(--radius-md)] bg-hover px-3 py-2.5 text-xs leading-relaxed text-sub">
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
        <div className="flex items-center justify-end gap-2 px-5 pb-4 pt-3">
          {error && !conflicts && <p className="mr-auto text-xs text-red-600">{error.message}</p>}
          <Button variant="quiet" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={save} disabled={saving || incomplete || checking}>
            {saving ? t('common.saving') : conflicts ? t('fields.saveMine') : empties ? t('fields.saveAnyway') : t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}
