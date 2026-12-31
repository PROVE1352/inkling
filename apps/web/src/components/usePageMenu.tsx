import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { BookmarkDTO, PageMetaDTO } from '@inkling/shared'
import { aiRequestsToAnswer } from '../aiAccessApi'
import {
  ApiError,
  qk,
  triggerDownload,
  useDuplicatePage,
  useExpandToCanvas,
  useToggleBookmark,
  useUpdatePage,
  useWorkspaces,
} from '../api'
import { t, useT, type TKey } from '../i18n'
import { copyText } from '../lib/clipboard'
import { pageMenuEntries, type PageMenuId } from '../lib/pageMenu'
import { toast } from '../lib/toast'
import { useIsGuest } from '../lib/useGuest'
import { useChildSort, usePinPage, useSetAgentDefaultParent } from '../sidebarOrderApi'
import { isQuickNote } from '../lib/quickNote'
import { PrinterIcon } from './ExportPdfButton'
import { AddToPageModal } from './quickNote/AddToPageModal'
import {
  AgentIcon,
  CanvasIcon,
  CopyIcon,
  DatabaseIcon,
  DividerIcon,
  DownloadIcon,
  EditIcon,
  FileTextIcon,
  FolderPlusIcon,
  GlobeIcon,
  LinkIcon,
  LockIcon,
  MoreHorizontalIcon,
  MoveIcon,
  PinIcon,
  PlusIcon,
  SortTitleIcon,
  StarIcon,
  TemplateIcon,
  TrashIcon,
  UploadIcon,
  WidthIcon,
} from './Icons'
import type { MenuEntry, MenuItem } from './MenuList'
import { AiAccessModal, AiRequestsModal } from './AiAccessModal'
import { MoveModal } from './MoveModal'
import { NotionPublishModal } from './NotionPublishModal'
import { PageLockModal } from './PageLockModal'
import { SaveAsTemplateModal } from './SaveAsTemplateModal'
import { ShareModal } from './ShareModal'

const LOOK: Record<PageMenuId, { label: TKey; icon: ReactNode }> = {
  subpage: { label: 'rowMenu.subpage', icon: <PlusIcon size={16} /> },
  rename: { label: 'common.rename', icon: <EditIcon size={15} /> },
  duplicate: { label: 'common.duplicate', icon: <CopyIcon size={15} /> },
  copyLink: { label: 'common.copyLink', icon: <LinkIcon size={15} /> },
  move: { label: 'rowMenu.moveTo', icon: <MoveIcon size={15} /> },
  share: { label: 'rowMenu.shareToWeb', icon: <GlobeIcon size={15} /> },
  aiAccess: { label: 'aiAccess.menu', icon: <AgentIcon size={15} /> },
  exportMd: { label: 'rowMenu.exportMd', icon: <DownloadIcon size={15} /> },
  exportCanvas: { label: 'rowMenu.exportCanvas', icon: <DownloadIcon size={15} /> },
  exportZip: { label: 'rowMenu.exportZip', icon: <DownloadIcon size={15} /> },
  exportPdf: { label: 'exportPdf.label', icon: <PrinterIcon size={15} /> },
  notion: { label: 'rowMenu.sendToNotion', icon: <UploadIcon size={15} /> },
  favorite: { label: 'rowMenu.addFavorite', icon: <StarIcon size={15} /> },
  pin: { label: 'rowMenu.pin', icon: <PinIcon size={15} /> },
  subfolder: { label: 'rowMenu.subfolder', icon: <FolderPlusIcon size={15} /> },
  subdatabase: { label: 'rowMenu.subdatabase', icon: <DatabaseIcon size={15} /> },
  dividerAdd: { label: 'rowMenu.dividerAdd', icon: <DividerIcon size={15} /> },
  dividerRename: { label: 'rowMenu.dividerRename', icon: <DividerIcon size={15} /> },
  dividerRemove: { label: 'rowMenu.dividerRemove', icon: <DividerIcon size={15} /> },
  dividerAi: { label: 'rowMenu.dividerAi', icon: <AgentIcon size={15} /> },
  sortByTitle: { label: 'rowMenu.sortByTitle', icon: <SortTitleIcon size={15} /> },
  addTo: { label: 'rowMenu.addTo', icon: <FileTextIcon size={15} /> },
  template: { label: 'rowMenu.saveAsTemplate', icon: <TemplateIcon size={15} /> },
  canvas: { label: 'rowMenu.expandToCanvas', icon: <CanvasIcon size={15} /> },
  fullWidth: { label: 'rowMenu.fullWidth', icon: <WidthIcon size={15} /> },
  lock: { label: 'rowMenu.editLock', icon: <LockIcon size={15} /> },
  agentDefault: { label: 'rowMenu.agentDefault', icon: <AgentIcon size={15} /> },
  delete: { label: 'common.delete', icon: <TrashIcon size={15} /> },
}

type Dialog = 'addTo' | 'move' | 'notion' | 'share' | 'lock' | 'template' | 'aiAccess' | 'aiRequests' | 'dividerAi'

/**
 * The menu of a page for a sidebar row and for the bar over the open page (docs/adr/2690-*): the same items, words
 * and order. What differs by place is passed in: how to rename, add a page and delete, and what only one of them has.
 * `dialogs` is rendered next to the menu, it outlives it.
 */
export function usePageMenu({
  wsId,
  page,
  place,
  readOnly,
  locked = !!page.editLocked,
  expand,
  navigate,
  onRename,
  onAddChild,
  onDelete,
  onDivider,
  onPrint,
  onShare,
  onLock,
}: {
  wsId: string
  page: PageMetaDTO
  place: 'row' | 'head'
  readOnly?: boolean
  /** locked by itself or from above, where that is known */
  locked?: boolean
  /** opens a row of the tree, so what was just made is in sight */
  expand: (id: string) => void
  navigate: (to: string) => void
  onRename: () => void
  onAddChild: (kind: 'doc' | 'folder' | 'collection') => void
  onDelete: () => void
  onDivider?: { add: () => void; rename: () => void; remove: () => void }
  onPrint?: () => void
  /** the caller has these dialogs open from elsewhere too */
  onShare?: () => void
  onLock?: () => void
}): { groups: () => MenuEntry[][]; dividerGroup: () => MenuEntry[]; dialogs: ReactNode; guest: boolean; run: Record<PageMenuId, () => void>; canManage: boolean } {
  useT()
  const guest = useIsGuest(wsId)
  const ws = useWorkspaces().data?.find((w) => w.id === wsId)
  const updatePage = useUpdatePage(wsId)
  const duplicatePage = useDuplicatePage(wsId)
  const expandCanvas = useExpandToCanvas(wsId)
  const toggleBookmark = useToggleBookmark(wsId)
  // Sidebar order (docs/adr/2590-*..2592-*): pin for everyone, title order of the subpages, agents' default place.
  const pinPage = usePinPage(wsId)
  const childSort = useChildSort(wsId)
  const setAgentDefault = useSetAgentDefaultParent(wsId)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const close = () => setDialog(null)
  // Read when the menu opens: a sidebar has thousands of rows, none of them listens for requests or favorites.
  // A query a row holds without reading it in its render draws the row again for anything about the query, such as
  // its data growing old, one commit for each row (docs/PERFORMANCE.md, 0.46).
  const qc = useQueryClient()
  const waiting = () => aiRequestsToAnswer(qc, wsId, page.id).length
  const failed = (err: unknown) => toast({ message: err instanceof ApiError ? err.message : t('tree.orderFailed') })
  const title = () => page.title || t('common.untitled')

  const run: Record<PageMenuId, () => void> = {
    subpage: () => onAddChild('doc'),
    subfolder: () => onAddChild('folder'),
    subdatabase: () => onAddChild('collection'),
    rename: onRename,
    duplicate: () => {
      if (duplicatePage.isPending) return
      duplicatePage.mutate(page.id, {
        onSuccess: (dup) => {
          const root = dup[0]
          if (!root) return
          if (page.parentId) expand(page.parentId)
          navigate(`/w/${wsId}/p/${root.id}`)
          toast({ message: t('tree.duplicated', { title: title() }) })
        },
        onError: () => toast({ message: t('tree.duplicateFailed') }),
      })
    },
    copyLink: () =>
      void copyText(`${window.location.origin}/w/${wsId}/p/${page.id}`).then((ok) =>
        toast({ message: t(ok ? 'shared.linkCopied' : 'rowMenu.copyFailed') }),
      ),
    move: () => setDialog('move'),
    share: onShare ?? (() => setDialog('share')),
    // an AI that waits for an answer about this page comes first; the settings are one press further
    aiAccess: () => setDialog(waiting() ? 'aiRequests' : 'aiAccess'),
    // the Markdown download keeps charts, database views and query results (docs/adr/2122-*)
    exportMd: () => triggerDownload(`/api/pages/${page.id}/export?format=md&notation=file`),
    exportCanvas: () => triggerDownload(`/api/pages/${page.id}/export?format=canvas`),
    exportZip: () => triggerDownload(`/api/pages/${page.id}/export?format=zip`),
    exportPdf: () => onPrint?.(),
    notion: () => setDialog('notion'),
    favorite: () => toggleBookmark.mutate(page),
    pin: () => pinPage.mutate({ id: page.id, pinned: !page.pinned }, { onError: failed }),
    dividerAdd: () => onDivider?.add(),
    dividerRename: () => onDivider?.rename(),
    dividerRemove: () => onDivider?.remove(),
    dividerAi: () => setDialog('dividerAi'),
    sortByTitle: () => childSort.mutate({ id: page.id, childSort: page.childSort === 'title' ? 'manual' : 'title' }, { onError: failed }),
    addTo: () => setDialog('addTo'),
    template: () => setDialog('template'),
    canvas: () => {
      if (expandCanvas.isPending) return
      expandCanvas.mutate(page.id, {
        onSuccess: (created) => {
          if (page.parentId) expand(page.parentId)
          navigate(`/w/${wsId}/p/${created.id}`)
          toast({ message: t('tree.expandedToCanvas', { title: title() }) })
        },
        onError: () => toast({ message: t('tree.expandCanvasFailed') }),
      })
    },
    fullWidth: () => updatePage.mutate({ id: page.id, input: { fullWidth: !page.fullWidth } }),
    lock: onLock ?? (() => setDialog('lock')),
    agentDefault: () => {
      const on = ws?.agentDefaultParentId !== page.id
      // a command without a place that shows its state: it says what it did
      setAgentDefault.mutate(on ? page.id : null, {
        onSuccess: () => toast({ message: t(on ? 'rowMenu.agentDefaultOn' : 'rowMenu.agentDefaultOff', { title: title() }) }),
        onError: failed,
      })
    },
    delete: onDelete,
  }

  /** the menu of the line above the row */
  const dividerGroup = (): MenuEntry[] =>
    (['dividerRename', 'dividerAi', 'dividerRemove'] as const).map((id) => ({
      id,
      label: t(LOOK[id].label),
      icon: id === 'dividerRemove' ? <TrashIcon size={15} /> : id === 'dividerRename' ? <EditIcon size={15} /> : LOOK[id].icon,
      onSelect: run[id],
    }))

  // Built when the menu opens: a sidebar has hundreds of rows and none of them needs it before.
  const groups = (): MenuEntry[][] => {
    const bookmarked = !!qc.getQueryData<BookmarkDTO[]>(qk.bookmarks(wsId))?.some((b) => b.pageId === page.id)
    const more: Partial<Record<PageMenuId, Partial<MenuItem>>> = {
      rename: { shortcut: place === 'row' ? 'tree.rename' : 'page.renameTitle' },
      favorite: { label: t(bookmarked ? 'rowMenu.removeFavorite' : 'rowMenu.addFavorite') },
      pin: { label: t(page.pinned ? 'rowMenu.unpin' : 'rowMenu.pin') },
      sortByTitle: { checked: page.childSort === 'title' },
      fullWidth: { checked: !!page.fullWidth },
      lock: { checked: locked, state: t('lock.badge') },
      aiAccess: { waiting: waiting() },
      exportPdf: { testId: 'page-pdf-button' },
      // ⌘⌫ is a key of the tree
      delete: { danger: true, shortcut: place === 'row' ? 'tree.delete' : undefined },
    }
    const item = (id: PageMenuId): MenuItem => ({ id, label: t(LOOK[id].label), icon: LOOK[id].icon, onSelect: run[id], ...more[id] })
    return pageMenuEntries({ page, place, guest, readOnly, note: isQuickNote(page), canPrint: !!onPrint }).map((g) =>
      g.map((e) =>
        typeof e === 'string'
          ? item(e)
          : {
              id: e.sub,
              label: t(e.sub === 'export' ? 'rowMenu.export' : 'page.moreTools'),
              icon: e.sub === 'export' ? <DownloadIcon size={15} /> : <MoreHorizontalIcon size={15} />,
              groups: e.groups.map((ids) => ids.map(item)),
            },
      ),
    )
  }

  const dialogs = dialog && (
    <>
      {dialog === 'addTo' && <AddToPageModal open onClose={close} wsId={wsId} page={page} />}
      {dialog === 'move' && <MoveModal open onClose={close} wsId={wsId} pageId={page.id} />}
      {dialog === 'notion' && <NotionPublishModal open onClose={close} pageId={page.id} pageTitle={page.title} />}
      {dialog === 'share' && <ShareModal open onClose={close} page={page} />}
      {dialog === 'lock' && <PageLockModal open onClose={close} wsId={wsId} page={page} />}
      {dialog === 'aiRequests' && <AiRequestsModal open onClose={close} wsId={wsId} pageId={page.id} onSettings={() => setDialog('aiAccess')} />}
      {(dialog === 'aiAccess' || dialog === 'dividerAi') && (
        <AiAccessModal open onClose={close} wsId={wsId} page={page} target={dialog === 'aiAccess' ? 'page' : 'section'} />
      )}
      {dialog === 'template' && <SaveAsTemplateModal open onClose={close} wsId={wsId} page={page} />}
    </>
  )
  return { groups, dividerGroup, dialogs, guest, run, canManage: !!ws?.can?.manage }
}
