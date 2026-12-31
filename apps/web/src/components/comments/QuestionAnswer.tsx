import type { QuestionDTO } from '@inkling/shared'
import { ApiError } from '../../api'
import { useT } from '../../i18n'
import { toast } from '../../lib/toast'
import { usePickAnswer } from '../../questionsApi'
import { CheckIcon } from '../Icons'

/**
 * Under the first comment of a question (docs/adr/3072-*): the answers to pick from as large buttons while it waits
 * for this reader, the options as text for everybody else, and what was picked afterwards. All buttons look alike:
 * the app has no opinion about the answer.
 */
export function QuestionAnswer({
  pageId,
  threadId,
  blockId,
  question: q,
  canComment,
  resolved = false,
  onPicked,
}: {
  pageId: string
  threadId: string
  blockId: string
  question: QuestionDTO
  canComment: boolean
  resolved?: boolean
  onPicked?: (text: string) => void
}) {
  const t = useT()
  const pick = usePickAnswer(pageId)
  // from the press until the thread is read again: no second press, and the chosen one stays marked
  const chosen = pick.isPending || pick.isSuccess ? pick.variables.option : null

  if (q.answer) {
    return (
      <p className="flex items-start gap-1.5 text-sm text-ink" data-testid="question-answered">
        <CheckIcon size={15} className="mt-0.5 shrink-0 text-green-700 dark:text-green-400" />
        <span className="min-w-0 break-words">
          {q.answer.option === null ? t('questions.answered') : t('questions.answeredWith', { answer: q.options[q.answer.option] ?? '' })}
        </span>
      </p>
    )
  }
  if (resolved) return null
  if (!q.mayAnswer || !canComment) {
    return (
      <p className="text-xs text-sub" data-testid="question-waiting">
        {t('questions.waiting')}
        {q.options.length > 0 && ` · ${t('questions.optionsText', { options: q.options.join(' / ') })}`}
      </p>
    )
  }
  if (!q.options.length) return null
  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label={t('questions.group')} className="flex flex-col gap-1.5" data-testid="question-options">
        {q.options.map((o, i) => (
          <button
            key={i}
            type="button"
            disabled={chosen !== null}
            onClick={() =>
              pick.mutate(
                { threadId, blockId, option: i, text: o },
                { onSuccess: () => onPicked?.(o), onError: (e) => toast({ message: e instanceof ApiError ? e.message : String(e) }) },
              )
            }
            className="flex min-h-11 w-full items-center gap-2 rounded-lg bg-hover px-3.5 py-2 text-left text-[15px] font-medium leading-snug text-ink transition-colors enabled:hover:bg-active disabled:opacity-60 pointer-coarse:min-h-12"
          >
            <span className="min-w-0 flex-1 break-words">{o}</span>
            {chosen === i && <CheckIcon size={16} className="shrink-0" />}
          </button>
        ))}
      </div>
      <p className="text-xs text-sub">{t('questions.hint')}</p>
    </div>
  )
}
