import { useEffect, useMemo, useRef, useState } from 'react'
import type { RevertChangeDTO, RevertResultDTO } from '@inkling/shared'
import { ApiError } from '../api'
import { tMaybe, useT } from '../i18n'
import { firstOf, revertParts, type TextPart } from '../lib/revertText'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { type RevertTarget, useCanRevertWorkspace, useRevertPreview, useRunRevert } from '../revertApi'
import { Modal } from './Modal'
import { Spinner } from './Spinner'
import { Button } from './ui/Button'
import { Notice } from './ui/Notice'

// Revert one logged change, or everything one agent changed on this page / in the workspace in a
// period (docs/adr/1620-* .. 1624-*). Always a preview first (the text that goes and comes back, what
// overlaps later edits and stays, what cannot be reverted here), then one click; the result replaces the
// preview. Of many changes, one that may hold someone else's text is left out until it is ticked (docs/adr/2936-*).

export interface RevertSource {
  seq: string
  pageId: string
  pageTitle?: string | null
  headingPath: string
  via: string | null
  actor: { id: string; name: string } | null
  changedAt: string
  /** The change is itself a revert: offered as "undo the revert". */
  isRevert?: boolean
}

type Scope = 'change' | 'page' | 'workspace'
type Period = 'today' | 'day' | 'week' | 'month'

function sinceOf(p: Period): string {
  const now = new Date()
  if (p === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
  const hours = p === 'day' ? 24 : p === 'week' ? 24 * 7 : 24 * 30
  return new Date(now.getTime() - hours * 3_600_000).toISOString()
}

const pick = 'flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-3 text-sm text-ink hover:bg-hover pointer-coarse:min-h-11'
const button = 'rounded-md px-3 py-1.5 text-sm pointer-coarse:min-h-11'
const NONE: string[] = []
const WHY_KEPT = {
  overlap: 'revert.conflictOverlap',
  no_source: 'revert.conflictNoSource',
  in_pieces: 'revert.conflictInPieces',
  other_half: 'revert.conflictOtherHalf',
} as const

export function RevertDialog({ wsId, source, onClose }: { wsId: string; source: RevertSource | null; onClose: () => void }) {
  const t = useT()
  const canWorkspace = useCanRevertWorkspace(wsId)
  const [scope, setScope] = useState<Scope>('change')
  const [period, setPeriod] = useState<Period>('today')
  const [result, setResult] = useState<RevertResultDTO | null>(null)
  // The changes ticked among those that were left out; asked for a moment after the last tick.
  const [ticked, setTicked] = useState<string[]>(NONE)
  const [asked, setAsked] = useState<string[]>(NONE)
  const later = useRef(0)
  const tick = (seqs: string[]) => {
    setTicked(seqs)
    window.clearTimeout(later.current)
    later.current = window.setTimeout(() => setAsked(seqs), 500)
  }
  // The period is fixed when chosen (not on every render), so the preview key is stable.
  const since = useMemo(() => sinceOf(period), [period])
  const target = useMemo<RevertTarget | null>(() => {
    if (!source || result) return null
    if (scope === 'change' || !source.via) return { kind: 'change', seq: source.seq }
    if (scope === 'page') return { kind: 'page', pageId: source.pageId, via: source.via, actorId: source.actor?.id, since, include: asked }
    return { kind: 'workspace', wsId, via: source.via, actorId: source.actor?.id, since, include: asked }
  }, [source, scope, since, wsId, result, asked])
  const preview = useRevertPreview(target)
  const run = useRunRevert()

  // the keyboard goes into the dialog and back to the button that opened it
  const body = useRef<HTMLDivElement>(null)
  const open = !!source
  useEffect(() => {
    if (!open) return
    const from = document.activeElement
    body.current?.focus()
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus()
    }
  }, [open])

  const choose = (what: { scope?: Scope; period?: Period }) => {
    window.clearTimeout(later.current)
    setTicked(NONE)
    setAsked(NONE)
    if (what.scope) setScope(what.scope)
    if (what.period) setPeriod(what.period)
  }
  const close = () => {
    setResult(null)
    choose({ scope: 'change' })
    onClose()
  }
  const shown = result ?? preview.data ?? null
  // Only what is on the screen is run: not while another preview is on its way.
  const settled = scope === 'change' || (ticked === asked && !preview.isFetching)
  const runnable = settled && !preview.isError && !!preview.data && preview.data.totals.applied + preview.data.totals.partial > 0
  const doRun = () => {
    if (!target) return
    run.mutate({ target, expect: preview.data?.plan }, {
      onSuccess: (r) => {
        if (r.changed) return
        setResult(r)
        toast({ message: t('revert.done', { applied: r.totals.applied + r.totals.partial }) })
      },
      onError: (err) => toast({ message: err instanceof ApiError ? err.message : t('revert.failed') }),
    })
  }

  return (
    <Modal open={open} onClose={close} title={source?.isRevert ? t('revert.titleUndo') : t('revert.title')} size="lg">
      {source && (
        <div ref={body} tabIndex={-1} className="flex flex-col gap-4 outline-none" data-testid="revert-dialog">
          <p className="text-xs text-sub">
            <span className="font-medium text-ink">{source.actor?.name ?? t('activity.someone')}</span>
            {source.via && <> · {t('activity.via', { client: source.via })}</>}
            {source.headingPath && <> · {source.headingPath}</>} · {relativeTime(source.changedAt)}
          </p>
          {source.via && !result && (
            <fieldset data-testid="revert-scope">
              <legend className="mb-1 px-1 text-xs text-sub">{t('revert.scope')}</legend>
              <div className="rounded-lg bg-hover p-1">
                <Scoped on={scope === 'change'} onPick={() => choose({ scope: 'change' })} label={t('revert.scopeChange')} />
                <Scoped on={scope === 'page'} onPick={() => choose({ scope: 'page' })} label={t('revert.scopePage', { client: source.via })} />
                {canWorkspace && <Scoped on={scope === 'workspace'} onPick={() => choose({ scope: 'workspace' })} label={t('revert.scopeWorkspace', { client: source.via })} />}
                {scope !== 'change' && (
                  <label className="flex min-h-9 items-center gap-2.5 px-3 text-sm pointer-coarse:min-h-11">
                    <span className="text-sub">{t('revert.period')}</span>
                    <select
                      value={period}
                      onChange={(e) => choose({ period: e.target.value as Period })}
                      className="rounded-md bg-app px-2 py-1 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-h-11"
                    >
                      <option value="today">{t('revert.periodToday')}</option>
                      <option value="day">{t('revert.periodDay')}</option>
                      <option value="week">{t('revert.periodWeek')}</option>
                      <option value="month">{t('revert.periodMonth')}</option>
                    </select>
                  </label>
                )}
              </div>
            </fieldset>
          )}

          {!result && preview.isError ? (
            <p role="alert" className="py-4 text-center text-sm text-red-600 dark:text-red-400">
              {preview.error instanceof ApiError ? preview.error.message : t('revert.previewFailed')}
            </p>
          ) : !shown ? (
            <div className="flex justify-center py-6">
              <Spinner size={18} />
            </div>
          ) : (
            <RevertSummary r={shown} ticked={ticked} onTick={result ? undefined : tick} />
          )}

          <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-col gap-3 bg-app px-5 py-3">
            {/* over the buttons, where the eye is after the press that did nothing yet */}
            {!result && preview.data?.changed && !run.isPending && (
              <div data-testid="revert-changed">
                <Notice tone="warn">{t('revert.changed')}</Notice>
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              {!!shown && !result && !settled && !run.isPending && <Spinner size={14} />}
              <Button variant="quiet" onClick={close}>
                {result ? t('common.close') : t('suggestions.cancel')}
              </Button>
              {!result && (
                <Button variant="primary" onClick={doRun} disabled={!runnable} busy={run.isPending} data-testid="revert-run">
                  {source.isRevert && scope === 'change' ? t('revert.runUndo') : t('revert.run')}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}

function Scoped({ on, onPick, label }: { on: boolean; onPick: () => void; label: string }) {
  return (
    <label className={`${pick} ${on ? 'bg-hover' : ''}`}>
      <input type="radio" name="revert-scope" checked={on} onChange={onPick} />
      <span className="min-w-0 break-words">{label}</span>
    </label>
  )
}

/** `onTick`: in the preview of many changes, those that were left out can be chosen. */
export function RevertSummary({ r, ticked = NONE, onTick }: { r: RevertResultDTO; ticked?: string[]; onTick?: (seqs: string[]) => void }) {
  const t = useT()
  const tt = r.totals
  const out = r.pages.flatMap((p) => p.changes).filter((c) => c.outcome === 'left_out')
  const counts = [
    [r.dryRun ? t('revert.will.applied') : t('revert.outcome.applied'), tt.applied],
    [r.dryRun ? t('revert.will.partial') : t('revert.outcome.partial'), tt.partial],
    [t('revert.outcome.left_out'), tt.leftOut],
    [t('revert.outcome.conflict'), tt.conflicts],
    [t('revert.outcome.unsupported'), tt.unsupported],
    [t('revert.outcome.noop'), tt.noop],
  ] as const
  return (
    <div className="flex flex-col gap-4" data-testid={r.dryRun ? 'revert-preview' : 'revert-result'}>
      <div className="flex flex-col gap-1 px-1">
        <p className="text-sm text-ink">{r.dryRun ? t('revert.previewHead') : t('revert.resultHead', { pages: r.pages.filter((p) => p.written).length })}</p>
        <p className="text-xs text-sub">
          {counts
            .filter(([, n]) => n > 0)
            .map(([label, n]) => `${label} ${n}`)
            .join(' · ')}
        </p>
        {r.truncated && <p className="text-xs text-amber-700 dark:text-amber-300">{t('revert.truncated')}</p>}
      </div>
      {onTick && out.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-ink" data-testid="revert-left-out">
          <p className="min-w-0 flex-1 basis-60">{t('revert.leftOut', { count: out.length })}</p>
          <button type="button" onClick={() => onTick([...new Set([...ticked, ...out.map((c) => c.seq)])])} className={`${button} -mx-3 shrink-0 text-ink hover:bg-hover sm:mx-0 sm:-mr-2`}>
            {t('revert.pickAll')}
          </button>
        </div>
      )}
      <ul className="flex flex-col gap-4">
        {r.pages.map((p) => (
          <li key={p.pageId} data-testid="revert-page">
            <div className="mb-1 flex items-baseline gap-2 px-1 text-xs">
              <span className="min-w-0 truncate text-sub">{p.title || t('common.untitled')}</span>
              {!r.dryRun && p.written && <span className="shrink-0 text-emerald-700 dark:text-emerald-300">{t('revert.written')}</span>}
              {p.error && <span className="min-w-0 text-red-600 dark:text-red-400">{p.error.message}</span>}
            </div>
            <ul className="flex flex-col gap-1.5">
              {p.changes.map((c) => (
                <ChangeLine
                  key={c.seq}
                  c={c}
                  dryRun={r.dryRun}
                  ticked={ticked.includes(c.seq)}
                  onTick={onTick && (c.outcome === 'left_out' || ticked.includes(c.seq)) ? (on) => onTick(on ? [...ticked, c.seq] : ticked.filter((s) => s !== c.seq)) : undefined}
                />
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ChangeLine({ c, dryRun, ticked, onTick }: { c: RevertChangeDTO; dryRun: boolean; ticked: boolean; onTick?: (on: boolean) => void }) {
  const t = useT()
  const done = c.outcome === 'applied' || c.outcome === 'partial'
  const outcome = dryRun && done ? t(`revert.will.${c.outcome}` as 'revert.will.applied') : t(`revert.outcome.${c.outcome}` as 'revert.outcome.applied')
  const quiet = !done && c.outcome !== 'left_out'
  return (
    <li className="flex flex-col gap-2 rounded-lg bg-hover px-3 py-2.5 text-sm" data-testid="revert-change" data-outcome={c.outcome} data-caution={c.caution}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className={`min-w-0 break-words ${quiet ? 'text-sub' : 'font-medium text-ink'}`}>{c.headingPath || c.anchor || t('suggestions.intro')}</span>
        <span className="text-xs text-sub">
          {outcome} · {tMaybe(`activity.kind.${c.kind}`) ?? c.kind}
          {c.via && <> · {t('activity.via', { client: c.via })}</>}
        </span>
        <span className="ml-auto shrink-0 text-xs text-sub">{relativeTime(c.changedAt)}</span>
      </div>
      {c.caution && (done || c.outcome === 'left_out') && (
        <p className="text-sm text-amber-700 dark:text-amber-300" data-testid="revert-caution">
          {t(`revert.caution.${c.caution}` as 'revert.caution.authors')}
        </p>
      )}
      {c.reason && <p className="text-xs text-sub">{tMaybe(`revert.reason.${c.reason}`) ?? c.reason}</p>}
      {c.texts.map((x, i) => (
        <Texts key={i} now={x.now} then={x.then} past={!dryRun} />
      ))}
      {c.textsOmitted && <p className="text-xs text-amber-700 dark:text-amber-300">{t('revert.textsOmitted')}</p>}
      {c.plainText > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{t('revert.plainText', { count: c.plainText })}</p>}
      {c.conflicts.map((k, i) => (
        <div key={i} className="flex flex-col gap-1">
          <p className="text-xs text-amber-700 dark:text-amber-300">{t(WHY_KEPT[k.reason])}</p>
          {k.now && <Folded label={t('revert.now')} list={[{ s: k.now, marked: false }]} />}
          {k.wanted && <Folded label={t('revert.wanted')} list={[{ s: k.wanted, marked: false }]} />}
        </div>
      ))}
      {onTick && (
        <label className="-mx-1 flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-1 text-ink hover:bg-hover pointer-coarse:min-h-11">
          <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} />
          {t('revert.pick')}
        </label>
      )}
    </li>
  )
}

function Texts({ now, then, past }: { now: string; then: string; past: boolean }) {
  const t = useT()
  const { goes, returns } = useMemo(() => revertParts(now, then), [now, then])
  return (
    <div className="flex flex-col gap-1.5">
      {goes && <Folded label={past ? t('revert.gone') : t('revert.goes')} list={goes} mark={`bg-red-500/10 text-red-700 dark:text-red-300 ${goes.some((p) => !p.marked) ? 'line-through' : ''}`} />}
      {returns && <Folded label={past ? t('revert.returned') : t('revert.returns')} list={returns} mark="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" />}
    </div>
  )
}

const FOLD_AT = 600

function Folded({ label, list, mark = '' }: { label: string; list: TextPart[]; mark?: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { list: shown, rest } = open ? { list, rest: 0 } : firstOf(list, FOLD_AT)
  return (
    <div className="flex flex-col gap-x-3 sm:flex-row">
      <span className="shrink-0 pt-0.5 text-xs text-sub sm:w-20">{label}</span>
      <div className="min-w-0 flex-1">
        <p className="whitespace-pre-wrap break-words text-ink">
          {shown.map((p, i) => (p.marked ? <span key={i} className={mark}>{p.s}</span> : p.s))}
          {rest > 0 && '…'}
        </p>
        {(rest > 0 || open) && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="mt-0.5 rounded-md py-1 text-xs text-sub hover:text-ink pointer-coarse:min-h-11">
            {open ? t('revert.fold') : t('revert.unfold', { count: rest })}
          </button>
        )}
      </div>
    </div>
  )
}
