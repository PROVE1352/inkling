import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { SuggestionDTO, SuggestionHunkDTO, SuggestionMergeDTO } from '@inkling/shared'
import { ApiError } from '../api'
import { useT } from '../i18n'
import type { TKey } from '../i18n'
import { plainLine } from '../lib/diff'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { DECIDE_BAR } from './ui/decide'
import { useDecideSuggestion, usePageSuggestionHistory, usePageSuggestions } from '../suggestionsApi'
import { ChangeView, DiffView, MarkdownText } from './DiffView'
import { Modal } from './Modal'
import { Spinner } from './Spinner'
import { EditIcon } from './Icons'

// Suggested edits from agents (docs/adr/1530-*, 1533-*): one quiet line above the document
// ("N suggested edits from agents · Review") and a dialog with each suggestion's diff against the
// section as it is now. People who can edit accept or reject; accepting a suggestion whose section
// changed after the agent read it asks once more ("Accept anyway"). Section markers next to the
// headings (SectionMarkers) open the same dialog through OPEN_SUGGESTIONS_EVENT.

export const OPEN_SUGGESTIONS_EVENT = 'inkling:open-suggestions'

export const MODE_LABEL: Record<SuggestionDTO['mode'], TKey> = {
  replace: 'suggestions.mode.replace',
  append: 'suggestions.mode.append',
  prepend: 'suggestions.mode.prepend',
  insert_after: 'suggestions.mode.insert_after',
  delete: 'suggestions.mode.delete',
  page_replace: 'suggestions.mode.page_replace',
  page_append: 'suggestions.mode.page_append',
}

export function SuggestionsNotice({ pageId }: { pageId: string }) {
  const t = useT()
  const q = usePageSuggestions(pageId)
  const [open, setOpen] = useState(false)
  const [focus, setFocus] = useState<string | null>(null)

  useEffect(() => {
    const onOpen = (e: Event) => {
      setFocus((e as CustomEvent<{ blockId?: string }>).detail?.blockId ?? null)
      setOpen(true)
    }
    window.addEventListener(OPEN_SUGGESTIONS_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_SUGGESTIONS_EVENT, onOpen)
  }, [])

  // `?suggestions=1` (the workspace home): the box opens by itself, once, when there is something to decide on
  const [params, setParams] = useSearchParams()
  const asked = params.get('suggestions') === '1'
  const loaded = q.data
  useEffect(() => {
    if (!asked || !loaded) return
    if (loaded.suggestions.length) setOpen(true)
    setParams(
      (now) => {
        const next = new URLSearchParams(now)
        next.delete('suggestions')
        return next
      },
      { replace: true },
    )
  }, [asked, loaded, setParams])

  const list = q.data?.suggestions ?? []
  if (!list.length && !open) return null
  return (
    <>
      {list.length > 0 && (
        <div
          role="note"
          data-testid="suggestions-notice"
          className="mb-2 flex items-center gap-2 rounded-md border border-transparent bg-hover px-2.5 py-1 text-xs text-ink"
        >
          <EditIcon size={14} className="shrink-0 text-sub" />
          <span className="min-w-0 flex-1">
            {list.length === 1 ? t('suggestions.noticeOne') : t('suggestions.notice', { count: list.length })}
          </span>
          <button
            type="button"
            onClick={() => {
              setFocus(null)
              setOpen(true)
            }}
            className="nd-tap shrink-0 rounded px-1.5 py-0.5 font-medium text-accent transition-colors duration-150 hover:bg-hover"
          >
            {t('suggestions.review')}
          </button>
        </div>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title={t('suggestions.title')} size="lg">
        <SuggestionTabs pageId={pageId} focus={focus} onEmpty={() => setOpen(false)} />
      </Modal>
    </>
  )
}

function SuggestionTabs({ pageId, focus, onEmpty }: { pageId: string; focus: string | null; onEmpty: () => void }) {
  const t = useT()
  const [tab, setTab] = useState<'open' | 'history'>('open')
  const tabClass = (on: boolean) =>
    `nd-tap rounded-md px-2.5 py-1 text-[0.8125rem] transition-colors duration-150 ${on ? 'bg-hover font-medium text-ink' : 'text-sub hover:text-ink'}`
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" className="flex gap-1">
        <button type="button" role="tab" aria-selected={tab === 'open'} className={tabClass(tab === 'open')} onClick={() => setTab('open')}>
          {t('suggestions.open')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          data-testid="suggestions-history-tab"
          className={tabClass(tab === 'history')}
          onClick={() => setTab('history')}
        >
          {t('suggestions.history')}
        </button>
      </div>
      {tab === 'open' ? <SuggestionList pageId={pageId} focus={focus} onEmpty={onEmpty} /> : <SuggestionHistory pageId={pageId} />}
    </div>
  )
}

/** Decided suggestions, newest last, with who or which rule decided (docs/adr/1545-*). */
function SuggestionHistory({ pageId }: { pageId: string }) {
  const t = useT()
  const q = usePageSuggestionHistory(pageId, true)
  if (q.isLoading) return <Spinner size={16} />
  const done = (q.data?.suggestions ?? []).filter((s) => s.status !== 'open')
  if (!done.length) return <p className="text-xs text-sub">{t('suggestions.historyEmpty')}</p>
  return (
    <ul className="nd-scroll -mx-2 flex max-h-[60vh] flex-col" data-testid="suggestions-history">
      {done.map((s) => (
        <li key={s.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-2 py-2 text-xs">
          <span className="font-medium text-ink">{s.anchor === '' ? t('suggestions.wholePage') : s.headingPath || t('suggestions.intro')}</span>
          <span className="text-sub">· {t(MODE_LABEL[s.mode])}</span>
          <span className="text-sub">· {s.via ? t('suggestions.by', { name: s.author.name, client: s.via }) : s.author.name}</span>
          <span
            className={`ml-auto rounded px-1.5 py-0.5 ${s.status === 'accepted' || s.status === 'accepted_partial' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-hover text-sub'}`}
          >
            {statusText(t, s)}
          </span>
          {s.decidedAt && <span className="w-full text-xs text-sub">{new Date(s.decidedAt).toLocaleString()}</span>}
        </li>
      ))}
    </ul>
  )
}

function statusText(t: ReturnType<typeof useT>, s: SuggestionDTO): string {
  if (s.status === 'accepted' && s.rule) {
    return t('suggestions.status.acceptedRule', { rule: s.rule === 'workspace' ? t('suggestions.rule.workspace') : t('suggestions.rule.page') })
  }
  if (s.status === 'accepted') return t('suggestions.status.accepted', { name: s.decidedBy?.name ?? '' })
  if (s.status === 'accepted_partial') {
    return t('suggestions.status.acceptedPartial', {
      name: s.decidedBy?.name ?? '',
      applied: s.partial?.applied ?? 0,
      total: s.partial?.total ?? 0,
    })
  }
  if (s.status === 'rejected') return t('suggestions.status.rejected', { name: s.decidedBy?.name ?? '' })
  return t('suggestions.status.withdrawn')
}

function SuggestionList({ pageId, focus, onEmpty }: { pageId: string; focus: string | null; onEmpty: () => void }) {
  const t = useT()
  const q = usePageSuggestions(pageId)
  if (q.isLoading) return <Spinner size={16} />
  if (q.isError) return <p className="text-xs text-sub">{t('suggestions.loadError')}</p>
  const list = q.data?.suggestions ?? []
  if (!list.length) return <p className="text-sm text-sub">{t('suggestions.empty')}</p>
  // the section that was clicked first, the rest in the server's order
  const sorted = focus ? [...list.filter((s) => s.blockId === focus), ...list.filter((s) => s.blockId !== focus)] : list
  return (
    <div className="-mx-2 flex max-h-[70dvh] flex-col gap-3 overflow-y-auto max-sm:max-h-[calc(100dvh-11rem)]" data-testid="suggestions-list">
      {!q.data?.canDecide && <p className="text-xs text-sub">{t('suggestions.cannotDecide')}</p>}
      {sorted.map((s) => (
        <SuggestionItem key={s.id} s={s} pageId={pageId} canDecide={!!q.data?.canDecide} onDone={list.length === 1 ? onEmpty : undefined} />
      ))}
    </div>
  )
}

function SuggestionItem({ s, pageId, canDecide, onDone }: { s: SuggestionDTO; pageId: string; canDecide: boolean; onDone?: () => void }) {
  const t = useT()
  const decide = useDecideSuggestion(pageId)
  const [confirming, setConfirming] = useState(false)
  const p = s.preview
  const merge = p?.merge && p.merge.hunks.length > 0 ? p.merge : null
  const [chosen, setChosen] = useState<Set<number>>(() => defaultChosen(merge))
  const [showDiff, setShowDiff] = useState(false)
  // A new merge (the section or the base moved): start from the defaults again.
  const mergeKey = merge?.key ?? ''
  useEffect(() => setChosen(defaultChosen(merge)), [mergeKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const effective = useMemo(() => (merge ? merge.hunks.filter((h) => !h.same) : []), [merge])
  const picked = effective.filter((h) => chosen.has(h.id)).length
  const applyHunks = () =>
    decide.mutate(
      { id: s.id, decision: 'accept', hunks: [...chosen], mergeKey: merge!.key },
      {
        onSuccess: (r) => {
          toast({
            message:
              r.suggestion.status === 'accepted_partial'
                ? t('suggestions.acceptedPartial', { applied: r.suggestion.partial?.applied ?? picked, total: r.suggestion.partial?.total ?? effective.length })
                : t('suggestions.accepted'),
          })
          onDone?.()
        },
        onError: (err) =>
          toast({
            message:
              err instanceof ApiError && err.code === 'SUGGESTION_CHANGED' ? t('suggestions.hunksChanged') : err instanceof ApiError ? err.message : t('suggestions.failed'),
          }),
      },
    )
  const where = s.anchor === '' ? t('suggestions.wholePage') : s.headingPath || t('suggestions.intro')
  const run = (decision: 'accept' | 'reject', confirmChanged = false) =>
    decide.mutate(
      { id: s.id, decision, confirmChanged },
      {
        onSuccess: () => {
          toast({ message: t(decision === 'accept' ? 'suggestions.accepted' : 'suggestions.rejected') })
          onDone?.()
        },
        onError: (err) => {
          // The section changed between loading and clicking: show the warning and ask again.
          if (err instanceof ApiError && err.code === 'SUGGESTION_CHANGED') setConfirming(true)
          else toast({ message: err instanceof ApiError ? err.message : t('suggestions.failed') })
        },
      },
    )
  const accept = () => {
    if (p?.changed && !confirming) setConfirming(true)
    else run('accept', !!p?.changed || confirming)
  }
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-hover p-3.5" data-testid="suggestion-item" data-suggestion-id={s.id}>
      {/* where and what first; who and when is a line under it */}
      <header className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium text-ink">
          {where} <span className="font-normal text-sub">· {t(MODE_LABEL[s.mode])}</span>
        </h3>
        <p className="text-xs text-sub" title={new Date(s.createdAt).toLocaleString()}>
          {s.via ? t('suggestions.by', { name: s.author.name, client: s.via }) : s.author.name} · {relativeTime(s.createdAt)}
        </p>
      </header>
      {s.origin === 'lock' && !s.reviewReason && !s.autoAt && <p className="text-xs text-sub">{t('suggestions.origin.lock')}</p>}
      {s.origin === 'taint' && (
        <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="suggestion-origin-taint">
          {t('suggestions.origin.taint')}
        </p>
      )}
      {s.autoAt && (
        <p className="rounded-md bg-hover px-2.5 py-1.5 text-xs text-ink" data-testid="suggestion-auto-at">
          {t('suggestions.autoAt', { time: new Date(s.autoAt).toLocaleString() })}
        </p>
      )}
      {s.reviewReason && <p className="text-xs text-sub">{t('suggestions.needsReview', { reason: s.reviewReason })}</p>}
      {p && !p.found && <p className="rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">{t('suggestions.gone')}</p>}
      {p?.found && p.changed && (
        <p role="alert" data-testid="suggestion-changed" className="rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
          {merge ? (merge.baseKnown ? t('suggestions.changedMerge') : t('suggestions.changedNoBase')) : t('suggestions.changed')}
        </p>
      )}
      {merge ? (
        <>
          <HunkList merge={merge} chosen={chosen} canDecide={canDecide} onToggle={(id, on) => setChosen((c) => toggled(c, id, on))} />
          <button type="button" onClick={() => setShowDiff((v) => !v)} className="nd-btn nd-btn-sm nd-tap nd-btn-quiet -ml-2.5 self-start">
            {showDiff ? t('suggestions.hideFullDiff') : t('suggestions.showFullDiff')}
          </button>
          {showDiff && p && <DiffView ops={p.ops} large={p.large} before={p.before} after={p.after} />}
        </>
      ) : (
        p && <DiffView ops={p.ops} large={p.large} before={p.before} after={p.after} />
      )}
      {canDecide && merge && (
        <div className={DECIDE_BAR}>
          <span className="mr-auto text-xs text-sub max-sm:w-full" data-testid="hunks-picked">
            {t('suggestions.hunksPicked', { picked, total: effective.length })}
          </span>
          <button
            type="button"
            onClick={() => run('reject')}
            disabled={decide.isPending}
            className="nd-btn max-sm:flex-1"
          >
            {t('suggestions.reject')}
          </button>
          <button
            type="button"
            onClick={applyHunks}
            disabled={decide.isPending || picked === 0}
            data-testid="apply-hunks"
            className="nd-btn max-sm:flex-1 nd-btn-primary"
          >
            {picked === effective.length && !p?.changed ? t('suggestions.accept') : t('suggestions.applySelected', { count: picked })}
          </button>
        </div>
      )}
      {canDecide && !merge && (
        <div className={DECIDE_BAR}>
          {confirming ? (
            <>
              {/* not under the finger that has just pressed "accept" */}
              <button
                type="button"
                onClick={() => run('accept', true)}
                disabled={decide.isPending}
                className="nd-btn max-sm:flex-1 nd-btn-danger"
              >
                {t('suggestions.acceptAnyway')}
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="nd-btn max-sm:flex-1">
                {t('suggestions.cancel')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => run('reject')}
                disabled={decide.isPending}
                className="nd-btn max-sm:flex-1"
              >
                {t('suggestions.reject')}
              </button>
              <button
                type="button"
                onClick={accept}
                disabled={decide.isPending || (p ? !p.found && s.anchor !== '' : false)}
                className="nd-btn max-sm:flex-1 nd-btn-primary"
              >
                {t('suggestions.accept')}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}

function defaultChosen(merge: SuggestionMergeDTO | null): Set<number> {
  return new Set((merge?.hunks ?? []).filter((h) => !h.conflict && !h.same).map((h) => h.id))
}

function toggled(c: Set<number>, id: number, on: boolean): Set<number> {
  const next = new Set(c)
  if (on) next.add(id)
  else next.delete(id)
  return next
}

/**
 * The suggestion in hunks (top-level blocks), each with a checkbox (docs/adr/1621-*). A hunk that
 * overlaps what people changed since the agent read the section is marked and starts unchecked,
 * with the text there now; checking it puts the agent's version in its place.
 */
function HunkList({
  merge,
  chosen,
  canDecide,
  onToggle,
}: {
  merge: SuggestionMergeDTO
  chosen: Set<number>
  canDecide: boolean
  onToggle: (id: number, on: boolean) => void
}) {
  const t = useT()
  return (
    <ol className="flex flex-col gap-2" data-testid="suggestion-hunks">
      {merge.hunks.map((h, i) => (
        <HunkItem key={h.id} h={h} n={i + 1} checked={chosen.has(h.id)} canDecide={canDecide} onToggle={onToggle} t={t} />
      ))}
    </ol>
  )
}

function HunkItem({
  h,
  n,
  checked,
  canDecide,
  onToggle,
  t,
}: {
  h: SuggestionHunkDTO
  n: number
  checked: boolean
  canDecide: boolean
  onToggle: (id: number, on: boolean) => void
  t: ReturnType<typeof useT>
}) {
  const context = h.context ? plainLine(h.context) : ''
  return (
    <li
      data-testid="suggestion-hunk"
      data-conflict={h.conflict ? '1' : '0'}
      className="overflow-hidden rounded-md bg-app text-[0.8125rem]"
    >
      <label className={`flex items-center gap-2 px-2.5 py-1.5 text-xs pointer-coarse:min-h-11 ${h.conflict ? 'bg-amber-500/10' : ''}`}>
        <input
          type="checkbox"
          checked={h.same || checked}
          disabled={!canDecide || h.same}
          onChange={(e) => onToggle(h.id, e.target.checked)}
          aria-label={t('suggestions.hunkLabel', { n })}
        />
        <span className="font-medium text-ink">{t('suggestions.hunkLabel', { n })}</span>
        {context && <span className="min-w-0 flex-1 truncate text-sub">· {context}</span>}
        {h.same ? (
          <span className="ml-auto shrink-0 text-sub">{t('suggestions.hunkSame')}</span>
        ) : h.conflict ? (
          <span className="ml-auto shrink-0 rounded bg-amber-500/15 px-1.5 text-amber-700 dark:text-amber-300">{t('suggestions.hunkConflict')}</span>
        ) : null}
      </label>
      <div className="px-1 pb-1.5">
        <ChangeView before={h.before} after={h.after} />
      </div>
      {h.conflict && h.ours !== null && (
        <div className="bg-amber-500/10 px-1 pb-1.5">
          <div className="px-2 py-1 text-xs text-amber-700 dark:text-amber-300">{t('suggestions.hunkNow')}</div>
          {h.ours ? <MarkdownText text={h.ours} /> : <p className="px-2 text-xs text-sub">{t('diff.empty')}</p>}
        </div>
      )}
    </li>
  )
}
