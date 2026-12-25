import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { CommentDTO, MemberDTO } from '@inkling/shared'
import { useComments, useCreateComment, useMe, useUpdateComment } from '../../api'
import type { InklingEditor } from '../CollabEditor'
import { BellIcon, CheckIcon, MessageIcon, ReplyIcon } from '../Icons'
import { CommentComposer } from './CommentComposer'
import { CommentRow } from './CommentRow'
import { goToBlock, sayBlockGone } from './goToBlock'
import { ReplyBox, replyDraftKey } from './ReplyBox'
import { useBlockTexts } from './useBlockTexts'
import { useSeenThreads } from './useSeenThreads'
import { useT } from '../../i18n'
import { useFollowThread, usePageThreads } from '../../laterApi'
import { LaterButton } from '../LaterPanel'
import { useCommand } from '../../lib/shortcuts'
import { loadCommentDraft } from '../../lib/commentDrafts'
import { buildThreads, type CommentThread } from '../../lib/commentThreads'
import { onBlockCommentRequest, pendingBlockComment } from '../../lib/commentRequest'

// ---------------------------------------------------------------------------
// Thread card
// ---------------------------------------------------------------------------

function ThreadCard({
  thread,
  pageId,
  members,
  myId,
  isOwner,
  blockText,
  seenRef,
  canComment = true,
  following,
}: {
  thread: CommentThread
  pageId: string
  members: MemberDTO[]
  myId: string | undefined
  isOwner: boolean
  /** Text of the commented block; null: the block was deleted (docs/adr/2652-*); undefined: not known yet. */
  blockText: string | null | undefined
  /** For the mark after the last comment: the thread counts as read once it was on the screen. */
  seenRef: (el: HTMLElement | null) => (() => void) | undefined
  canComment?: boolean
  /** I follow this thread (docs/adr/1412-*); undefined while loading. */
  following?: boolean
}) {
  const tr = useT()
  const follow = useFollowThread(pageId)
  const update = useUpdateComment(pageId)
  // An unsent reply opens its box again, without taking the caret from the page.
  const [replying, setReplying] = useState<'no' | 'asked' | 'restored'>(() =>
    myId && loadCommentDraft(replyDraftKey(myId, thread.root.threadId)) ? 'restored' : 'no',
  )

  const gone = blockText === null
  const text = (blockText ?? '').trim()
  const preview = gone ? tr('comments.blockGone') : !text ? tr('comments.block') : text.length > 40 ? `${text.slice(0, 40)}…` : text

  const canManage = (c: CommentDTO) => c.author.id === myId || isOwner
  const canEdit = (c: CommentDTO) => !!myId && c.author.id === myId

  return (
    <div
      data-thread-id={thread.root.threadId}
      data-block-id={thread.blockId}
      className="flex flex-col gap-2 rounded-md border border-line p-2"
    >
      <button
        type="button"
        onClick={() => {
          if (gone || (!goToBlock(thread.blockId) && blockText !== undefined)) sayBlockGone()
        }}
        title={gone ? tr('comments.blockGoneHint') : tr('comments.goToBlock')}
        data-testid={gone ? 'thread-block-gone' : undefined}
        className="nd-tap flex items-center gap-1 text-left text-xs text-sub hover:text-accent"
      >
        <MessageIcon size={12} className="shrink-0" />
        <span className={`min-w-0 ${gone ? '' : 'truncate italic'}`}>{preview}</span>
      </button>

      <CommentRow
        comment={thread.root}
        canManage={canComment && canManage(thread.root)}
        canEdit={canComment && canEdit(thread.root)}
        pageId={pageId}
        members={members}
        replies={thread.replies.length}
      />

      {thread.replies.length > 0 && (
        <div className="flex flex-col gap-2 border-l border-line pl-2">
          {thread.replies.map((r) => (
            <CommentRow
              key={r.id}
              comment={r}
              canManage={canComment && canManage(r)}
              canEdit={canComment && canEdit(r)}
              pageId={pageId}
              members={members}
            />
          ))}
        </div>
      )}
      <span ref={seenRef} data-seen-thread={thread.root.threadId} aria-hidden className="-mt-2 block h-px" />

      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => follow.mutate({ threadId: thread.root.threadId, following: !following })}
          aria-pressed={!!following}
          title={tr('threads.followHint')}
          data-testid="thread-follow"
          className={`nd-tap flex items-center gap-1 rounded px-1.5 py-0.5 text-xs hover:bg-hover ${
            following ? 'text-accent' : 'text-sub hover:text-ink'
          }`}
        >
          <BellIcon size={12} /> {following ? tr('threads.following') : tr('threads.follow')}
        </button>
        <LaterButton target={{ kind: 'thread', threadId: thread.root.threadId }} />
      </div>

      {canComment && myId && replying !== 'no' ? (
        <ReplyBox
          pageId={pageId}
          threadId={thread.root.threadId}
          blockId={thread.blockId}
          myId={myId}
          members={members}
          autoFocus={replying === 'asked'}
          onSent={() => setReplying('no')}
          onCancel={() => setReplying('no')}
          onEscape={() => setReplying('no')}
        />
      ) : !canComment ? null : (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setReplying('asked')}
            className="nd-tap flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-sub hover:bg-hover hover:text-ink"
          >
            <ReplyIcon size={12} /> {tr('comments.reply')}
          </button>
          <button
            type="button"
            onClick={() =>
              update.mutate({ id: thread.root.id, resolved: !thread.resolved })
            }
            className={`nd-tap flex items-center gap-1 rounded px-1.5 py-0.5 text-xs hover:bg-hover ${
              thread.resolved ? 'text-green-700 dark:text-green-400' : 'text-sub hover:text-ink'
            }`}
          >
            <CheckIcon size={12} /> {thread.resolved ? tr('comments.resolved') : tr('comments.resolve')}
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export function CommentsPanel({
  wsId: _wsId,
  pageId,
  editor,
  members,
  canComment = true,
  bodySynced = false,
}: {
  wsId: string
  pageId: string
  editor: InklingEditor | null
  members: MemberDTO[]
  /** False when the caller's level on the page is `view` (docs/adr/1251-*): read the threads only. */
  canComment?: boolean
  /** The page body arrived from the server in full: only then does a missing block mean that it was deleted. */
  bodySynced?: boolean
}) {
  const tr = useT()
  const me = useMe()
  const comments = useComments(pageId)
  const create = useCreateComment(pageId)
  const [composeBlockId, setComposeBlockId] = useState<string | null>(null)
  const [showResolved, setShowResolved] = useState(false)

  const threads = useMemo(() => buildThreads(comments.data ?? []), [comments.data])
  // My follow rows on this page (docs/adr/1412-*): one request for every thread card.
  const follows = usePageThreads(pageId, threads.length > 0)
  const followed = useMemo(
    () => new Set((follows.data?.follows ?? []).filter((f) => f.following).map((f) => f.threadId)),
    [follows.data],
  )
  const unread = useMemo(() => new Set(follows.data?.unread ?? []), [follows.data])
  const seenRef = useSeenThreads(pageId, threads, unread)
  const blockIds = useMemo(() => threads.map((t) => t.blockId), [threads])
  const blockTexts = useBlockTexts(editor, blockIds, bodySynced)
  const active = threads.filter((t) => !t.resolved)
  const resolved = threads.filter((t) => t.resolved)

  // Opened at one thread (`?thread=`, PageView): a resolved one is behind the fold.
  const [searchParams] = useSearchParams()
  const askedThread = searchParams.get('thread')
  const askedResolved = !!askedThread && resolved.some((t) => t.root.threadId === askedThread)
  useEffect(() => {
    if (askedResolved) setShowResolved(true)
  }, [askedResolved])

  // thread.toggleFollow (docs/adr/1412-*): the thread card that has the focus presses its own Follow
  // button, so a key does exactly what the button does. No default key; a user can set one.
  const focusedFollowButton = () =>
    (document.activeElement as HTMLElement | null)
      ?.closest('[data-thread-id]')
      ?.querySelector<HTMLButtonElement>('[data-testid="thread-follow"]') ?? null
  useCommand(
    'thread.toggleFollow',
    () => {
      const button = focusedFollowButton()
      if (!button) return false
      button.click()
    },
    () => !!focusedFollowButton(),
  )

  const myId = me.data?.id
  // owners and admins moderate comments (docs/adr/0945-*)
  const isOwner = (members.find((m) => m.id === myId)?.role ?? 'member') !== 'member'

  const rootRef = useRef<HTMLDivElement>(null)
  const composeOn = useCallback((blockId: string) => {
    setComposeBlockId(blockId)
    goToBlock(blockId)
    // a box already open (its draft stays) or one that opens now: write right away
    window.setTimeout(() => rootRef.current?.querySelector<HTMLTextAreaElement>('[data-comment-compose] textarea')?.focus(), 0)
  }, [])

  // "Comment" in the block menu or the text toolbar. The panel is in the page twice (beside the body and as a
  // phone's overlay): the one on screen takes the request.
  useEffect(() => {
    const take = () => {
      const blockId = pendingBlockComment()
      if (!blockId || !canComment || !editor?.getBlock(blockId) || !rootRef.current?.offsetParent) return
      pendingBlockComment(true)
      composeOn(blockId)
    }
    take()
    return onBlockCommentRequest(take)
  }, [canComment, editor, composeOn])

  const startCompose = () => {
    if (!editor) return
    try {
      composeOn(editor.getTextCursorPosition().block.id)
    } catch {
      // ignore when the cursor position is unavailable
    }
  }

  const card = (t: CommentThread) => (
    <ThreadCard
      key={t.root.id}
      thread={t}
      pageId={pageId}
      members={members}
      myId={myId}
      isOwner={isOwner}
      blockText={blockTexts ? (blockTexts.get(t.blockId) ?? null) : undefined}
      seenRef={seenRef}
      canComment={canComment}
      following={follows.data ? followed.has(t.root.threadId) : undefined}
    />
  )

  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      {canComment && (
      <button
        type="button"
        onClick={startCompose}
        disabled={!editor}
        className="flex items-center justify-center gap-1.5 rounded-md border border-line px-2 py-1.5 text-xs text-sub transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-60"
      >
        <MessageIcon size={13} /> {tr('comments.commentOnBlock')}
      </button>
      )}

      {composeBlockId && (
        <div data-comment-compose className="flex flex-col gap-1 rounded-md border border-accent/40 bg-accent-soft/40 p-2">
          <span className="text-xs text-sub">{tr('comments.newThread')}</span>
          <CommentComposer
            members={members}
            placeholder={tr('comments.placeholder')}
            submitLabel={tr('comments.submit')}
            autoFocus
            draftKey={myId && `${myId}:new:${pageId}`}
            onSubmit={async (body, mentionUserIds, mentionConnections) => {
              await create.mutateAsync({
                blockId: composeBlockId,
                body,
                mentionUserIds: mentionUserIds.length ? mentionUserIds : undefined,
                mentionConnections: mentionConnections.length ? mentionConnections : undefined,
              })
              setComposeBlockId(null)
            }}
            onCancel={() => setComposeBlockId(null)}
            onEscape={() => setComposeBlockId(null)}
          />
        </div>
      )}

      {comments.isLoading ? (
        <p className="text-xs text-sub">{tr('common.loading')}</p>
      ) : active.length === 0 && resolved.length === 0 ? (
        <p className="text-xs text-sub">{tr('comments.empty')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {active.map(card)}
        </div>
      )}

      {resolved.length > 0 && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setShowResolved((v) => !v)}
            className="nd-tap self-start text-xs text-sub hover:text-ink"
          >
            {tr(showResolved ? 'comments.hideResolved' : 'comments.showResolved', { count: resolved.length })}
          </button>
          {showResolved && resolved.map(card)}
        </div>
      )}
    </div>
  )
}
