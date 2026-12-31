import { useEffect, useRef, useState } from 'react'
import type { CollectionViewDTO, ViewType } from '@inkling/shared'
import { useT } from '../../i18n'
import { CheckIcon, ChevronDownIcon, EditIcon, PlusIcon, TrashIcon } from '../Icons'
import { Popover } from '../Popover'
import { IconButton } from '../ui/Button'
import { MENU_ROW, MENU_ROW_DANGER } from './panel'
import { useCollectionSetupLocked } from './readOnlyContext'
import { VIEW_TYPE_LABEL as TYPE_LABEL } from './strings'
import { ViewIcon } from './viewIcons'

const CREATABLE_TYPES: ViewType[] = ['table', 'list', 'board', 'flow', 'calendar', 'gallery', 'timeline', 'chart', 'form']

type Props = {
  views: CollectionViewDTO[]
  activeViewId: string
  onSelect: (id: string) => void
  onCreate: (name: string, type: ViewType) => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
  creating?: boolean
}

/** "Board", or "Board 2" when there is one already. */
export function newViewName(label: string, views: { name: string }[]): string {
  const taken = new Set(views.map((v) => v.name))
  if (!taken.has(label)) return label
  let n = 2
  while (taken.has(`${label} ${n}`)) n++
  return `${label} ${n}`
}

/** The kinds of view: a press makes one, named after its kind. */
function NewViewList({ views, creating, onCreate, onDone }: Pick<Props, 'views' | 'creating' | 'onCreate'> & { onDone: () => void }) {
  const t = useT()
  return (
    <>
      <div className="nd-label px-2!">{t('viewTabs.newView')}</div>
      {CREATABLE_TYPES.map((type) => (
        <button
          key={type}
          type="button"
          disabled={creating}
          onClick={() => {
            onDone()
            onCreate(newViewName(TYPE_LABEL[type], views), type)
          }}
          className={MENU_ROW}
        >
          <span className="text-sub">
            <ViewIcon type={type} />
          </span>
          {TYPE_LABEL[type]}
        </button>
      ))}
    </>
  )
}

/** A new name for the view. Enter and a press elsewhere keep it, Escape does not. */
function NameInput({ name, onSave, onDone }: { name: string; onSave: (name: string) => void; onDone: () => void }) {
  const t = useT()
  const [draft, setDraft] = useState(name)
  const last = useRef({ draft, cancelled: false, onSave })
  last.current = { ...last.current, draft, onSave }
  useEffect(() => {
    // The popover closes on Escape and on a press outside alike; only the key drops the name.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') last.current.cancelled = true
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      const next = last.current.draft.trim()
      if (!last.current.cancelled && next && next !== name) last.current.onSave(next)
    }
  }, [name])
  return (
    <input
      autoFocus
      aria-label={t('viewTabs.namePlaceholder')}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
        e.preventDefault()
        onDone()
      }}
      className="nd-field w-full"
    />
  )
}

/** What can be done to the open view: a new name, or away with it. */
function ViewActions({ view, canDelete, onRename, onDelete, onDone }: { view: CollectionViewDTO; canDelete: boolean; onRename: (name: string) => void; onDelete: () => void; onDone: () => void }) {
  const t = useT()
  const [renaming, setRenaming] = useState(false)
  if (renaming) return <NameInput name={view.name} onSave={onRename} onDone={onDone} />
  return (
    <>
      <button type="button" onClick={() => setRenaming(true)} className={MENU_ROW}>
        <EditIcon size={16} className="text-sub" /> {t('common.rename')}
      </button>
      <button
        type="button"
        disabled={!canDelete}
        title={canDelete ? undefined : t('viewTabs.cantDeleteLast')}
        onClick={() => {
          onDone()
          onDelete()
        }}
        className={`${MENU_ROW_DANGER} disabled:opacity-40`}
      >
        <TrashIcon size={16} /> {t('common.delete')}
      </button>
    </>
  )
}

/**
 * Narrow (a phone, a pane beside another): the name of the open view, and all of them in its menu. `small`: only an
 * arrow, beside tabs that do not all fit.
 */
function ViewSwitch({ views, activeViewId, onSelect, onCreate, onRename, onDelete, creating, small = false }: Props & { small?: boolean }) {
  const t = useT()
  const locked = useCollectionSetupLocked()
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const view = views.find((v) => v.id === activeViewId)
  const close = () => setOpen(false)
  if (!view) return null
  return (
    <div ref={ref} className={small ? 'flex shrink-0' : 'min-w-0'}>
      <button
        type="button"
        data-testid={small ? 'view-all' : 'view-switch'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={small ? t('viewTabs.all') : t('viewTabs.current', { name: view.name })}
        title={small ? t('viewTabs.all') : undefined}
        onClick={() => {
          setAdding(false)
          setOpen((v) => !v)
        }}
        className={small ? 'nd-icon-btn nd-tap' : 'nd-db-switch'}
      >
        {!small && <ViewIcon type={view.type} />}
        {!small && <span className="min-w-0 truncate">{view.name}</span>}
        <ChevronDownIcon size={small ? 16 : 14} className="shrink-0 text-sub" />
      </button>
      {open && (
        <Popover anchorRef={ref} onClose={close} autoFocus className="w-64">
          {adding ? (
            <NewViewList views={views} creating={creating} onCreate={onCreate} onDone={close} />
          ) : (
            <>
              {views.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  aria-current={v.id === activeViewId ? 'true' : undefined}
                  onClick={() => {
                    close()
                    onSelect(v.id)
                  }}
                  className={`${MENU_ROW} ${v.id === activeViewId ? 'bg-active font-medium' : ''}`}
                >
                  <span className="text-sub">
                    <ViewIcon type={v.type} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{v.name}</span>
                  {v.id === activeViewId && <CheckIcon size={15} className="text-accent" />}
                </button>
              ))}
              {!locked && (
                <>
                  <div role="separator" className="nd-menu-sep" />
                  <ViewActions
                    view={view}
                    canDelete={views.length > 1}
                    onRename={(n) => onRename(view.id, n)}
                    onDelete={() => onDelete(view.id)}
                    onDone={close}
                  />
                  <button type="button" onClick={() => setAdding(true)} className={MENU_ROW}>
                    <PlusIcon size={16} className="text-sub" /> {t('viewTabs.newView')}
                  </button>
                </>
              )}
            </>
          )}
        </Popover>
      )}
    </div>
  )
}

/** One tab. The open one is a filled face and opens its own menu. */
function Tab({ view, active, onSelect, onRename, onDelete, canDelete }: { view: CollectionViewDTO; active: boolean; onSelect: () => void; onRename: (name: string) => void; onDelete: () => void; canDelete: boolean }) {
  const t = useT()
  // Switching tabs is local state; rename and delete write the view.
  const locked = useCollectionSetupLocked()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menu = active && !locked
  return (
    <div ref={ref} data-active-tab={active ? '' : undefined} className="shrink-0">
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        aria-haspopup={menu ? 'menu' : undefined}
        aria-expanded={menu ? open : undefined}
        title={menu ? t('viewTabs.menu') : undefined}
        onClick={() => (menu ? setOpen((v) => !v) : onSelect())}
        className="nd-db-tab"
      >
        {active && <ViewIcon type={view.type} size={15} />}
        {view.name}
        {menu && <ChevronDownIcon size={13} className="-mr-0.5 text-sub" />}
      </button>
      {menu && open && (
        <Popover anchorRef={ref} onClose={() => setOpen(false)} autoFocus className="w-52">
          <ViewActions view={view} canDelete={canDelete} onRename={onRename} onDelete={onDelete} onDone={() => setOpen(false)} />
        </Popover>
      )}
    </div>
  )
}

/** the arrow and the gap before it, px */
const ARROW_W = 32

/** The views of a database: tabs side by side, or one switcher where the pane is narrow (container query). */
export function ViewTabs(props: Props) {
  const { views, activeViewId, onSelect, onCreate, onRename, onDelete, creating } = props
  const t = useT()
  const locked = useCollectionSetupLocked()
  const [adding, setAdding] = useState(false)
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

  // tabs that do not all fit: an arrow with the whole list, else nothing says that there are more
  const [cut, setCut] = useState(false)
  const names = views.map((v) => v.name).join('\n')
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    // the arrow takes room itself: it goes only when the tabs fit without it
    const measure = () => setCut((was) => strip.scrollWidth > strip.clientWidth + (was ? ARROW_W : 0))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(strip)
    return () => ro.disconnect()
  }, [names, activeViewId])

  return (
    <>
      <div className="min-w-0 flex-1 @2xl:hidden">
        <ViewSwitch {...props} />
      </div>
      <div className="hidden min-w-0 flex-1 items-center gap-0.5 @2xl:flex">
        <div ref={stripRef} className="nd-db-tabs">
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
        {cut && <ViewSwitch {...props} small />}
        {!locked && (
          <div ref={addRef} className="flex shrink-0">
            <IconButton label={t('viewTabs.newView')} aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              <PlusIcon size={16} />
            </IconButton>
            {adding && (
              <Popover anchorRef={addRef} onClose={() => setAdding(false)} autoFocus className="w-52">
                <NewViewList views={views} creating={creating} onCreate={onCreate} onDone={() => setAdding(false)} />
              </Popover>
            )}
          </div>
        )}
      </div>
    </>
  )
}
