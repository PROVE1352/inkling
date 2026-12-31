import { useState } from 'react'
import type { CommentDTO, MemberDTO } from '@inkling/shared'
import { useDeleteComment, useUpdateComment } from '../../api'
import { useT } from '../../i18n'
import { relativeTime } from '../../lib/time'
import { ConfirmPopover } from '../ConfirmPopover'
import { TrashIcon } from '../Icons'
import { CommentBody } from './CommentBody'
import { CommentComposer } from './CommentComposer'

/** One comment with its Edit and Delete, in the page's panel and in the Threads view. */
export function CommentRow({
  comment,
  canManage,
  canEdit,
  pageId,
  members,
  replies = 0,
  large = false,
}: {
  comment: CommentDTO
  canManage: boolean
  canEdit: boolean
  pageId: string
  members: MemberDTO[]
  /** first comment of a thread: how many replies go with it */
  replies?: number
  /** the Threads view: the reading size of a page */
  large?: boolean
}) {
  const tr = useT()
  const update = useUpdateComment(pageId)
  const del = useDeleteComment(pageId)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState(false)

  if (editing) {
    return (
      <CommentComposer
        members={members}
        placeholder={tr('comments.editPlaceholder')}
        submitLabel={tr('common.save')}
        autoFocus
        initialValue={comment.body}
        onSubmit={(body) => update.mutateAsync({ id: comment.id, body }, { onSuccess: () => setEditing(false) })}
        onCancel={() => setEditing(false)}
      />
    )
  }

  return (
    <div className="group/comment flex flex-col gap-0.5">
      <div className="flex min-h-6 items-center gap-1.5">
        <span className="truncate text-[0.8125rem] font-medium text-ink">
          {comment.author.name}
        </span>
        {comment.viaClient && (
          // Posted by an agent through MCP (docs/adr/0936-*); plain text, React escapes it.
          <span className="shrink-0 truncate text-xs text-sub" title={comment.viaClient}>
            {tr('comments.via', { client: comment.viaClient })}
          </span>
        )}
        <span className="shrink-0 text-xs text-sub">
          {relativeTime(comment.createdAt)}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/comment:opacity-100 group-hover/comment:opacity-100 pointer-coarse:opacity-100">
          {canEdit && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="nd-tap rounded px-1 py-0.5 text-xs text-sub hover:bg-hover hover:text-ink pointer-coarse:px-2"
            >
              {tr('common.edit')}
            </button>
          )}
          {canManage && (
            // there is no undo, and a first comment takes everyone's replies with it
            <ConfirmPopover
              open={asking}
              onCancel={() => setAsking(false)}
              onConfirm={() => {
                setAsking(false)
                del.mutate(comment.id)
              }}
              message={replies > 0 ? tr('comments.deleteThreadConfirm', { count: replies }) : tr('comments.deleteConfirm')}
            >
              <button
                type="button"
                onClick={() => setAsking(true)}
                aria-label={tr('comments.delete')}
                className="nd-tap rounded p-0.5 text-sub hover:bg-hover hover:text-red-500 pointer-coarse:mx-2.5"
              >
                <TrashIcon size={14} />
              </button>
            </ConfirmPopover>
          )}
        </span>
      </div>
      <CommentBody body={comment.body} className={large ? 'text-sm' : 'text-[0.8125rem] leading-5'} />
    </div>
  )
}
