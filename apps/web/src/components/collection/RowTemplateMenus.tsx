import { useEffect, useRef, useState } from 'react'
import type { RowTemplateDTO } from '@inkling/shared'
import { useT } from '../../i18n'
import { askConfirm } from '../../lib/confirm'
import { Modal } from '../Modal'
import { MENU_ROW } from './panel'
import { ChevronDownIcon, FileTextIcon, PlusIcon, TemplateIcon, TrashIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { RowText } from '../ui/Group'

/** Closes a popover on an outside click or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    const id = window.setTimeout(() => {
      document.addEventListener('mousedown', onDown)
      document.addEventListener('keydown', onKey)
    }, 0)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])
  return ref
}

const ITEM = MENU_ROW

/**
 * Toolbar "New ▾" (docs/adr/1180-*): the button adds a row with the default template (an empty
 * row when there is none); ▾ picks a template or an empty row, and leads to template management.
 */
export function NewRowButton({
  templates,
  busy,
  onCreate,
  onManage,
  onNewTemplate,
}: {
  templates: RowTemplateDTO[]
  busy: boolean
  /** undefined = default template, null = empty row */
  onCreate: (templateId: string | null | undefined, opts?: { open?: boolean }) => void
  /** omitted when the database is locked for the viewer */
  onManage?: () => void
  onNewTemplate?: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  const pick = (id: string | null) => {
    setOpen(false)
    onCreate(id, { open: true })
  }
  return (
    <div ref={ref} className="nd-db-new relative flex shrink-0" data-print-hide>
      <button type="button" disabled={busy} onClick={() => onCreate(undefined)} aria-label={t('table.newRow')} title={t('table.newRow')} className="nd-db-new-main">
        <PlusIcon size={15} /> <span className="@max-[20.5rem]:hidden">{t('table.newRow')}</span>
      </button>
      {/* with no template there is nothing to pick: they are made from the ⋯ menu ("Row templates") */}
      {templates.length > 0 && (
        <button
          type="button"
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('rowTpl.newMenu')}
          title={t('rowTpl.newMenu')}
          onClick={() => setOpen((v) => !v)}
          className="nd-db-new-more"
        >
          <ChevronDownIcon size={14} />
        </button>
      )}
      {open && (
        <div
          role="menu"
          className="nd-pop nd-menu absolute right-0 top-full z-40 mt-1 w-64 origin-top-right overflow-hidden"
        >
          <div className="nd-label px-2!">{t('rowTpl.newMenu')}</div>
          {templates.map((tpl) => (
            <button key={tpl.id} type="button" role="menuitem" className={ITEM} onClick={() => pick(tpl.id)}>
              <span className="w-4 shrink-0 text-center">{tpl.icon || <TemplateIcon size={14} />}</span>
              <span className="min-w-0 flex-1 truncate">{tpl.name}</span>
              {tpl.isDefault && (
                <span className="shrink-0 text-xs text-sub">{t('rowTpl.default')}</span>
              )}
            </button>
          ))}
          <button type="button" role="menuitem" className={ITEM} onClick={() => pick(null)}>
            <span className="w-4 shrink-0 text-center">
              <FileTextIcon size={14} />
            </span>
            <span className="flex-1">{t('rowTpl.emptyRow')}</span>
          </button>
          {(onNewTemplate || onManage) && <div role="separator" className="nd-menu-sep" />}
          {onNewTemplate && (
            <button
              type="button"
              role="menuitem"
              className={`${ITEM} text-sub`}
              onClick={() => {
                setOpen(false)
                onNewTemplate()
              }}
            >
              <PlusIcon size={14} /> {t('rowTpl.newTemplate')}
            </button>
          )}
          {onManage && (
            <button
              type="button"
              role="menuitem"
              className={`${ITEM} text-sub`}
              onClick={() => {
                setOpen(false)
                onManage()
              }}
            >
              <TemplateIcon size={14} /> {t('rowTpl.manage')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Template list for a database: edit, default, delete, new. */
export function RowTemplatesModal({
  open,
  onClose,
  templates,
  readOnly,
  onEdit,
  onNew,
  onSetDefault,
  onDelete,
}: {
  open: boolean
  onClose: () => void
  templates: RowTemplateDTO[]
  readOnly: boolean
  onEdit: (id: string) => void
  onNew: () => void
  onSetDefault: (id: string, isDefault: boolean) => void
  onDelete: (id: string) => void
}) {
  const t = useT()
  return (
    <Modal open={open} onClose={onClose} title={t('rowTpl.modalTitle')} size="md">
      {templates.length === 0 ? (
        <EmptyState
          icon={<TemplateIcon size={20} />}
          title={t('rowTpl.none')}
          hint={t('rowTpl.emptyList')}
          action={
            !readOnly && (
              <Button variant="primary" onClick={onNew}>
                {t('rowTpl.newTemplate')}
              </Button>
            )
          }
        />
      ) : (
        <ul className="-mx-2 mb-3">
          {templates.map((tpl) => (
            <li key={tpl.id} className="nd-row nd-row-press">
              <span className="flex w-5 shrink-0 justify-center text-sub">{tpl.icon || <TemplateIcon size={16} />}</span>
              <button type="button" className="nd-row-main" onClick={() => onEdit(tpl.id)}>
                <RowText title={tpl.name} sub={tpl.isDefault ? t('rowTpl.default') : undefined} />
              </button>
              {!readOnly && (
                <span className="relative z-[1] flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="quiet" onClick={() => onSetDefault(tpl.id, !tpl.isDefault)}>
                    {tpl.isDefault ? t('rowTpl.clearDefault') : t('rowTpl.makeDefault')}
                  </Button>
                  <IconButton
                    label={t('rowTpl.delete')}
                    onClick={() => void askConfirm(t('rowTpl.deleteConfirm', { name: tpl.name })).then((ok) => ok && onDelete(tpl.id))}
                  >
                    <TrashIcon size={16} />
                  </IconButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && templates.length > 0 && (
        <Button variant="primary" icon={<PlusIcon size={15} />} onClick={onNew}>
          {t('rowTpl.newTemplate')}
        </Button>
      )}
    </Modal>
  )
}

/** Answers to a template's {{input:…}} prompts before the row is created. */
export function RowInputsModal({
  template,
  onCancel,
  onCreate,
  busy,
}: {
  template: RowTemplateDTO | null
  onCancel: () => void
  onCreate: (inputs: Record<string, string>) => void
  busy: boolean
}) {
  const t = useT()
  const [values, setValues] = useState<Record<string, string>>({})
  useEffect(() => setValues({}), [template?.id])
  if (!template) return null
  return (
    <Modal open onClose={onCancel} title={t('rowTpl.inputsTitle', { name: template.name })}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onCreate(values)
        }}
        className="space-y-3"
      >
        {template.inputs.map((inp, i) => (
          <label key={inp.name} className="block text-sm">
            <span className="mb-1 block text-sub">{inp.name}</span>
            <input
              autoFocus={i === 0}
              value={values[inp.name] ?? ''}
              placeholder={inp.default}
              maxLength={2000}
              onChange={(e) => setValues((v) => ({ ...v, [inp.name]: e.target.value }))}
              className="nd-field w-full"
            />
          </label>
        ))}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={busy}>
            {t('rowTpl.create')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
