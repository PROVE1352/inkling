import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import type { PageMetaDTO } from '@inkling/shared'
import { useAiRequestsToAnswer } from '../aiAccessApi'
import { useCreatePage, useDeletePage, useRestorePage } from '../api'
import { useT } from '../i18n'
import { confirmTrash } from '../lib/confirm'
import { openNewDatabase } from '../lib/newDatabase'
import { canRunOnPage } from '../lib/pageMenu'
import { hasAnswers } from '../lib/recall'
import { runCommand, useCommand } from '../lib/shortcuts'
import { toast } from '../lib/toast'
import { requestTreeExpand } from '../lib/treeExpand'
import type { InklingEditor } from './CollabEditor'
import { MoreHorizontalIcon, SlidersIcon } from './Icons'
import { MENU_BOX, MenuList, type MenuItem } from './MenuList'
import { Popover } from './Popover'
import { Recall, RecallIcon } from './Recall'
import { usePageMenu } from './usePageMenu'
import { WaitingDot } from './WaitingDot'

// The ⋯ over the open page (all widths): the menu its sidebar row has (docs/adr/2690-*), with what only an open page
// has in one more submenu, "Page tools" (notifications, present, split, what an agent reads …). They are palette
// commands too, so they can be found by name without the menu. `first` stands at the top: on a phone the right
// panel, which leaves the bar there, and pen mode where there is a pen or a finger to write with.
// `badge` puts a small dot on the button when a folded-away state is on (locked, following).
export function PageHeaderMenu({
  wsId,
  page,
  editor,
  first,
  tools,
  footer,
  badge = false,
  readOnly,
  locked,
  onPrint,
  onShare,
  onLock,
}: {
  wsId: string
  page: PageMetaDTO
  /** the open document's editor; none on a database, a canvas or a folder */
  editor?: InklingEditor | null
  first: MenuItem[]
  tools: MenuItem[][]
  footer?: ReactNode
  badge?: boolean
  readOnly: boolean
  locked: boolean
  onPrint?: () => void
  onShare: () => void
  onLock: () => void
}) {
  const t = useT()
  const navigate = useNavigate()
  // how it was opened: the keyboard starts on the first item, a press leaves every item unmarked
  const [open, setOpen] = useState<{ focus: 'list' | 'first'; room: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  // answered from here without the sidebar: the item "AI access" opens the requests about this page
  const waiting = useAiRequestsToAnswer(wsId, page.id).length
  const createPage = useCreatePage(wsId)
  const deletePage = useDeletePage(wsId)
  const restorePage = useRestorePage(wsId)

  const { groups, dialogs, guest, run, canManage } = usePageMenu({
    wsId,
    page,
    place: 'head',
    readOnly,
    locked,
    expand: requestTreeExpand,
    navigate,
    onRename: () => void runCommand('page.renameTitle'),
    onAddChild: (kind) => {
      // a database asks what it is for first, as from the tree (docs/adr/2671-*)
      if (kind === 'collection') {
        openNewDatabase({
          wsId,
          parentId: page.id,
          onCreated: (created) => {
            requestTreeExpand(page.id)
            navigate(`/w/${wsId}/p/${created.id}`)
          },
        })
        return
      }
      createPage.mutate(
        { workspaceId: wsId, parentId: page.id, kind },
        {
          onSuccess: (created) => {
            requestTreeExpand(page.id)
            if (kind !== 'folder') navigate(`/w/${wsId}/p/${created.id}`)
          },
        },
      )
    },
    // straight to the trash with an undo toast, as in the tree
    onDelete: async () => {
      const title = page.title || t('common.untitled')
      if (!(await confirmTrash(t('tree.trashConfirm', { title })))) return
      deletePage.mutate(page.id, {
        onSuccess: () => {
          toast({ message: t('tree.deleted', { title }), actionLabel: t('toast.undo'), onAction: () => restorePage.mutate(page.id) })
          navigate(`/w/${wsId}`)
        },
      })
    },
    onPrint,
    onShare,
    onLock,
  })

  // Rarely needed, so not in the menu or only here: found by name in ⌘K and ⌘P for the open page.
  const can = (id: Parameters<typeof canRunOnPage>[0]) => () => canRunOnPage(id, { page, guest, readOnly, canManage })
  useCommand('page.fullWidth', run.fullWidth, can('fullWidth'))
  useCommand('page.lock', run.lock, can('lock'))
  useCommand('page.expandCanvas', run.canvas, can('canvas'))
  useCommand('page.agentDefault', run.agentDefault, can('agentDefault'))

  // Cover and recall (docs/adr/3050-*): only over a page that has something to cover.
  const [recalling, setRecalling] = useState(false)
  useEffect(() => setRecalling(false), [page.id])
  const canRecall = () => page.kind === 'doc' && !!editor?.domElement && !recalling && hasAnswers(editor.domElement)
  useCommand('page.recall', () => setRecalling(true), canRecall)
  const recallItem = (): MenuItem[] =>
    canRecall() ? [{ id: 'recall', label: t('recall.menu'), icon: <RecallIcon size={16} />, onSelect: () => setRecalling(true), testId: 'page-recall-button' }] : []
  const endRecall = () => {
    setRecalling(false)
    requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }))
  }

  const list = () => {
    const base = groups()
    const shown = tools.map((g, i) => (i === 0 ? [...g, ...recallItem()] : g)).filter((g) => g.length > 0)
    if (shown.length === 0) return [first, ...base]
    // a guest has one tool or two and no submenus: they stand in the list
    if (guest) return [first, ...base, ...shown]
    const at = base.findIndex((g) => g.some((e) => 'groups' in e))
    return [
      first,
      ...base.map((g, i) => (i === at ? [{ id: 'tools', label: t('page.tools'), icon: <SlidersIcon size={15} />, groups: shown }, ...g] : g)),
    ]
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        // a click made by Enter or Space has no click count
        onClick={(e) =>
          setOpen(
            open
              ? null
              : // the list ends above the end of the window, with the box's own edge and some air
                { focus: e.detail === 0 ? 'first' : 'list', room: window.innerHeight - e.currentTarget.getBoundingClientRect().bottom - 32 },
          )
        }
        aria-label={waiting ? `${t('common.more')}, ${t('aiAccess.waiting', { count: waiting })}` : t('common.more')}
        aria-haspopup="menu"
        aria-expanded={!!open}
        title={t('common.more')}
        data-testid="page-more-menu"
        className={`nd-icon-btn ${open ? 'bg-hover text-ink!' : ''}`}
      >
        <span className="relative block">
          <MoreHorizontalIcon size={18} />
          {waiting > 0 ? <WaitingDot count={waiting} /> : badge && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />}
        </span>
      </button>
      {open && (
        <Popover anchorRef={btnRef} align="end" onClose={() => setOpen(null)} className={MENU_BOX}>
          <MenuList groups={list()} label={t('common.more')} onClose={() => setOpen(null)} focus={open.focus} maxHeight={open.room} footer={footer} />
        </Popover>
      )}
      {dialogs}
      {recalling && editor && (
        <Recall
          key={`recall:${page.id}`}
          editor={editor}
          title={page.title}
          onClose={endRecall}
          onEmpty={() => {
            endRecall()
            toast({ message: t('recall.nothing') })
          }}
        />
      )}
    </>
  )
}
