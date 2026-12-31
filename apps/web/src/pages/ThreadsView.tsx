import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { CommentDTO, ThreadSummaryDTO } from '@inkling/shared'
import { ApiError, qk, qkAdmin, useComments, useMe, useMembers, usePageLock, useUpdateComment } from '../api'
import { CommentRow } from '../components/comments/CommentRow'
import { OpenQuestions } from '../components/comments/OpenQuestions'
import { QuestionAnswer } from '../components/comments/QuestionAnswer'
import { ReplyBox } from '../components/comments/ReplyBox'
import { useSeenThreads } from '../components/comments/useSeenThreads'
import { Spinner } from '../components/Spinner'
import { CheckIcon, MessageIcon } from '../components/Icons'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button, IconButton } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Segmented } from '../components/ui/Field'
import { Group, RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { useFollowThread, useMarkThreadRead, useThreads } from '../laterApi'
import { commentPreview } from '../lib/commentMarkup'
import { buildThreads, threadRows, type CommentThread } from '../lib/commentThreads'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { useT } from '../i18n'
import '../components/lists.css'

// Threads view (docs/adr/1412-*, 2651-*): followed comment threads with replies by others since I last
// read them, newest activity first. A thread opens in place: it is read, answered and resolved here, and
// "Show in page" goes to where it was written.

const NO_THREADS: CommentThread[] = []
const NONE: ReadonlySet<string> = new Set()

const ACTIONS = '-ml-2.5 flex flex-wrap items-center gap-1'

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
      {thread.root.question && (
        <QuestionAnswer pageId={th.pageId} threadId={th.threadId} blockId={thread.blockId} question={thread.root.question} canComment={canComment} resolved={thread.resolved} />
      )}
      {thread.replies.length > 0 && <div className="flex flex-col gap-3 pl-4">{thread.replies.map((r) => row(r))}</div>}
      <span ref={seenRef} data-seen-thread={th.threadId} aria-hidden className="-mt-3 block h-px" />
      {canComment && myId ? (
        <ReplyBox pageId={th.pageId} threadId={th.threadId} blockId={thread.blockId} myId={myId} members={people} onEscape={onClose} />
      ) : (
        lock.data && <p className="text-xs text-sub">{t('threads.noComment')}</p>
      )}
      <div className={ACTIONS}>
        {canComment && (
          <Button
            variant="quiet"
            size="sm"
            icon={<CheckIcon size={14} />}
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
          >
            {thread.resolved ? t('comments.reopen') : t('comments.resolve')}
          </Button>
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
      <Button variant="quiet" size="sm" onClick={() => navigate(`/w/${wsId}/p/${th.pageId}?thread=${th.threadId}`)}>
        {t('threads.showInPage')}
      </Button>
      <Button
        variant="quiet"
        size="sm"
        onClick={() => {
          follow.mutate({ threadId: th.threadId, following: false })
          onLeave(th.threadId)
        }}
      >
        {t('threads.unfollow')}
      </Button>
    </>
  )
  // who spoke last, else who began it
  const by = th.lastReply ? (th.lastReply.author ?? t('notifications.someone')) : (th.rootAuthor ?? t('notifications.someone'))
  const page = th.pageTitle || t('common.untitled')
  return (
    <li
      data-testid="thread-item"
      data-new={th.newReplies}
      onKeyDown={(e) => {
        // not from a question floating over the row: React sends its keys here too
        if (e.key !== 'Escape' || !open || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
        e.preventDefault()
        close()
      }}
    >
      <div className="nd-row nd-row-press">
        <button
          ref={toggleRef}
          type="button"
          onClick={() => (open ? onClose(th.threadId) : onOpen(th))}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          className="nd-row-main gap-2.5"
        >
          <WorkspaceAvatar name={by} size={20} />
          <RowText
            title={<span className={fresh ? 'font-semibold' : ''}>{open ? page : commentPreview(th.rootExcerpt)}</span>}
            sub={
              <span className="truncate">
                {!open && `${page} · `}
                {resolved && `${t('threads.resolved')} · `}
                {th.anchorGone && (
                  <span title={t('comments.blockGoneHint')} data-testid="thread-block-gone">
                    {t('threads.blockGone')} ·{' '}
                  </span>
                )}
                {th.lastReply && !open ? `${by}: ${commentPreview(th.lastReply.excerpt)}` : t('threads.replies', { count: th.replies })}
              </span>
            }
          />
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-sub">
            {fresh && !open && (
              <span className="min-w-5 rounded-full bg-accent-fill px-1.5 text-center font-medium leading-5 tabular-nums text-white" data-testid="thread-new">
                {th.newReplies}
                <span className="sr-only">{` ${t('threads.newReplies', { count: th.newReplies })}`}</span>
              </span>
            )}
            {relativeTime(th.lastActivityAt)}
          </span>
        </button>
        {/* not under a finger: opening the thread reads it */}
        {fresh && !open && (
          <IconButton label={t('threads.markRead')} onClick={() => read.mutate(th.threadId)} className="nd-late-tool pointer-coarse:hidden!">
            <CheckIcon size={15} />
          </IconButton>
        )}
      </div>
      {open && (
        // under the words of the row, on a phone a little further out
        <div id={bodyId} className="px-2 pb-3 pt-1 sm:pl-[2.375rem]">
          {thread ? (
            <OpenThread th={th} thread={thread} wsId={wsId} onClose={close} actions={actions} />
          ) : (
            <>
              {all ? (
                <p className="text-sm text-sub">{t('threads.deleted')}</p>
              ) : comments.isError ? (
                <Notice tone="danger">{t('threads.loadError')}</Notice>
              ) : (
                <div className="flex justify-center py-3">
                  <Spinner size={16} />
                </div>
              )}
              <div className={`${ACTIONS} mt-1`}>{actions}</div>
            </>
          )}
        </div>
      )}
    </li>
  )
}

export function ThreadsView() {
  const { wsId } = useParams()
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

  const asked = threads.data?.questions ?? []

  return (
    <Screen title={<>{t('threads.title')}{threads.isFetching && <Spinner size={12} />}</>}>
      <OpenQuestions key={ws} wsId={ws} questions={asked} />
      <Segmented
        className="self-start"
        label={t('threads.title')}
        value={all ? 'all' : 'new'}
        onChange={(v) => setAll(v === 'all')}
        options={[
          { value: 'new', label: t('threads.tabNew') },
          { value: 'all', label: t('threads.tabAll') },
        ]}
      />
      {threads.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : threads.isError ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void threads.refetch()}>{t('common.retry')}</Button>}>
          {t('lists.loadFailed')}
        </Notice>
      ) : list.length === 0 ? (
        // "nothing new" is not what the reader of an open question should see
        asked.length > 0 ? null : all ? (
          <EmptyState icon={<MessageIcon size={20} />} title={t('threads.emptyAll')} hint={t('threads.emptyAllHint')} />
        ) : (
          <EmptyState icon={<MessageIcon size={20} />} title={t('threads.empty')} action={<Button onClick={() => setAll(true)}>{t('threads.seeAll')}</Button>} />
        )
      ) : (
        <Group>
          <ul data-testid="threads-list">
            {list.map((th) => (
              <ThreadRow key={th.threadId} th={th} wsId={ws} open={open.has(th.threadId)} onOpen={onOpen} onClose={onClose} onLeave={onLeave} />
            ))}
          </ul>
        </Group>
      )}
    </Screen>
  )
}
