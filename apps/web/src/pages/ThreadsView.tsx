import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { CommentDTO, ThreadSummaryDTO } from '@inkling/shared'
import { ApiError, qk, qkAdmin, useComments, useMe, useMembers, usePageLock, useUpdateComment } from '../api'
import { useLayout } from '../components/AppLayout'
import { CommentRow } from '../components/comments/CommentRow'
import { ReplyBox } from '../components/comments/ReplyBox'
import { useSeenThreads } from '../components/comments/useSeenThreads'
import { ThemeToggle } from '../components/ThemeToggle'
import { NavButtons } from '../components/NavButtons'
import { Spinner } from '../components/Spinner'
import { CheckIcon, ChevronRightIcon, MenuIcon, MessageIcon } from '../components/Icons'
import { useFollowThread, useMarkThreadRead, useThreads } from '../laterApi'
import { commentPreview } from '../lib/commentMarkup'
import { buildThreads, threadRows, type CommentThread } from '../lib/commentThreads'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { useT } from '../i18n'

// Threads view (docs/adr/1412-*, 2651-*): followed comment threads with replies by others since I last
// read them, newest activity first. A thread opens in place: it is read, answered and resolved here, and
// "Show in page" goes to where it was written.

const NO_THREADS: CommentThread[] = []
const NONE: ReadonlySet<string> = new Set()

const chip = 'nd-tap rounded px-1.5 py-1 text-xs text-sub hover:bg-hover hover:text-ink'
const ACTIONS = '-ml-1.5 flex flex-wrap items-center gap-1 pointer-coarse:gap-3'

/** The whole thread under its row: comments, the reply box, Resolve. */
function OpenThread({
  th,
  thread,
  wsId,
  onClose,
  actions,
}: {
  th: ThreadSummaryDTO
  thread: CommentThread
  wsId: string
  onClose: () => void
  /** The row's own buttons: Resolve joins them. */
  actions: ReactNode
}) {
  const t = useT()
  const qc = useQueryClient()
  const me = useMe()
  const members = useMembers(wsId)
  const lock = usePageLock(th.pageId)
  const update = useUpdateComment(th.pageId)
  const list = useMemo(() => [thread], [thread])
  const unread = useMemo(() => (th.newReplies > 0 ? new Set([th.threadId]) : NONE), [th.newReplies, th.threadId])
  const seenRef = useSeenThreads(th.pageId, list, unread)

  const people = members.data ?? []
  const myId = me.data?.id
  // owners and admins moderate comments (docs/adr/0945-*)
  const moderator = (people.find((m) => m.id === myId)?.role ?? 'member') !== 'member'
  const canComment = !!lock.data?.canComment
  const row = (c: CommentDTO, replies = 0) => (
    <CommentRow
      key={c.id}
      comment={c}
      canManage={canComment && (c.author.id === myId || moderator)}
      canEdit={canComment && c.author.id === myId}
      pageId={th.pageId}
      members={people}
      replies={replies}
      large
    />
  )

  return (
    <div className="flex flex-col gap-3">
      {row(thread.root, thread.replies.length)}
      {thread.replies.length > 0 && <div className="flex flex-col gap-3 border-l border-line pl-3">{thread.replies.map((r) => row(r))}</div>}
      <span ref={seenRef} data-seen-thread={th.threadId} aria-hidden className="-mt-3 block h-px" />
      {canComment && myId ? (
        <ReplyBox pageId={th.pageId} threadId={th.threadId} blockId={thread.blockId} myId={myId} members={people} onEscape={onClose} />
      ) : (
        lock.data && <p className="text-xs text-sub">{t('threads.noComment')}</p>
      )}
      <div className={ACTIONS}>
        {canComment && (
          <button
            type="button"
            disabled={update.isPending}
            onClick={() =>
              update.mutate(
                { id: thread.root.id, resolved: !thread.resolved },
                {
                  onError: (e) => {
                    toast({ message: e instanceof ApiError ? e.message : String(e) })
                    qc.invalidateQueries({ queryKey: qkAdmin.pageLock(th.pageId) })
                  },
                },
              )
            }
            data-testid="thread-resolve"
            className={`${chip} flex items-center gap-1`}
          >
            <CheckIcon size={13} /> {thread.resolved ? t('comments.reopen') : t('comments.resolve')}
          </button>
        )}
        {actions}
      </div>
    </div>
  )
}

function ThreadRow({
  th,
  wsId,
  open,
  onOpen,
  onClose,
  onLeave,
}: {
  th: ThreadSummaryDTO
  wsId: string
  open: boolean
  onOpen: (th: ThreadSummaryDTO) => void
  onClose: (threadId: string) => void
  /** The row has nothing to show any more: unfollowed, or a page I can no longer see. */
  onLeave: (threadId: string) => void
}) {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const read = useMarkThreadRead()
  const follow = useFollowThread()
  const bodyId = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)

  const comments = useComments(open ? th.pageId : undefined)
  const all = open ? comments.data : undefined
  const thread = useMemo(() => (all ? buildThreads(all) : NO_THREADS).find((x) => x.root.threadId === th.threadId), [all, th.threadId])
  // The list hears of a new reply first (the inbox notice): fetch it now, not at the next poll.
  const activity = useRef(th.lastActivityAt)
  useEffect(() => {
    if (activity.current === th.lastActivityAt) return
    activity.current = th.lastActivityAt
    if (open) qc.invalidateQueries({ queryKey: qk.comments(th.pageId) })
  }, [th.lastActivityAt, th.pageId, open, qc])
  const lost = open && comments.error instanceof ApiError && (comments.error.status === 404 || comments.error.status === 403)
  useEffect(() => {
    if (lost) onLeave(th.threadId)
  }, [lost, onLeave, th.threadId])

  const close = () => {
    onClose(th.threadId)
    toggleRef.current?.focus()
  }
  const fresh = th.newReplies > 0
  const resolved = thread?.resolved ?? th.resolved
  const actions = (
    <>
      <button type="button" onClick={() => navigate(`/w/${wsId}/p/${th.pageId}?thread=${th.threadId}`)} className={chip}>
        {t('threads.showInPage')}
      </button>
      <button
        type="button"
        onClick={() => {
          follow.mutate({ threadId: th.threadId, following: false })
          onLeave(th.threadId)
        }}
        className={chip}
      >
        {t('threads.unfollow')}
      </button>
    </>
  )
  return (
    <li
      className={`group rounded-md border px-3 py-2.5 ${fresh ? 'border-accent/40 bg-accent-soft/30' : 'border-line'}`}
      data-testid="thread-item"
      data-new={th.newReplies}
      onKeyDown={(e) => {
        // not from a question floating over the row: React sends its keys here too
        if (e.key !== 'Escape' || !open || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
        e.preventDefault()
        close()
      }}
    >
      <div className="flex items-start gap-2">
        <button
          ref={toggleRef}
          type="button"
          onClick={() => (open ? onClose(th.threadId) : onOpen(th))}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          className="nd-tap flex min-w-0 flex-1 flex-col gap-1 text-left"
        >
          <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 text-xs text-sub">
            <span className={`inline-flex shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}>
              <ChevronRightIcon size={13} />
            </span>
            <span className="min-w-0 truncate font-medium text-ink/80">{th.pageTitle || t('common.untitled')}</span>
            {resolved && <span className="shrink-0 text-green-700 dark:text-green-400">· {t('threads.resolved')}</span>}
            {th.anchorGone && (
              <span className="shrink-0" title={t('comments.blockGoneHint')} data-testid="thread-block-gone">
                · {t('threads.blockGone')}
              </span>
            )}
            <span className="shrink-0">· {relativeTime(th.lastActivityAt)}</span>
          </span>
          {!open && (
            <>
              <span className="line-clamp-2 text-sm text-ink">
                {th.rootAuthor && <span className="font-medium">{th.rootAuthor}: </span>}
                {commentPreview(th.rootExcerpt)}
              </span>
              {th.lastReply && (
                <span className="line-clamp-2 border-l border-line pl-2 text-xs text-sub">
                  <span className="font-medium text-ink/80">{th.lastReply.author ?? t('notifications.someone')}: </span>
                  {commentPreview(th.lastReply.excerpt)}
                </span>
              )}
              <span className="flex items-center gap-2 text-xs">
                {fresh ? (
                  <span className="rounded-full bg-accent px-1.5 py-px font-medium text-white" data-testid="thread-new">
                    {t('threads.newReplies', { count: th.newReplies })}
                  </span>
                ) : (
                  <span className="text-sub">{t('threads.replies', { count: th.replies })}</span>
                )}
              </span>
            </>
          )}
        </button>
        {fresh && !open && (
          <button
            type="button"
            onClick={() => read.mutate(th.threadId)}
            aria-label={t('threads.markRead')}
            title={t('threads.markRead')}
            className="nd-tap shrink-0 rounded p-1.5 text-sub hover:bg-hover hover:text-ink"
          >
            <CheckIcon size={15} />
          </button>
        )}
      </div>
      {open && (
        <div id={bodyId} className="mt-2">
          {thread ? (
            <OpenThread th={th} thread={thread} wsId={wsId} onClose={close} actions={actions} />
          ) : all ? (
            <p className="text-xs text-sub">{t('threads.deleted')}</p>
          ) : comments.isError ? (
            <p className="text-xs text-red-600 dark:text-red-400">{t('threads.loadError')}</p>
          ) : (
            <div className="flex justify-center py-3">
              <Spinner size={16} />
            </div>
          )}
        </div>
      )}
      {!thread && <div className={`${ACTIONS} mt-1`}>{actions}</div>}
    </li>
  )
}

export function ThreadsView() {
  const { wsId } = useParams()
  const { onToggleSidebar } = useLayout()
  const t = useT()
  const ws = wsId ?? ''
  const [all, setAll] = useState(false)
  const threads = useThreads(ws, all)
  // Opened during this visit: they stay in the list after they are read (lib/commentThreads.ts).
  const [opened, setOpened] = useState<ReadonlyMap<string, ThreadSummaryDTO>>(new Map())
  const [open, setOpen] = useState<ReadonlySet<string>>(NONE)
  useEffect(() => {
    setOpened(new Map())
    setOpen(NONE)
  }, [ws])
  // what the server says about opened threads that left the list of new replies
  const everything = useThreads(ws, true, opened.size > 0)
  const list = useMemo(
    () => threadRows(threads.data?.threads ?? [], opened, everything.data?.threads),
    [threads.data, opened, everything.data],
  )
  const onOpen = useCallback((th: ThreadSummaryDTO) => {
    setOpened((m) => (m.has(th.threadId) ? m : new Map(m).set(th.threadId, th)))
    setOpen((s) => new Set(s).add(th.threadId))
  }, [])
  const onClose = useCallback((id: string) => setOpen((s) => new Set([...s].filter((x) => x !== id))), [])
  const onLeave = useCallback(
    (id: string) => {
      onClose(id)
      setOpened((m) => new Map([...m].filter(([x]) => x !== id)))
    },
    [onClose],
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="nd-bar flex h-12 shrink-0 items-center gap-2 pl-3 pr-14">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={t('due.toggleSidebar')}
          className="rounded-md p-1.5 text-sub transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <MenuIcon size={18} />
        </button>
        <NavButtons />
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-ink">
          <MessageIcon size={16} className="text-sub" />
          <span className="font-medium">{t('threads.title')}</span>
          {threads.isFetching && <Spinner size={12} />}
        </div>
        <ThemeToggle />
      </header>

      <div className="nd-under-bar min-h-0 flex-1 overflow-y-auto">
        <div className="nd-enter mx-auto max-w-3xl px-3 py-5 sm:px-6 sm:py-8">
          <div className="flex flex-wrap items-center gap-2 px-1">
            <p className="min-w-0 flex-1 text-xs text-sub">{t('threads.subtitle')}</p>
            <label className="flex items-center gap-1.5 text-xs text-sub pointer-coarse:min-h-11">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
              {t('threads.showAll')}
            </label>
          </div>
          <div className="mt-4">
            {threads.isLoading ? (
              <div className="flex justify-center py-8">
                <Spinner size={20} />
              </div>
            ) : list.length === 0 ? (
              <p className="py-8 text-center text-sm text-sub">{all ? t('threads.emptyAll') : t('threads.empty')}</p>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="threads-list">
                {list.map((th) => (
                  <ThreadRow key={th.threadId} th={th} wsId={ws} open={open.has(th.threadId)} onOpen={onOpen} onClose={onClose} onLeave={onLeave} />
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
