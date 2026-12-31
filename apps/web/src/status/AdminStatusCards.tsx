import { useId, useState, type ReactNode } from 'react'
import { ApiError } from '../api'
import { ChevronDownIcon, ChevronRightIcon, ClockIcon, DatabaseIcon, LockIcon, MonitorIcon, RefreshIcon, UploadIcon, WarningIcon } from '../components/Icons'
import { Spinner } from '../components/Spinner'
import { Button } from '../components/ui/Button'
import { Group } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { fmtDateTime, fmtNumber, fmtRelative, useT } from '../i18n'
import { useAdminStatus, useRecheckStatus, type AdminStatusDTO, type AgentUsage, type StatusGroup, type StatusGroupId, type StatusItem } from './api'
import { Fix } from './fixes'
import { isUrgent } from './seen'
import { fmtBytes, groupTitle, itemLabel, itemValue, problemText } from './text'

// Admin › Server status (docs/adr/1230-*, 2945-*, 3216-*). First what has to be put right (status/seen.ts isUrgent: it
// failed, was missed or runs full) with how, then every area as a row that opens to its values, then what was merely never
// set up, without a warning colour. A value has a colour only when it is urgent.

const AREA_ICONS: Record<StatusGroupId, ReactNode> = {
  backup: <DatabaseIcon size={16} />,
  storage: <UploadIcon size={16} />,
  app: <MonitorIcon size={16} />,
  security: <LockIcon size={16} />,
  update: <RefreshIcon size={16} />,
}

const urgentCls = (it: StatusItem) => (isUrgent(it) ? (it.level === 'error' ? 'text-red-600' : 'text-amber-700 dark:text-amber-400') : null)

/** What has to be looked at now, one line each; nothing when there is nothing. On a phone it stands over the list of sections. */
export function AdminUrgent() {
  const urgent = (useAdminStatus(true).data?.issues ?? []).filter(isUrgent)
  if (urgent.length === 0) return null
  return (
    <div className="flex flex-col gap-2" data-testid="admin-urgent">
      {urgent.map((it) => (
        <Notice key={it.key} tone={it.level === 'error' ? 'danger' : 'warn'}>
          {problemText(it)}
        </Notice>
      ))}
    </div>
  )
}

function Value({ it }: { it: StatusItem }) {
  const tr = useT()
  const url = it.key === 'update.check' && typeof it.data.url === 'string' && it.data.available ? it.data.url : null
  return (
    <div className="flex flex-col py-1 sm:flex-row sm:gap-3" data-level={it.level}>
      <dt className="shrink-0 text-xs leading-5 text-sub sm:w-32">{itemLabel(it)}</dt>
      <dd className={`min-w-0 flex-1 text-[0.8125rem] leading-5 [overflow-wrap:anywhere] ${urgentCls(it) ?? (it.level === 'off' ? 'text-sub' : 'text-ink')}`}>
        {itemValue(it)}
        {url && (
          <>
            {' '}
            <a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
              {tr('adminStatus.update.notes')}
            </a>
          </>
        )}
      </dd>
    </div>
  )
}

function Area({ g }: { g: StatusGroup }) {
  const tr = useT()
  const urgent = g.items.filter(isUrgent)
  const hints = g.items.filter((it) => (it.level === 'warn' || it.level === 'error') && !isUrgent(it)).length
  const [open, setOpen] = useState(urgent.length > 0)
  const end = urgent.length
    ? tr(`adminStatus.level.${urgent.some((it) => it.level === 'error') ? 'error' : 'warn'}`)
    : g.level === 'off'
      ? tr('adminStatus.notChecked')
      : hints > 0
        ? tr('adminStatus.hints', { count: hints })
        : tr('adminStatus.allGood')
  return (
    <div data-testid={`status-card-${g.id}`} data-level={g.level}>
      <button type="button" className="nd-row" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="flex w-5 shrink-0 justify-center text-sub">{AREA_ICONS[g.id]}</span>
        <span className="min-w-0 flex-1 truncate">{groupTitle(g.id)}</span>
        <span className={`shrink-0 text-xs ${urgent.length ? (urgentCls(urgent[0]) ?? '') : 'text-sub'}`}>{end}</span>
        {open ? <ChevronDownIcon size={16} className="shrink-0 text-sub" /> : <ChevronRightIcon size={16} className="shrink-0 text-sub" />}
      </button>
      {open && (
        <dl className="pb-2 pl-[2.375rem] pr-2">
          {g.items.map((it) => (
            <Value key={it.key} it={it} />
          ))}
        </dl>
      )}
    </div>
  )
}

/** One thing to put right; opens to how (fixes.tsx). */
function Problem({ it, open: first }: { it: StatusItem; open: boolean }) {
  const [open, setOpen] = useState(first)
  const id = useId()
  const tone = urgentCls(it)
  return (
    <li data-testid={`fix-${it.key}`} data-level={it.level}>
      <button type="button" className="nd-row items-start! py-1.5!" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {tone && (
          <span className="flex h-6 w-5 shrink-0 items-center justify-center">
            <WarningIcon size={16} className={tone} />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col text-left">
          <span className="leading-6">{itemLabel(it)}</span>
          <span className="whitespace-normal text-xs leading-5 text-sub [overflow-wrap:anywhere]">{itemValue(it)}</span>
        </span>
        <span className="flex h-6 shrink-0 items-center text-sub">{open ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}</span>
      </button>
      {open && (
        <div id={id} className={`flex flex-col gap-3 pb-4 pr-2 pt-1 ${tone ? 'pl-[2.375rem]' : 'pl-2'}`}>
          <Fix it={it} />
        </div>
      )}
    </li>
  )
}

const compact = (n: number) => fmtNumber(n, { notation: 'compact', maximumFractionDigits: 1 })

/**
 * Optional semantic search (docs/adr/1744-*): shown only while the server has an embedding endpoint
 * configured. Counts, the model and the endpoint host; the API key never reaches the client.
 */
function SemanticSection({ s }: { s: NonNullable<AdminStatusDTO['semantic']> }) {
  const tr = useT()
  return (
    <Group title={tr('adminStatus.semantic.title')} testId="status-semantic">
      <div className="flex flex-col gap-1 px-2 py-1.5 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
        {!('model' in s) ? (
          <p>{tr('adminStatus.semantic.unavailable', { message: s.error })}</p>
        ) : (
          <>
            <p>
              {tr('adminStatus.semantic.sections', { indexed: fmtNumber(s.sections.indexed), pending: fmtNumber(s.sections.pending) })}
              {s.chunks.rejected > 0 && ` · ${tr('adminStatus.semantic.rejected', { count: fmtNumber(s.chunks.rejected) })}`}
              {s.backoffUntil && ` · ${tr('adminStatus.semantic.backoff', { when: fmtDateTime(s.backoffUntil) })}`}
            </p>
            <p className="text-xs text-sub">{tr('adminStatus.semantic.model', { model: s.model, endpoint: s.endpoint })}</p>
            {s.lastError && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {tr('adminStatus.semantic.error', { when: fmtRelative(Date.parse(s.lastError.at)), message: s.lastError.message })}
              </p>
            )}
          </>
        )}
      </div>
    </Group>
  )
}

/**
 * Agent connections and API tokens since the server started (docs/adr/1550-* .. 1552-*): totals,
 * the find_context cache, waiting changes_since calls and one row per connection. Numbers only.
 */
function AgentUsageSection({ a }: { a: AgentUsage }) {
  const tr = useT()
  const total = a.cache.hits + a.cache.misses
  return (
    <div>
      <Group title={tr('adminStatus.agents.title')} testId="status-agents">
        <p className="px-2 py-1.5 text-sm leading-relaxed text-ink">
          {[
            tr('adminStatus.agents.calls', { count: a.totals.calls }),
            tr('adminStatus.agents.tokens', { tokens: compact(a.totals.tokens) }),
            tr('adminStatus.agents.errors', { count: a.totals.errors }),
            a.waiting > 0 && tr('adminStatus.agents.waiting', { count: a.waiting }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {a.connections.length === 0 ? (
          <p className="px-2 pb-2 text-sm text-sub">{tr('adminStatus.agents.empty')}</p>
        ) : (
          <ul>
            {a.connections.map((c) => (
              <li key={`${c.kind}:${c.id}`} className="nd-row py-1.5!">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">
                    {c.name ?? tr('adminStatus.agents.revoked')}
                    <span className="text-sub">
                      {' '}
                      · {c.user ? c.user.name : tr(`adminStatus.agents.kind.${c.kind}`)}
                    </span>
                  </span>
                  <span className="text-xs leading-5 text-sub">
                    {tr('adminStatus.agents.calls', { count: c.calls })} · {tr('adminStatus.agents.tokens', { tokens: compact(c.tokens) })}
                    {c.errors > 0 && ` · ${tr('adminStatus.agents.errors', { count: c.errors })}`}
                    {c.cacheHits > 0 && ` · ${tr('adminStatus.agents.col.cache')} ${fmtNumber(c.cacheHits)}`}
                    {' · '}
                    {tr('adminStatus.agents.col.latency')} {c.avgMs} / {c.p95Ms} ms
                    {c.user && c.kind === 'token' && ` · ${tr('adminStatus.agents.kind.token')}`}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-sub" title={fmtDateTime(c.lastUsedAt)}>
                  {fmtRelative(c.lastUsedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Group>
      <p className="mt-2 px-4 text-xs leading-relaxed text-sub">
        {a.more > 0 && `${tr('adminStatus.agents.more', { count: a.more })}. `}
        {tr('adminStatus.agents.since', { when: fmtDateTime(a.since) })}.{' '}
        {tr('adminStatus.agents.cache', { hits: fmtNumber(a.cache.hits), total: fmtNumber(total), entries: fmtNumber(a.cache.entries), size: fmtBytes(a.cache.bytes) })}
      </p>
    </div>
  )
}

export function AdminStatusCards() {
  const tr = useT()
  const q = useAdminStatus(true)
  const recheck = useRecheckStatus()
  const d = q.data
  const urgent = (d?.issues ?? []).filter(isUrgent)
  const unset = (d?.issues ?? []).filter((it) => !isUrgent(it))
  const again = (
    <Button size="sm" variant="quiet" icon={<RefreshIcon size={13} />} busy={recheck.pending} disabled={q.isFetching} onClick={() => void recheck.run().catch(() => {})}>
      {tr('adminStatus.recheck')}
    </Button>
  )
  return (
    <div className="flex flex-col gap-2" data-testid="admin-status">
      {q.isLoading && <Spinner />}
      {q.error && <Notice tone="danger">{q.error instanceof ApiError ? q.error.message : tr('adminStatus.loadError')}</Notice>}
      {d && (
        <>
          {urgent.length > 0 && (
            <Group title={tr('adminStatus.toFix')} count={urgent.length} testId="admin-urgent" action={again}>
              <ul>
                {urgent.map((it, i) => (
                  <Problem key={it.key} it={it} open={i < 2} />
                ))}
              </ul>
            </Group>
          )}
          <Group title={tr('adminStatus.areas')} action={urgent.length ? undefined : again}>
            <p className="flex items-center gap-2 px-2 pb-1 pt-1.5 text-xs text-sub">
              <ClockIcon size={14} className="shrink-0" />
              <span>
                {urgent.length === 0 && `${tr('adminStatus.nothingUrgent')} · `}
                {tr('adminStatus.checkedAt', { time: fmtRelative(Date.parse(d.generatedAt) - d.cache.ageSec * 1000) })}
              </span>
            </p>
            {d.groups.map((g) => (
              <Area key={g.id} g={g} />
            ))}
          </Group>
          {unset.length > 0 && (
            <Group title={tr('adminStatus.unset')} testId="status-unset">
              <ul>
                {unset.map((it) => (
                  <Problem key={it.key} it={it} open={false} />
                ))}
              </ul>
            </Group>
          )}
          {d.agents && <AgentUsageSection a={d.agents} />}
          {d.semantic && <SemanticSection s={d.semantic} />}
        </>
      )}
    </div>
  )
}
