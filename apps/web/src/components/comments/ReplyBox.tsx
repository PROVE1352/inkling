import type { MemberDTO } from '@inkling/shared'
import { useCreateComment } from '../../api'
import { useT } from '../../i18n'
import { CommentComposer } from './CommentComposer'

/** The place an unsent reply is kept under: the same in the page's panel and in the Threads view. */
export const replyDraftKey = (userId: string, threadId: string) => `${userId}:reply:${threadId}`

/** Writes a reply into a thread. */
export function ReplyBox({
  pageId,
  threadId,
  blockId,
  myId,
  members,
  autoFocus,
  onSent,
  onCancel,
  onEscape,
}: {
  pageId: string
  threadId: string
  blockId: string
  myId: string
  members: MemberDTO[]
  autoFocus?: boolean
  onSent?: () => void
  onCancel?: () => void
  onEscape?: () => void
}) {
  const tr = useT()
  const create = useCreateComment(pageId)
  return (
    <CommentComposer
      members={members}
      placeholder={tr('comments.replyPlaceholder')}
      submitLabel={tr('comments.reply')}
      autoFocus={autoFocus}
      draftKey={replyDraftKey(myId, threadId)}
      onSubmit={async (body, mentionUserIds, mentionConnections) => {
        await create.mutateAsync({
          blockId,
          body,
          threadId,
          mentionUserIds: mentionUserIds.length ? mentionUserIds : undefined,
          mentionConnections: mentionConnections.length ? mentionConnections : undefined,
        })
        onSent?.()
      }}
      onCancel={onCancel}
      onEscape={onEscape}
    />
  )
}
