import type { ReactNode } from 'react'
import { useDraggable } from '@dnd-kit/core'
import type { PageAiMark, PageMetaDTO } from '@inkling/shared'
import { t } from '../i18n'
import { AI_LEVEL_LABEL } from './AiAccessModal'
import { dividerDragId } from './dnd/AppDnd'
import { AgentIcon, EyeOffIcon, MoreHorizontalIcon, PlusIcon } from './Icons'

// Lines between the rows of the page tree (docs/adr/2598-*, 2767-*): the line itself, the + that draws one, and the
// sign for what AI connections may do.

/** A page or a line where AI connections are limited. The words are in its label and tooltip. */
export function AiSign({ mark }: { mark: PageAiMark }) {
  const label = t('aiAccess.mark', { level: t(AI_LEVEL_LABEL[mark.level]) })
  const Icon = mark.level === 'none' ? EyeOffIcon : AgentIcon
  return (
    <span role="img" aria-label={label} title={label} className="ml-1 inline-block align-[-1px] text-sub">
      <Icon size={12} aria-hidden />
    </span>
  )
}

export function TreeDivider({
  page,
  depth,
  fixed,
  onRename,
  onMenu,
  children,
}: {
  page: PageMetaDTO
  depth: number
  /** a guest, or its name is being typed: it is not moved and has no menu */
  fixed: boolean
  onRename: () => void
  onMenu: (at: { x: number; y: number }) => void
  /** the field for its name, while it is open */
  children?: ReactNode
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: dividerDragId(page.id), disabled: fixed })
  return (
    <div
      ref={setNodeRef}
      role="separator"
      aria-label={page.dividerLabel || t('tree.divider')}
      title={fixed ? undefined : t('tree.dividerMove')}
      data-divider-id={page.id}
      {...(fixed ? {} : listeners)}
      onDoubleClick={fixed ? undefined : onRename}
      onContextMenu={
        fixed
          ? undefined
          : (e) => {
              e.preventDefault()
              onMenu({ x: e.clientX, y: e.clientY })
            }
      }
      className={`group/line relative pb-1 pr-1 pt-1.5 ${fixed ? '' : 'cursor-grab'} ${isDragging ? 'opacity-40' : ''}`}
      style={{ paddingLeft: 8 + depth * 14 }}
    >
      {children || (
        <div className="flex min-h-4 items-center gap-1 px-0.5 pb-0.5 text-xs leading-4 text-sub">
          <span className="min-w-0 truncate" data-full-title={page.dividerLabel}>
            {page.dividerLabel}
          </span>
          {page.aiSection && <AiSign mark={page.aiSection} />}
          {!fixed && (
            <button
              type="button"
              aria-label={t('tree.dividerMenu')}
              aria-haspopup="menu"
              title={t('tree.dividerMenu')}
              // not the start of a drag, and not a double click on the line
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                onMenu({ x: r.left, y: r.bottom + 4 })
              }}
              className="ml-auto flex h-4 w-6 shrink-0 items-center justify-center rounded opacity-0 transition-opacity duration-150 hover:bg-hover hover:text-ink focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent group-hover/line:opacity-100 pointer-coarse:hidden"
            >
              <MoreHorizontalIcon size={14} />
            </button>
          )}
        </div>
      )}
      <div className="h-px bg-line transition-colors duration-150 group-hover/line:bg-sub/50" />
    </div>
  )
}

/**
 * The few pixels above a row: rest there and a + shows, which draws a line. A click beside the + is a click on the row.
 * Not on touch, where there is no hover; the row's menu has the same item for keyboards and phones.
 */
export function DividerGap({ depth, onAdd, onMiss }: { depth: number; onAdd: () => void; onMiss: () => void }) {
  return (
    <div className="group/gap absolute inset-x-0 -top-[3px] z-10 h-1.5 pointer-coarse:hidden" onClick={onMiss} data-testid="divider-gap">
      <div
        className="pointer-events-none absolute inset-x-0 top-[2px] flex h-px items-center opacity-0 transition-opacity duration-150 group-hover/gap:opacity-100 group-hover/gap:delay-200"
        style={{ paddingLeft: 4 + depth * 14 }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('tree.dividerHere')}
          title={t('tree.dividerHere')}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onAdd()
          }}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-line bg-app text-sub hover:border-accent hover:text-accent group-hover/gap:pointer-events-auto"
        >
          <PlusIcon size={11} />
        </button>
        <span className="h-px min-w-0 flex-1 bg-sub/40" />
      </div>
    </div>
  )
}
