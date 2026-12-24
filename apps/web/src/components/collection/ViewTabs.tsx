import { useEffect, useRef, useState } from 'react'
import type { CollectionViewDTO, ViewType } from '@inkling/shared'
import { useT } from '../../i18n'
import { MoreHorizontalIcon, PlusIcon, TrashIcon } from '../Icons'
import { Popover } from '../Popover'
import { useCollectionReadOnly } from './readOnlyContext'
import { VIEW_TYPE_LABEL as TYPE_LABEL } from './strings'

const CREATABLE_TYPES: ViewType[] = ['table', 'list', 'board', 'calendar', 'gallery', 'timeline', 'chart', 'form']

function Tab({
  view,
  active,
  onSelect,
  onRename,
  onDelete,
  canDelete,
}: {
  view: CollectionViewDTO
  active: boolean
  onSelect: () => void
  onRename: (name: string) => void
  onDelete: () => void
  canDelete: boolean
}) {
  const t = useT()
  // Read-only: switching tabs is local state; rename/delete are view writes the lock denies.
  const readOnly = useCollectionReadOnly()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(view.name)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const commit = () => {
    setRenaming(false)
    const next = name.trim()
    if (next && next !== view.name) onRename(next)
    else setName(view.name)
  }

  return (
    <div
      data-active-tab={active ? '' : undefined}
      className={`flex shrink-0 items-center gap-0.5 border-b-2 px-1 ${
        active ? 'border-accent' : 'border-transparent'
      }`}
    >
      {renaming ? (
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setName(view.name)
              setRenaming(false)
            }
          }}
          className="w-24 rounded border border-accent bg-app px-1 py-0.5 text-sm text-ink outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={onSelect}
          onDoubleClick={() => active && !readOnly && setRenaming(true)}
          className={`whitespace-nowrap px-1.5 py-1.5 text-sm pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${
            active ? 'font-medium text-ink' : 'text-sub hover:text-ink'
          }`}
        >
          {view.name}
        </button>
      )}

      {active && !renaming && !readOnly && (
        <div ref={menuRef} className="flex">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-label={t('viewTabs.menu')}
            className="flex items-center justify-center rounded p-0.5 text-sub hover:bg-hover hover:text-ink pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <MoreHorizontalIcon size={14} />
          </button>
          {menuOpen && (
            <Popover anchorRef={menuRef} onClose={() => setMenuOpen(false)} autoFocus className="w-36">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  setRenaming(true)
                }}
                className="nd-menu-row w-full py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                {t('common.rename')}
              </button>
              <button
                type="button"
                disabled={!canDelete}
                onClick={() => {
                  setMenuOpen(false)
                  onDelete()
                }}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-red-600 hover:bg-hover disabled:opacity-40"
                title={canDelete ? undefined : t('viewTabs.cantDeleteLast')}
              >
                <TrashIcon size={14} /> {t('common.delete')}
              </button>
            </Popover>
          )}
        </div>
      )}
    </div>
  )
}

export function ViewTabs({
  views,
  activeViewId,
  onSelect,
  onCreate,
  onRename,
  onDelete,
  creating,
}: {
  views: CollectionViewDTO[]
  activeViewId: string
  onSelect: (id: string) => void
  onCreate: (name: string, type: ViewType) => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
  creating?: boolean
}) {
  const t = useT()
  const readOnly = useCollectionReadOnly()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [type, setType] = useState<ViewType>('table')
  const addRef = useRef<HTMLDivElement>(null)

  // the tabs are one line that scrolls sideways: keep the open one in sight (sideways only, the page stays)
  const stripRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const strip = stripRef.current
    const tab = strip?.querySelector('[data-active-tab]')
    if (!strip || !tab) return
    const box = strip.getBoundingClientRect()
    const at = tab.getBoundingClientRect()
    if (at.left < box.left) strip.scrollLeft -= box.left - at.left
    else if (at.right > box.right) strip.scrollLeft += at.right - box.right
  }, [activeViewId, views.length])

  const submit = () => {
    // A blank name defaults to the view type in the current locale (existing views are never renamed).
    const viewName = name.trim() || TYPE_LABEL[type]
    onCreate(viewName, type)
    setName('')
    setType('table')
    setAdding(false)
  }

  return (
    <div className="flex min-w-0 items-center gap-1 border-b border-line px-1">
      <div
        ref={stripRef}
        className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden max-sm:[scrollbar-width:none]"
      >
        {views.map((v) => (
          <Tab
            key={v.id}
            view={v}
            active={v.id === activeViewId}
            onSelect={() => onSelect(v.id)}
            onRename={(n) => onRename(v.id, n)}
            onDelete={() => onDelete(v.id)}
            canDelete={views.length > 1}
          />
        ))}
      </div>

      {!readOnly && (
        <div ref={addRef} className="flex shrink-0">
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            aria-expanded={adding}
            aria-label={t('viewTabs.newView')}
            title={t('viewTabs.newView')}
            className="flex items-center justify-center gap-0.5 rounded px-1.5 py-1.5 text-sm text-sub hover:bg-hover hover:text-ink pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <PlusIcon size={15} />
          </button>
          {adding && (
            <Popover anchorRef={addRef} onClose={() => setAdding(false)} className="w-60 p-2">
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    submit()
                  }
                }}
                placeholder={t('viewTabs.namePlaceholder')}
                className="mb-2 w-full rounded border border-line bg-app px-2 py-1 text-sm text-ink outline-none focus-visible:border-accent"
              />
              <div className="mb-2 grid grid-cols-3 gap-1">
                {CREATABLE_TYPES.map((vt) => (
                  <button
                    key={vt}
                    type="button"
                    onClick={() => setType(vt)}
                    className={`flex-1 rounded border px-2 py-1 text-xs ${
                      type === vt
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line text-sub hover:bg-hover'
                    }`}
                  >
                    {TYPE_LABEL[vt]}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={submit}
                disabled={creating}
                className="w-full rounded bg-accent px-2 py-1 text-sm text-white hover:opacity-90 disabled:opacity-60"
              >
                {creating ? t('viewTabs.creating') : t('common.create')}
              </button>
            </Popover>
          )}
        </div>
      )}
    </div>
  )
}
