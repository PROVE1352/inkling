import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { OpenQuestionDTO, QuestionDTO } from '@inkling/shared'
import { useMe, useMembers, usePageLock } from '../../api'
import { useT } from '../../i18n'
import { waitingRows, type WaitingRow } from '../../lib/openQuestions'
import { relativeTime } from '../../lib/time'
import { AgentIcon } from '../Icons'
import { Group } from '../ui/Group'
import { CommentBody } from './CommentBody'
import { QuestionAnswer } from './QuestionAnswer'
import { ReplyBox } from './ReplyBox'

/**
 * The questions of agents that wait for me, on top of the Threads view (docs/adr/3074-*). One that is answered here
 * stays, with its answer, until the view is left: what was just pressed does not vanish under the finger.
 */
export function OpenQuestions({ wsId, questions }: { wsId: string; questions: OpenQuestionDTO[] }) {
  const t = useT()
  const { rows, list } = useQuestionList(wsId, questions)
  if (!rows.length) return null
  return (
    <Group title={t('questions.title')} count={rows.filter((r) => !r.answered).length || undefined} testId="open-questions">
      {list}
    </Group>
  )
}

/** The questions as rows of whatever they stand in; the caller keeps it on the screen for as long as answers are to stay. */
export function useQuestionList(wsId: string, questions: OpenQuestionDTO[]): { rows: WaitingRow[]; list: ReactNode } {
  const [done, setDone] = useState<ReadonlyMap<string, { q: OpenQuestionDTO; text: string | null }>>(new Map())
  const rows = waitingRows(questions, done)
  const list = (
    <ul>
      {rows.map((r) => (
        <OpenQuestion
          key={r.q.threadId}
          q={r.q}
          wsId={wsId}
          answered={r.answered}
          onAnswer={(text) => setDone((m) => new Map(m).set(r.q.threadId, { q: r.q, text }))}
        />
      ))}
    </ul>
  )
  return { rows, list }
}

function OpenQuestion({
  q,
  wsId,
  answered,
  onAnswer,
}: {
  q: OpenQuestionDTO
  wsId: string
  /** Answered during this visit: the option picked, null = in words. */
  answered: { text: string | null } | null
  onAnswer: (text: string | null) => void
}) {
  const t = useT()
  const me = useMe()
  const members = useMembers(wsId)
  const lock = usePageLock(q.pageId)
  const [writing, setWriting] = useState(false)
  const canComment = !!lock.data?.canComment
  const from = q.ofOther
    ? t('questions.fromOther', { name: q.ofOther, client: q.client ?? 'AI' })
    : q.client
      ? t('questions.from', { client: q.client })
      : t('questions.fromUnnamed')
  const question: QuestionDTO = {
    options: q.options,
    client: q.client,
    mayAnswer: true,
    answer: answered ? { commentId: '', byName: null, option: answered.text === null ? null : q.options.indexOf(answered.text) } : null,
  }
  return (
    <li className="flex scroll-mt-4 flex-col gap-3 rounded-md px-2.5 py-3" tabIndex={-1} data-testid="open-question" data-question={q.threadId} data-stop={q.threadId}>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-sub">
          <AgentIcon size={14} className="shrink-0 text-accent" />
          <span className="min-w-0 truncate">{from}</span>
          <span className="shrink-0">· {relativeTime(q.createdAt)}</span>
        </p>
        <CommentBody body={q.text} className="text-[15px] leading-relaxed text-ink" />
        <Link
          to={`/w/${wsId}/p/${q.pageId}?thread=${q.threadId}`}
          title={t('threads.showInPage')}
          className="nd-tap w-fit max-w-full truncate text-xs text-sub underline decoration-line underline-offset-2 hover:text-ink"
        >
          {q.pageTitle || t('common.untitled')}
        </Link>
      </div>
      <QuestionAnswer pageId={q.pageId} threadId={q.threadId} blockId={q.blockId} question={question} canComment={canComment} onPicked={onAnswer} />
      {!answered &&
        canComment &&
        me.data &&
        (writing ? (
          <ReplyBox
            pageId={q.pageId}
            threadId={q.threadId}
            blockId={q.blockId}
            myId={me.data.id}
            members={members.data ?? []}
            autoFocus
            onSent={() => onAnswer(null)}
            onCancel={() => setWriting(false)}
            onEscape={() => setWriting(false)}
          />
        ) : (
          <button
            type="button"
            onClick={() => setWriting(true)}
            className="nd-tap -ml-1.5 w-fit rounded-md px-1.5 py-1 text-sm text-sub hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
          >
            {t('questions.write')}
          </button>
        ))}
    </li>
  )
}
