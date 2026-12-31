import { useLayoutEffect, useRef, useState } from 'react'
import type { WorkspaceDTO } from '@inkling/shared'
import { WorkspaceAvatar } from './WorkspaceAvatar'
import { GuestBadge } from './GuestBadge'
import { CheckIcon, ChevronRightIcon } from './Icons'
import { arrangeWorkspaces, groupPath, hasArrangement, switcherParts } from '../lib/workspaceListing'
import { useWorkspaceGroups, useWorkspaceListingChange } from '../workspaceListingApi'
import { useT } from '../i18n'

// The workspace list inside the switcher (docs/adr/2300-*). Without groups or archived workspaces it
// is the plain list it always was; with them: ungrouped first, then each group (foldable, the fold is
// saved on the account) with the groups inside it further in, then "Archived" (folded unless the open workspace is in it).
export function WorkspaceSwitcherList({
  wsId,
  workspaces,
  onPick,
}: {
  wsId: string
  workspaces: WorkspaceDTO[]
  onPick: (w: WorkspaceDTO) => void
}) {
  const t = useT()
  const groups = useWorkspaceGroups()
  const change = useWorkspaceListingChange()
  const current = workspaces.find((w) => w.id === wsId)
  const [archivedOpen, setArchivedOpen] = useState(!!current?.listing?.archived)
  // The menu opens with the open workspace in view, not only when it stands among the first.
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    const el = list?.querySelector<HTMLElement>(`[data-ws-row="${wsId}"]`)
    if (!list || !el) return
    const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
    if (top + el.offsetHeight > list.clientHeight) list.scrollTop = top - (list.clientHeight - el.offsetHeight) / 2
  }, [wsId])

  const row = (w: WorkspaceDTO, muted = false) => (
    <button
      key={w.id}
      type="button"
      data-ws-row={w.id}
      onClick={() => onPick(w)}
      className={`nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm ${w.id === wsId ? 'bg-active font-medium' : 'hover:bg-hover'} ${muted ? 'text-sub' : 'text-ink'}`}
      aria-current={w.id === wsId ? 'true' : undefined}
    >
      <WorkspaceAvatar name={w.name} icon={w.icon} size={18} />
      <span className="min-w-0 flex-1 truncate">{w.name}</span>
      {w.role === 'guest' && <GuestBadge />}
      {w.id === wsId && <CheckIcon size={15} className="text-accent" />}
    </button>
  )

  // The list gives way to the actions under it: it alone scrolls, and in a very low window the whole menu does.
  // It reaches 6px into the menu's own padding, where a scrollbar stands beside the rows and not on them.
  const scroller = 'nd-scroll -mr-1.5 min-h-0 max-h-[min(24rem,50dvh)] pr-1.5 [@media(max-height:560px)]:max-h-none [@media(max-height:560px)]:shrink-0'

  if (!hasArrangement(workspaces, groups)) return <div ref={listRef} className={scroller}>{workspaces.map((w) => row(w))}</div>

  const a = arrangeWorkspaces(workspaces, groups)
  const header = (key: string, label: string, open: boolean, onToggle: () => void, count: number) => (
    <button
      key={`h-${key}`}
      type="button"
      data-ws-group={key}
      aria-expanded={open}
      aria-label={t('wsGroups.toggleGroup', { name: label })}
      onClick={onToggle}
      className="mt-1 flex w-full items-center gap-1 rounded-md px-2 pb-0.5 pt-1 -outline-offset-2 text-left text-xs font-semibold uppercase tracking-wide text-sub hover:text-ink"
    >
      <ChevronRightIcon size={12} className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="font-normal tabular-nums normal-case">{count}</span>
    </button>
  )

  return (
    <div ref={listRef} className={scroller}>
      {a.ungrouped.map((w) => row(w))}
      {switcherParts(a.groups, wsId).map(({ group, depth, open, count, shown, empty }) => (
        <div key={group.id} role="group" aria-label={groupPath(groups, group.id)} style={{ paddingLeft: depth * 14 }}>
          {header(group.id, group.name, open, () => change.mutate({ kind: 'updateGroup', id: group.id, collapsed: open }), count)}
          {shown.map((w) => row(w))}
          {empty && <div className="px-2 py-1 text-xs text-sub">{t('wsGroups.empty')}</div>}
        </div>
      ))}
      {a.archived.length > 0 && (
        <div role="group" aria-label={t('wsGroups.archived')}>
          {header('archived', t('wsGroups.archived'), archivedOpen, () => setArchivedOpen((v) => !v), a.archived.length)}
          {(archivedOpen ? a.archived : a.archived.filter((w) => w.id === wsId)).map((w) => row(w, true))}
        </div>
      )}
    </div>
  )
}
