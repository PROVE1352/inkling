import { useState } from 'react'
import { Link } from 'react-router'
import { OLD_SUGGESTIONS_LISTED } from '@inkling/shared'
import type { OldSuggestionDTO } from '@inkling/shared'
import { ChevronDownIcon, ChevronRightIcon } from '../components/Icons'
import { Spinner } from '../components/Spinner'
import { MODE_LABEL } from '../components/SuggestionsPanel'
import { Button } from '../components/ui/Button'
import { RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { useT } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { useOldSuggestions, useRejectSuggestions } from '../teamAgentsApi'

// Suggestions nobody has decided on for two weeks (docs/adr/3140-*): one line on the board of team agents, and under it
// the list, to reject several at once. Nothing is rejected by itself, and accepting stays on the page, next to the text.

export function OldSuggestions({ wsId, count }: { wsId: string; count: number }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  if (!count) return null
  return (
    <section data-testid="old-suggestions" className="flex flex-col items-start">
      <Button variant="quiet" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)} icon={open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}>
        {t('oldSuggestions.title')} <span className="font-normal tabular-nums text-sub">{count}</span>
      </Button>
      {open && <OldList wsId={wsId} count={count} />}
    </section>
  )
}

function OldList({ wsId, count }: { wsId: string; count: number }) {
  const t = useT()
  const q = useOldSuggestions(wsId)
  const reject = useRejectSuggestions(wsId)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  if (q.isLoading) return <Spinner size={16} />
  if (!q.data) {
    return (
      <Notice tone="danger" action={<Button size="sm" onClick={() => void q.refetch()}>{t('common.retry')}</Button>}>
        {t('suggestions.loadError')}
      </Notice>
    )
  }
  const mine = q.data.filter((s) => s.canDecide)
  const picked = mine.filter((s) => chosen.has(s.id)) // one decided meanwhile is gone from the list
  const all = mine.length > 0 && picked.length === mine.length
  const pick = (id: string, on: boolean) =>
    setChosen((c) => {
      const next = new Set(c)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const run = async () => {
    const ids = picked.map((s) => s.id)
    if (!(await askConfirm(t('oldSuggestions.confirm', { count: ids.length }), t('suggestions.reject')))) return
    reject.mutate(ids, {
      onSuccess: (done) => {
        setChosen(new Set())
        toast({ message: done === ids.length ? t('oldSuggestions.done', { count: done }) : t('oldSuggestions.donePart', { count: done, left: ids.length - done }) })
      },
      onError: () => toast({ message: t('oldSuggestions.failed') }),
    })
  }
  return (
    <div className="nd-panel mt-1 w-full">
      {mine.length > 0 && (
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 px-2 py-1">
          <label className="flex min-w-0 flex-1 items-center gap-3 text-sm text-ink pointer-coarse:min-h-11">
            <input type="checkbox" checked={all} disabled={reject.isPending} onChange={(e) => setChosen(new Set(e.target.checked ? mine.map((s) => s.id) : []))} data-testid="old-suggestions-all" />
            {t('oldSuggestions.all')}
          </label>
          <Button size="sm" variant="danger" busy={reject.isPending} disabled={!picked.length} onClick={() => void run()} data-testid="old-suggestions-reject">
            {t('oldSuggestions.reject', { count: picked.length })}
          </Button>
        </div>
      )}
      <ul>
        {q.data.map((s) => (
          <OldRow key={s.id} wsId={wsId} s={s} checked={chosen.has(s.id)} busy={reject.isPending} onPick={(on) => pick(s.id, on)} />
        ))}
      </ul>
      {q.data.length >= OLD_SUGGESTIONS_LISTED && count > q.data.length && <p className="px-2 py-2 text-xs text-sub">{t('oldSuggestions.more', { count: count - q.data.length })}</p>}
    </div>
  )
}

function OldRow({ wsId, s, checked, busy, onPick }: { wsId: string; s: OldSuggestionDTO; checked: boolean; busy: boolean; onPick: (on: boolean) => void }) {
  const t = useT()
  const title = s.pageTitle || t('common.untitled')
  const state = s.text === 'gone' ? t('oldSuggestions.gone') : s.text === 'changed' ? t('oldSuggestions.changed') : null
  const about = [t(MODE_LABEL[s.mode]), s.via ? t('suggestions.by', { name: s.author, client: s.via }) : s.author, relativeTime(s.createdAt), !s.canDecide && t('oldSuggestions.notYours')].filter(Boolean)
  return (
    <li className="nd-row nd-row-press gap-3" data-testid="old-suggestion" data-text={s.text}>
      {/* the box is there for every row, so that the names stand under each other */}
      <label className="relative z-1 -m-2.5 flex shrink-0 p-2.5">
        <input type="checkbox" checked={s.canDecide && checked} disabled={!s.canDecide || busy} aria-label={t('oldSuggestions.pick', { title })} onChange={(e) => onPick(e.target.checked)} />
      </label>
      <Link to={`/w/${wsId}/p/${s.pageId}`} className="nd-row-main">
        <RowText
          title={
            <>
              {title}
              {s.anchor && <span className="ml-1.5 text-xs text-sub">§{s.anchor}</span>}
            </>
          }
          sub={
            <span className="line-clamp-2 whitespace-normal">
              {state && <span className="font-medium text-amber-700 dark:text-amber-400">{state} · </span>}
              {about.join(' · ')}
            </span>
          }
        />
      </Link>
    </li>
  )
}
