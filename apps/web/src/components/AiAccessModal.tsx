import { useEffect, useMemo, useRef, useState } from 'react'
import './aiRequests.css'
import { AI_FORMATS, AI_LEVELS, AI_RULE_DEFAULT, aiRuleWidens, type AiAccessRequestDTO, type AiFormat, type AiLevel, type AiSetPreviewDTO, type PageMetaDTO } from '@inkling/shared'
import { useAiAccess, useAiPreview, useAiRequests, useDecideAiRequest, useSetAiAccess, type AiChoice } from '../aiAccessApi'
import { ApiError, usePages, useTemplates } from '../api'
import { useT, type TKey } from '../i18n'
import { titleLines } from '../lib/aiAsk'
import { toAnswer } from '../lib/aiRequests'
import { effectiveAi } from '../lib/aiLevel'
import { relativeTime } from '../lib/time'
import { toast } from '../lib/toast'
import { AgentIcon } from './Icons'
import { Modal } from './Modal'
import { Spinner } from './Spinner'
import { DECIDE_BAR, DECIDE_BTN } from './ui/decide'
import { Choice } from './ui/Field'

// What AI connections may do on a page, or on the pages under a sidebar divider (docs/adr/2767-*). Choosing changes
// nothing: a level passed on the way with the arrow keys must not open a page for a moment, since what was read cannot be
// taken back. "Apply" does it, and what would open to AI is said before. The server says who may allow more.

export const AI_LEVEL_LABEL: Record<AiLevel, TKey> = {
  none: 'aiAccess.none',
  read: 'aiAccess.read',
  append: 'aiAccess.append',
  suggest: 'aiAccess.suggest',
  edit: 'aiAccess.edit',
}
const DESC: Record<AiLevel, TKey> = {
  none: 'aiAccess.noneDesc',
  read: 'aiAccess.readDesc',
  append: 'aiAccess.appendDesc',
  suggest: 'aiAccess.suggestDesc',
  edit: 'aiAccess.editDesc',
}
const FORM: Record<AiFormat, TKey> = {
  free: 'aiAccess.formFree',
  dated: 'aiAccess.formDated',
  list: 'aiAccess.formList',
  template: 'aiAccess.formTemplate',
}
const selectClass =
  'nd-field w-full min-w-0'

export function AiAccessModal({
  open,
  onClose,
  wsId,
  page,
  target = 'page',
}: {
  open: boolean
  onClose: () => void
  wsId: string
  page: PageMetaDTO
  target?: 'page' | 'section'
}) {
  const t = useT()
  const title =
    target === 'page'
      ? t('aiAccess.titlePage', { title: page.title || t('common.untitled') })
      : page.dividerLabel
        ? t('aiAccess.titleSection', { title: page.dividerLabel })
        : t('aiAccess.titleLine')
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <Levels wsId={wsId} page={page} target={target} onClose={onClose} />
    </Modal>
  )
}

function Levels({ wsId, page, target, onClose }: { wsId: string; page: PageMetaDTO; target: 'page' | 'section'; onClose: () => void }) {
  const t = useT()
  const access = useAiAccess(page.id)
  const pages = usePages(wsId).data
  const templates = useTemplates(wsId)
  const set = useSetAiAccess(wsId, page.id)
  const [error, setError] = useState<string | null>(null)
  // what is chosen and not applied yet; format 'template' without a template = not picked yet
  const [draft, setDraft] = useState<AiChoice | null>(null)
  const above = useMemo(() => {
    const byId = new Map((pages ?? []).map((p) => [p.id, p]))
    return effectiveAi(byId, page.parentId).level === 'none'
  }, [pages, page.parentId])

  // the level in force, once it is known (lib/dialogFocus.ts does the rest)
  const root = useRef<HTMLFormElement>(null)
  const loaded = !!access.data
  useEffect(() => {
    if (loaded) root.current?.querySelector<HTMLElement>('input:checked')?.focus({ preventScroll: true })
  }, [loaded])

  const a = access.data
  const stored = target === 'page' ? a?.own : a?.section
  const saved = (target === 'page' ? a?.effective : a?.sectionEffective) ?? AI_RULE_DEFAULT
  const now: AiChoice = draft ?? { level: saved.level, format: saved.format }
  const can = target === 'page' ? a?.can.page : a?.can.section
  // an admin may set the level that is there: somebody else set it, and could lift it alone
  const take = !!can?.take && (draft?.level ?? saved.level) === saved.level && (draft?.format ?? saved.format) === saved.format && stored?.level === saved.level && saved.format !== 'template'
  const dirty = take || (!!draft && (draft.level !== saved.level || draft.format !== saved.format || !!draft.templateId))
  const missing = dirty && now.format === 'template' && !now.templateId
  const preview = useAiPreview(page.id, target, dirty && !missing ? now : null)
  const p = dirty && !missing ? preview.data : undefined

  if (access.isLoading) {
    return (
      <div className="flex justify-center py-6">
        <Spinner size={20} />
      </div>
    )
  }
  if (!a) return <p className="text-sm text-red-600">{access.error instanceof ApiError ? access.error.message : t('common.unknownError')}</p>

  const inherited = target === 'page' && a.from && a.from.id !== page.id ? a.from : null
  const busy = set.isPending
  const choose = (next: AiChoice) => {
    setError(null)
    setDraft(next)
  }
  const locked = !a.can.narrow || (target === 'page' && above)
  const own = (templates.data ?? []).filter((x) => !x.builtin)
  const max = can?.max ?? AI_RULE_DEFAULT
  // a form that somebody set stays on: "add at the end" is offered with it
  const formOf = (level: AiLevel | null): AiFormat => (level === saved.level ? saved.format : level === 'append' && max.level === 'append' ? max.format : 'free')
  const beyond = (level: AiLevel, format: AiFormat) => aiRuleWidens(max, { level, format, headings: format === max.format ? max.headings : null })
  const levels: { level: AiLevel | null; label: TKey; desc: TKey; off: boolean }[] = AI_LEVELS.map((level) => ({
    level, label: AI_LEVEL_LABEL[level], desc: DESC[level], off: locked || (level !== saved.level && beyond(level, formOf(level))),
  }))
  // under a hidden page only a "hidden" of its own can go
  if (stored) levels.push({ level: null, label: 'aiAccess.requestInherit', desc: 'aiAccess.inheritDesc', off: !can?.lift || (target === 'page' && above && stored.level !== 'none') })
  // Taking away applies at once, also when the preview does not answer; anything else waits for what it would open.
  const narrows = now.level !== null && !aiRuleWidens(saved, { level: now.level, format: now.format, headings: null })
  const ready = dirty && !missing && !busy && (p ? p.allowed : narrows)
  const apply = () => {
    if (!ready) return
    setError(null)
    set.mutate(
      { target, ...now, ...(p?.widens ? { seen: p.stamp } : { narrowOnly: true }) },
      {
        onSuccess: () => {
          toast({ message: t('aiAccess.saved') })
          onClose()
        },
        onError: (e) => {
          setError(e instanceof ApiError ? e.message : t('aiAccess.saveFailed'))
          void preview.refetch()
        },
      },
    )
  }
  const opens = p ? opensLine(t, p) : null

  return (
    <form
      ref={root}
      className="flex flex-col gap-3 text-sm"
      data-testid="ai-access"
      onSubmit={(e) => {
        e.preventDefault()
        apply()
      }}
    >
      <p className="text-xs leading-relaxed text-sub">{t(target === 'page' ? 'aiAccess.forPage' : 'aiAccess.forSection')}</p>
      {inherited && (
        <p className="rounded-md bg-hover px-3 py-2 text-xs text-sub">
          {above
            ? t('aiAccess.above', { title: inherited.title || t('common.untitled') })
            : inherited.section
              ? inherited.title
                ? t('aiAccess.fromSection', { title: inherited.title })
                : t('aiAccess.fromLine')
              : inherited.title
                ? t('aiAccess.from', { title: inherited.title })
                : t('aiAccess.fromAbove')}
        </p>
      )}
      {stored?.opens && <p className="rounded-md bg-hover px-3 py-2 text-xs text-sub">{t('aiAccess.exceptionNow')}</p>}
      <div role="radiogroup" aria-label={t('aiAccess.menu')} className="flex flex-col gap-0.5">
        {levels.map(({ level: lv, label, desc, off }) => (
          <Choice
            key={lv ?? 'inherit'}
            name={`ai-access-${page.id}-${target}`}
            value={lv ?? 'inherit'}
            checked={now.level === lv}
            disabled={off}
            onChange={() => choose({ level: lv, format: formOf(lv) })}
            title={t(label)}
            hint={t(desc)}
          />
        ))}
      </div>

      {now.level === 'append' && (
        <div className="flex flex-col gap-1.5 px-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-sub">{t('aiAccess.form')}</span>
            <select
              value={now.format}
              disabled={locked}
              onChange={(e) => choose({ level: 'append', format: e.target.value as AiFormat })}
              className={selectClass}
            >
              {AI_FORMATS.map((f) => (
                <option key={f} value={f} disabled={f !== saved.format && beyond('append', f)}>
                  {t(FORM[f])}
                </option>
              ))}
            </select>
          </label>
          {now.format === 'template' &&
            (own.length ? (
              <select
                value={now.templateId ?? ''}
                disabled={locked}
                aria-label={t('aiAccess.pickTemplate')}
                onChange={(e) => choose({ level: 'append', format: 'template', ...(e.target.value ? { templateId: e.target.value } : {}) })}
                className={selectClass}
              >
                <option value="">{t('aiAccess.pickTemplate')}</option>
                {own.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-xs text-sub">{t('aiAccess.noTemplates')}</p>
            ))}
          {!dirty && now.format === 'template' && saved.headings && (
            <p className="truncate text-xs text-sub">{saved.headings.map((h) => h.text).join(' / ')}</p>
          )}
        </div>
      )}

      {!a.can.narrow ? (
        <p className="text-xs text-sub">{t('aiAccess.cannotEdit')}</p>
      ) : max.level !== 'edit' && !above ? (
        <p className="text-xs leading-relaxed text-sub" data-testid="ai-access-max">
          {t(!can?.byOthers ? 'aiAccess.maxOwn' : page.scope === 'private' ? 'aiAccess.maxPrivate' : 'aiAccess.maxOthers')}
        </p>
      ) : take ? (
        <p className="text-xs leading-relaxed text-sub">{t('aiAccess.take')}</p>
      ) : null}
      {(error || (preview.error && dirty && !missing)) && (
        <p role="alert" className="text-xs text-red-600">
          {error ?? (preview.error instanceof ApiError ? preview.error.message : t('aiAccess.previewFailed'))}
        </p>
      )}
      <p className="text-xs leading-relaxed text-sub">{t('aiAccess.limits')}</p>
      {/* stays in sight while the dialog scrolls (a phone, a low window) */}
      <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-col gap-2 rounded-b-xl bg-app px-5 pb-5 pt-3 shadow-[0_-0.75rem_0.75rem_-0.75rem_var(--color-app)]">
        <p role="status" className={opens && p?.allowed ? 'text-xs font-medium leading-relaxed text-ink' : 'sr-only'} data-testid="ai-access-opens">
          {p?.allowed ? opens : null}
          {p?.allowed && p.exception && ` ${t('aiAccess.exception')}`}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="nd-btn"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={!ready}
            className="nd-btn nd-btn-primary"
          >
            {t('common.apply')}
          </button>
        </div>
      </div>
    </form>
  )
}

/** One line that says how many pages a change opens; null when it opens nothing. */
function opensLine(t: ReturnType<typeof useT>, p: AiSetPreviewDTO): string | null {
  if (!p.widens) return null
  if (p.opens.total && p.more) return t('aiAccess.willOpenAndMore', { count: p.opens.total, more: p.more })
  if (p.opens.total) return t('aiAccess.willOpen', { count: p.opens.total })
  return p.more ? t('aiAccess.willAllow', { count: p.more }) : t('aiAccess.willAllowNew')
}

/** What allowing a request opens: how many pages, and which ones (`alone`: only the page the request already names). */
function Would({ would, alone }: { would: AiSetPreviewDTO; alone: boolean }) {
  const t = useT()
  return (
    <div className="text-xs leading-relaxed text-ink" data-testid="ai-request-opens">
      <p>
        {opensLine(t, would) ?? t('aiAccess.opensNothing')}
        {would.exception && ` ${t('aiAccess.exception')}`}
      </p>
      {!alone && would.opens.total > 0 && <p className="whitespace-pre-line break-words text-sub">{titleLines(would.opens.titles, would.opens.total)}</p>}
      {!alone && would.more > 0 && <p className="whitespace-pre-line break-words text-sub">{titleLines(would.moreTitles, would.more)}</p>}
    </div>
  )
}

const askedBy = (r: AiAccessRequestDTO) => r.via ?? 'API'

/**
 * Above the page tree while an agent waits for an answer of this person: which one, and for what page. Nothing
 * otherwise, also when only others can answer. It stays at the top while the tree scrolls: the tree opens at the current
 * page, and the notice was out of sight above it.
 */
export function AiRequestsNotice({ wsId, guest }: { wsId: string; guest: boolean }) {
  const t = useT()
  const requests = toAnswer(useAiRequests(wsId, !guest).data)
  const [open, setOpen] = useState(false)
  if (!requests.length && !open) return null
  const first = requests[0]
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="ai-requests-notice" data-tone="warn" className="nd-ai-ask nd-notice sticky top-0 z-20 mb-2 w-full px-2.5! text-left">
        <AgentIcon size={16} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{t('aiAccess.requests')}</span>
          {first && (
            <span className="block truncate text-xs text-sub">
              {askedBy(first)} · {first.title || t('common.untitled')}
            </span>
          )}
        </span>
        {requests.length > 1 && <span className="shrink-0 self-center text-xs font-medium tabular-nums text-ink">{requests.length}</span>}
      </button>
      <AiRequestsModal open={open} onClose={() => setOpen(false)} wsId={wsId} />
    </>
  )
}

/** `pageId`: only what this person can answer about that page, with the way to its settings (`onSettings`). */
export function AiRequestsModal({ open, onClose, wsId, pageId, onSettings }: { open: boolean; onClose: () => void; wsId: string; pageId?: string; onSettings?: () => void }) {
  const t = useT()
  const all = useAiRequests(wsId, open).data ?? []
  const requests = pageId === undefined ? all : toAnswer(all, pageId)
  const decide = useDecideAiRequest(wsId)
  const [error, setError] = useState<{ id: string; text: string } | null>(null)
  // "Allow" opens something up, so "Decline" has the accent and the first focus (docs/adr/2767-*)
  const list = useRef<HTMLUListElement>(null)
  const any = open && requests.length > 0
  useEffect(() => {
    if (any) list.current?.querySelector<HTMLElement>('[data-deny]')?.focus({ preventScroll: true })
  }, [any])
  const word = (r: { level: AiLevel | null; format: AiFormat }) =>
    r.level === null ? t('aiAccess.requestInherit') : r.format === 'free' ? t(AI_LEVEL_LABEL[r.level]) : `${t(AI_LEVEL_LABEL[r.level])} (${t(FORM[r.format])})`
  const answer = (r: AiAccessRequestDTO, accept: boolean) => {
    setError(null)
    const last = requests.length === 1
    decide.mutate(
      { id: r.id, accept, seen: r.would?.stamp },
      {
        onSuccess: () => {
          toast({ message: t(accept ? 'aiAccess.allowed' : 'aiAccess.denied') })
          if (last) onClose()
        },
        onError: (e) => setError({ id: r.id, text: e instanceof ApiError ? e.message : t('aiAccess.saveFailed') }),
      },
    )
  }
  return (
    <Modal open={open} onClose={onClose} title={t('aiAccess.requestsTitle')} size="md">
      {requests.length === 0 ? (
        <p className="text-sm text-sub">{t('aiAccess.noRequests')}</p>
      ) : (
        <ul ref={list} className="-mx-2 flex max-h-[70dvh] flex-col gap-3 overflow-y-auto max-sm:max-h-[calc(100dvh-9rem)]">
          {requests.map((r) => (
            <li key={r.id} data-testid="ai-request" className="flex flex-col gap-3 rounded-lg bg-hover p-3.5">
              {/* who, where, what: in the order of the question */}
              <div>
                <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{askedBy(r)}</p>
                <p className="text-xs text-sub">
                  {t('aiAccess.requestBy', { name: r.requestedBy?.name ?? '?' })} · {relativeTime(r.createdAt)}
                </p>
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-sub">{t('aiAccess.requestWhere')}</dt>
                <dd className="[overflow-wrap:anywhere]">
                  <span className="font-medium text-ink">{r.title || t('common.untitled')}</span>
                  <span className="block text-xs text-sub">
                    {r.target === 'section' && `${t('aiAccess.requestSection')} · `}
                    {r.place.length ? r.place.map((x) => x || t('common.untitled')).join(' / ') : t('aiAccess.topLevel')}
                  </span>
                </dd>
                <dt className="text-sub">{t('aiAccess.requestNow')}</dt>
                <dd className="text-ink">{word(r.now)}</dd>
                <dt className="text-sub">{t('aiAccess.requestWant')}</dt>
                <dd>
                  <span className="font-medium text-ink">{word(r)}</span>
                  <span className="block text-xs text-sub">{t(r.level === null ? 'aiAccess.inheritDesc' : DESC[r.level])}</span>
                </dd>
              </dl>
              {r.would && <Would would={r.would} alone={r.target === 'page' && r.would.opens.total + r.would.more <= 1} />}
              {error?.id === r.id && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {error.text}
                </p>
              )}
              {r.canDecide ? (
                <div className={DECIDE_BAR}>
                  <button type="button" disabled={decide.isPending || !r.would?.allowed} onClick={() => answer(r, true)} className={DECIDE_BTN}>
                    {t('aiAccess.allow')}
                  </button>
                  <button type="button" disabled={decide.isPending} onClick={() => answer(r, false)} data-deny className={`${DECIDE_BTN} nd-btn-primary`}>
                    {t('aiAccess.deny')}
                  </button>
                </div>
              ) : (
                <p className="text-xs text-sub">{t('aiAccess.notYours')}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && !requests.some((r) => r.id === error.id) && (
        <p role="alert" className="mt-3 text-xs text-red-600 dark:text-red-400">
          {error.text}
        </p>
      )}
      {onSettings && (
        <button type="button" onClick={onSettings} className="nd-btn nd-btn-sm nd-tap nd-btn-quiet -mb-1 -ml-2.5 mt-3">
          {t('aiAccess.requestSettings')}
        </button>
      )}
    </Modal>
  )
}
