import { useState } from 'react'
import type { WebhookDeliveryDTO, WebhookDTO, WebhookEvent } from '@inkling/shared'
import { WEBHOOK_EVENTS } from '@inkling/shared'
import {
  ApiError,
  useCreateWebhook,
  useDeleteWebhook,
  useResendWebhookDelivery,
  useRotateWebhookSecret,
  useTestWebhook,
  useUpdateWebhook,
  useWebhookDeliveries,
  useWebhooks,
} from '../api'
import { ChevronDownIcon, ChevronRightIcon, CopyIcon, KeyIcon, PlugIcon, PlusIcon, TrashIcon } from './Icons'
import { Modal } from './Modal'
import { PageSectionPicker } from './PageSectionPicker'
import { Spinner } from './Spinner'
import { Button } from './ui/Button'
import { EmptyState } from './ui/EmptyState'
import { Field, Input, SelectInput, Segmented } from './ui/Field'
import { Group, RowText } from './ui/Group'
import { Notice } from './ui/Notice'
import { Switch } from './ui/Switch'
import { t } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { eventsForScope, scopeOfTarget, targetOfScope, WORKSPACE_SCOPE, type WebhookScope } from '../lib/webhookScope'
import { formatDateTime, relativeTime } from '../lib/time'

// Workspace → Slack / Discord notifications and generic signed JSON webhooks (owners only),
// including the daily digests. The webhook URL and the signing secret are secrets: the server
// returns a masked URL, and the secret only once (on create and on rotation). Pages in the private
// (🔒) section are never sent. A hook can be tied to a page or a section (docs/adr/2600-*).
// See docs/adr/0504-*, 1190-*, 1191-*, 1192-*, docs/WEBHOOKS.md.

// UI strings — getters so each read follows the current language.
const T = {
  get intro() { return t('webhooks.introAll') },
  get urlLabel() { return t('webhooks.urlLabel') },
  get urlPlaceholder() { return t('webhooks.urlPlaceholder') },
  get genericUrlLabel() { return t('webhooks.genericUrlLabel') },
  get genericUrlPlaceholder() { return t('webhooks.genericUrlPlaceholder') },
  get genericHint() { return t('webhooks.genericHint') },
  get kindLabel() { return t('webhooks.kindLabel') },
  get add() { return t('webhooks.add') },
  get test() { return t('webhooks.test') },
  get testEvent() { return t('webhooks.testEvent') },
  get testOk() { return t('webhooks.testOk') },
  testFail: (e: string) => t('webhooks.testFail', { error: e }),
  get remove() { return t('common.remove') },
  get enabled() { return t('webhooks.enabled') },
  get autoDisabled() { return t('webhooks.autoDisabled') },
  lastError: (e: string) => t('webhooks.lastError', { error: e }),
  failingSince: (time: string) => t('webhooks.failingSince', { time }),
  get empty() { return t('webhooks.empty') },
  get needEvent() { return t('webhooks.needEvent') },
  get genericError() { return t('common.unknownError') },
  get secretTitle() { return t('webhooks.secretTitle') },
  get secretOnce() { return t('webhooks.secretOnce') },
  get copy() { return t('webhooks.copy') },
  get copied() { return t('webhooks.copied') },
  get secretDone() { return t('webhooks.secretDone') },
  get secretSet() { return t('webhooks.secretSet') },
  secretOldUntil: (time: string) => t('webhooks.secretOldUntil', { time }),
  get rotate() { return t('webhooks.rotate') },
  get rotateConfirm() { return t('webhooks.rotateConfirm') },
  get rotateRevokeConfirm() { return t('webhooks.rotateRevokeConfirm') },
  get rotateOk() { return t('webhooks.rotateOk') },
  get revokeOld() { return t('webhooks.revokeOld') },
  get deliveries() { return t('webhooks.deliveries') },
  get deliveriesEmpty() { return t('webhooks.deliveriesEmpty') },
  attempts: (count: number) => t('webhooks.attempts', { count }),
  nextRetry: (time: string) => t('webhooks.nextRetry', { time }),
  get resend() { return t('webhooks.resend') },
  get resent() { return t('webhooks.resent') },
  response: (text: string) => t('webhooks.response', { text }),
  ms: (ms: number) => t('webhooks.ms', { ms }),
  status: {
    get ok() { return t('webhooks.statusOk') },
    get retrying() { return t('webhooks.statusRetrying') },
    get failed() { return t('webhooks.statusFailed') },
  } satisfies Record<WebhookDeliveryDTO['status'], string>,
  events: {
    get mention() { return t('webhooks.eventMention') },
    get comment() { return t('webhooks.eventComment') },
    get reminder() { return t('webhooks.eventReminder') },
    get page_created() { return t('webhooks.eventPageCreated') },
    get review_due() { return t('webhooks.eventReviewDue') },
    get assigned() { return t('webhooks.eventAssigned') },
    get agent_digest() { return t('webhooks.eventAgentDigest') },
    get page_updated() { return t('webhooks.eventPageUpdated') },
    get test() { return t('webhooks.eventTest') },
  } satisfies Record<WebhookEvent | 'test', string>,
  kind: {
    slack: 'Slack',
    discord: 'Discord',
    get generic() { return t('webhooks.kindGeneric') },
  },
}

function errMsg(e: unknown): string {
  return e instanceof ApiError ? e.message : T.genericError
}

/** Events a scope can take: changes need a page, and a section takes nothing but changes. */
function EventPicker({
  value,
  onChange,
  scope,
  disabled,
}: {
  value: WebhookEvent[]
  onChange: (v: WebhookEvent[]) => void
  scope: WebhookScope['kind']
  disabled?: boolean
}) {
  if (scope === 'section') return <p className="text-xs leading-relaxed text-sub">{t('webhooks.sectionOnly')} {t('webhooks.updateHint')}</p>
  return (
    <fieldset className="flex min-w-0 flex-col">
      <legend className="mb-0.5 text-xs font-medium text-sub">{t('webhooks.events')}</legend>
      <div className="grid sm:grid-cols-2">
        {WEBHOOK_EVENTS.map((ev) => {
          const needsPage = ev === 'page_updated' && scope === 'workspace'
          return (
            <label
              key={ev}
              title={needsPage ? t('webhooks.eventNeedsPage') : undefined}
              className={`flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11 ${needsPage ? 'text-sub' : 'text-ink'}`}
            >
              <input
                type="checkbox"
                disabled={disabled || needsPage}
                checked={value.includes(ev)}
                onChange={(e) => onChange(e.target.checked ? [...value, ev] : value.filter((x) => x !== ev))}
              />
              {T.events[ev]}
            </label>
          )
        })}
      </div>
      {value.includes('page_updated') && <p className="text-xs leading-relaxed text-sub">{t('webhooks.updateHint')}</p>}
    </fieldset>
  )
}

/** The whole workspace, one page (with its subpages if wanted) or one section (docs/adr/2600-*). */
function ScopePicker({
  wsId,
  value,
  onChange,
  disabled,
}: {
  wsId: string
  value: WebhookScope
  onChange: (v: WebhookScope) => void
  disabled?: boolean
}) {
  const label = { workspace: t('webhooks.scopeWorkspace'), page: t('webhooks.scopePage'), section: t('webhooks.scopeSection') }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Field label={t('webhooks.scope')}>
        <SelectInput value={value.kind} disabled={disabled} onChange={(e) => onChange({ ...value, kind: e.target.value as WebhookScope['kind'] })} className="w-full">
          {(['workspace', 'page', 'section'] as const).map((k) => (
            <option key={k} value={k}>
              {label[k]}
            </option>
          ))}
        </SelectInput>
      </Field>
      {value.kind !== 'workspace' && (
        <PageSectionPicker
          wsId={wsId}
          value={value.pageId ? { pageId: value.pageId, blockId: value.kind === 'section' ? value.blockId : null } : null}
          onChange={(v) => onChange({ ...value, pageId: v?.pageId ?? null, blockId: v?.blockId ?? null })}
          allowSection={value.kind === 'section'}
          sectionPlaceholder={t('webhooks.needSection')}
          disabled={disabled}
        />
      )}
      {value.kind === 'page' && value.pageId && (
        <label className="flex min-h-8 items-center gap-2 text-sm text-ink pointer-coarse:min-h-11">
          <input type="checkbox" disabled={disabled} checked={value.subtree} onChange={(e) => onChange({ ...value, subtree: e.target.checked })} />
          {t('webhooks.scopeSubtree')}
        </label>
      )}
    </div>
  )
}

function scopeLabel(hook: WebhookDTO): string {
  const target = hook.target
  if (!target) return t('webhooks.scopeWorkspace')
  const title = target.title || (target.missing === 'page' ? t('webhooks.scopeUnknownPage') : t('common.untitled'))
  if (target.blockId) return t('webhooks.scopeSectionOf', { title, section: target.heading || t('pagePicker.untitledSection') })
  return target.subtree ? t('webhooks.scopeWithSubpages', { title }) : title
}

/** A hook's scope: what it is tied to, why nothing is sent when that is gone, and the form to change it. */
function HookScope({ wsId, hook, disabled }: { wsId: string; hook: WebhookDTO; disabled: boolean }) {
  const update = useUpdateWebhook(wsId)
  const [draft, setDraft] = useState<WebhookScope | null>(null)
  const [error, setError] = useState<string | null>(null)
  const missing = hook.target?.missing
  const save = () => {
    if (!draft) return
    setError(null)
    const target = targetOfScope(draft)
    if (target === 'page') return setError(t('webhooks.needPage'))
    if (target === 'section') return setError(t('webhooks.needSection'))
    update.mutate(
      // ticked events stay as they are unless the new kind of scope cannot take them
      { id: hook.id, target, events: draft.kind === scopeOfTarget(hook.target).kind ? hook.events : eventsForScope(hook.events, draft.kind) },
      { onSuccess: () => setDraft(null), onError: (e) => setError(errMsg(e)) },
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {!draft && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-xs font-medium text-sub">{t('webhooks.scope')}</span>
            <span className="truncate text-sm text-ink" title={scopeLabel(hook)} data-testid="webhook-scope">
              {scopeLabel(hook)}
            </span>
          </span>
          <Button size="sm" disabled={disabled} onClick={() => setDraft(scopeOfTarget(hook.target))}>
            {t('webhooks.scopeChange')}
          </Button>
        </div>
      )}
      {missing && !draft && <Notice tone="warn">{missing === 'page' ? t('webhooks.scopeMissingPage') : t('webhooks.scopeMissingSection')}</Notice>}
      {draft && (
        <div className="flex flex-col gap-3">
          <ScopePicker wsId={wsId} value={draft} onChange={setDraft} disabled={update.isPending} />
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="quiet"
              disabled={update.isPending}
              onClick={() => {
                setDraft(null)
                setError(null)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button size="sm" busy={update.isPending} onClick={save}>
              {t('webhooks.scopeSave')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** A freshly created or rotated secret: shown once, with copy. */
function SecretOnce({ secret, onDone }: { secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <Notice tone="warn">
      <span className="font-medium">{T.secretTitle}</span>
      <span className="block text-xs leading-relaxed text-sub">{T.secretOnce}</span>
      <code className="nd-code my-2 block select-all break-all" data-testid="webhook-secret">
        {secret}
      </code>
      <span className="flex flex-wrap gap-2">
        <Button
          size="sm"
          icon={<CopyIcon size={13} />}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(secret)
              setCopied(true)
            } catch {
              setCopied(false)
            }
          }}
        >
          {copied ? T.copied : T.copy}
        </Button>
        <Button size="sm" variant="quiet" onClick={onDone}>
          {T.secretDone}
        </Button>
      </span>
    </Notice>
  )
}

function statusClass(s: WebhookDeliveryDTO['status']): string {
  if (s === 'ok') return 'text-emerald-700 dark:text-emerald-400'
  if (s === 'retrying') return 'text-amber-700 dark:text-amber-400'
  return 'text-red-600 dark:text-red-400'
}

function DeliveryRow({ hookId, d, hookEnabled }: { hookId: string; d: WebhookDeliveryDTO; hookEnabled: boolean }) {
  const resend = useResendWebhookDelivery(hookId)
  const [note, setNote] = useState<string | null>(null)
  const result = d.statusCode !== null ? `HTTP ${d.statusCode}` : (d.error ?? '')
  return (
    <li className="flex flex-col gap-1 py-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <span className={`font-medium ${statusClass(d.status)}`}>{T.status[d.status]}</span>
        <span className="text-ink">{T.events[d.event] ?? d.event}</span>
        <span className="font-mono text-sub">{result}</span>
        {d.durationMs !== null && <span className="text-sub">{T.ms(d.durationMs)}</span>}
        <span className="text-sub">{T.attempts(d.attempts)}</span>
        <span className="text-sub" title={formatDateTime(d.updatedAt)}>
          {relativeTime(d.updatedAt)}
        </span>
        {d.canResend && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={!hookEnabled || d.status === 'retrying'}
            busy={resend.isPending}
            onClick={() => {
              setNote(null)
              resend.mutate(d.id!, { onSuccess: () => setNote(T.resent), onError: (e) => setNote(errMsg(e)) })
            }}
          >
            {T.resend}
          </Button>
        )}
      </div>
      {d.status === 'retrying' && d.nextAttemptAt && (
        <p className="text-xs text-sub" title={formatDateTime(d.nextAttemptAt)}>
          {T.nextRetry(relativeTime(d.nextAttemptAt))}
        </p>
      )}
      {d.statusCode !== null && d.error && d.error !== `HTTP ${d.statusCode}` && <p className="text-xs text-sub">{d.error}</p>}
      {d.responseExcerpt && <p className="break-all font-mono text-xs text-sub">{T.response(d.responseExcerpt)}</p>}
      {d.id && <p className="font-mono text-xs text-sub">X-Inkling-Delivery: {d.id}</p>}
      {note && <p className="text-xs text-sub">{note}</p>}
    </li>
  )
}

function Deliveries({ hook }: { hook: WebhookDTO }) {
  const [open, setOpen] = useState(false)
  const q = useWebhookDeliveries(hook.id, open)
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="sm"
        variant="quiet"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        icon={open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
        className="-ml-2.5 self-start"
      >
        {T.deliveries}
      </Button>
      {open &&
        (q.isLoading ? (
          <Spinner size={14} />
        ) : q.data && q.data.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {q.data.map((d, i) => (
              <DeliveryRow key={d.id ?? `t${i}-${d.createdAt}`} hookId={hook.id} d={d} hookEnabled={hook.enabled} />
            ))}
          </ul>
        ) : (
          <p className="text-xs text-sub">{q.isError ? errMsg(q.error) : T.deliveriesEmpty}</p>
        ))}
    </div>
  )
}

/** One hook: where it goes, whether it works and the switch. Pressing it opens everything about it. */
function HookRow({ wsId, hook }: { wsId: string; hook: WebhookDTO }) {
  const update = useUpdateWebhook(wsId)
  const del = useDeleteWebhook(wsId)
  const test = useTestWebhook(wsId)
  const rotate = useRotateWebhookSecret(wsId)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [revokeOld, setRevokeOld] = useState(false)
  const busy = update.isPending || del.isPending || test.isPending || rotate.isPending
  const generic = hook.kind === 'generic'
  const stopped = !!hook.autoDisabledAt && !hook.enabled
  const failing = hook.enabled && generic && !!hook.failingSince

  return (
    <li>
      <div className="nd-row nd-row-press py-1.5!">
        <button type="button" className="nd-row-main gap-2.5" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-hover text-sub">
            <PlugIcon size={15} />
          </span>
          <RowText
            title={
              <>
                {T.kind[hook.kind]} <span className="text-sub">· {scopeLabel(hook)}</span>
              </>
            }
            sub={
              stopped || failing ? (
                <span className={stopped ? 'text-red-600' : 'text-amber-700 dark:text-amber-400'}>{t(stopped ? 'webhooks.stateStopped' : 'webhooks.stateFailing')}</span>
              ) : (
                <span className="truncate font-mono">{hook.urlMasked}</span>
              )
            }
          />
          {open ? <ChevronDownIcon size={16} className="mr-1 shrink-0 text-sub" /> : <ChevronRightIcon size={16} className="mr-1 shrink-0 text-sub" />}
        </button>
        <Switch label={`${T.enabled}: ${T.kind[hook.kind]}, ${scopeLabel(hook)}`} checked={hook.enabled} disabled={busy} onChange={(enabled) => update.mutate({ id: hook.id, enabled })} />
      </div>
      {open && (
        <div className="flex flex-col gap-4 pb-4 pl-[2.875rem] pr-2 pt-1">
          <p className="break-all font-mono text-xs text-sub">{hook.urlMasked}</p>
          {stopped && <Notice tone="danger">{T.autoDisabled}</Notice>}
          {failing && <Notice tone="warn">{T.failingSince(formatDateTime(hook.failingSince!))}</Notice>}
          {hook.lastError && <p className="text-xs text-sub [overflow-wrap:anywhere]">{T.lastError(hook.lastError)}</p>}
          <HookScope wsId={wsId} hook={hook} disabled={busy} />
          <EventPicker
            value={hook.events}
            scope={scopeOfTarget(hook.target).kind}
            disabled={busy}
            onChange={(events) => update.mutate({ id: hook.id, events })}
          />
          {secret && <SecretOnce secret={secret} onDone={() => setSecret(null)} />}
          {generic && !secret && (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 text-sm text-ink">{T.secretSet}</span>
                <Button
                  size="sm"
                  busy={rotate.isPending}
                  disabled={busy}
                  icon={<KeyIcon size={13} />}
                  onClick={async () => {
                    if (!(await askConfirm(revokeOld ? T.rotateRevokeConfirm : T.rotateConfirm, T.rotateOk))) return
                    setNote(null)
                    rotate.mutate(
                      { id: hook.id, keepPrevious: !revokeOld },
                      { onSuccess: (r) => setSecret(r.secret), onError: (e) => setNote(errMsg(e)) },
                    )
                  }}
                >
                  {T.rotate}
                </Button>
              </div>
              {hook.previousSecretUntil && <span className="text-xs text-sub">{T.secretOldUntil(formatDateTime(hook.previousSecretUntil))}</span>}
              <label className="flex min-h-8 items-center gap-2 text-xs text-sub pointer-coarse:min-h-11">
                <input type="checkbox" checked={revokeOld} disabled={busy} onChange={(e) => setRevokeOld(e.target.checked)} />
                {T.revokeOld}
              </label>
            </div>
          )}
          <Deliveries hook={hook} />
          {note && (
            <p role="status" className="text-xs text-sub">
              {note}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              busy={test.isPending}
              disabled={busy}
              onClick={() => {
                setNote(null)
                test.mutate(hook.id, {
                  onSuccess: (r) => setNote(r.ok ? T.testOk : T.testFail(r.error ?? t('webhooks.unknown'))),
                  onError: (e) => setNote(errMsg(e)),
                })
              }}
            >
              {generic ? T.testEvent : T.test}
            </Button>
            <Button
              size="sm"
              variant="danger"
              className="ml-auto"
              icon={<TrashIcon size={13} />}
              disabled={busy}
              onClick={async () => {
                const events = hook.events.map((ev) => T.events[ev]).join(', ')
                if (!(await askConfirm(t('webhooks.removeConfirm', { url: hook.urlMasked, events }), T.remove))) return
                del.mutate(hook.id, { onError: (e) => setNote(errMsg(e)) })
              }}
            >
              {T.remove}
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}

/** Webhooks of the workspace settings (owners): the ones there are, and adding one behind a button. */
export function WebhooksPanel({ wsId }: { wsId: string }) {
  const hooks = useWebhooks(wsId)
  const [adding, setAdding] = useState(false)
  const [created, setCreated] = useState<string | null>(null)
  const list = hooks.data ?? []
  const add = (variant: 'primary' | 'default', size: 'md' | 'sm') => (
    <Button size={size} variant={variant} icon={<PlusIcon size={14} />} onClick={() => setAdding(true)} data-testid="webhook-add">
      {T.add}
    </Button>
  )

  return (
    <div className="flex flex-col gap-4">
      {created && <SecretOnce secret={created} onDone={() => setCreated(null)} />}
      {hooks.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={18} />
        </div>
      ) : hooks.isError ? (
        <Notice tone="danger">{errMsg(hooks.error)}</Notice>
      ) : list.length === 0 ? (
        <EmptyState icon={<PlugIcon size={20} />} title={T.empty} hint={T.intro} action={add('primary', 'md')} />
      ) : (
        <div>
          <Group title={t('wsSettings.tabWebhooks')} count={list.length} action={add('primary', 'sm')}>
            <ul>
              {list.map((h) => (
                <HookRow key={h.id} wsId={wsId} hook={h} />
              ))}
            </ul>
          </Group>
          <p className="mt-2 px-4 text-xs leading-relaxed text-sub">{t('webhooks.neverPrivate')}</p>
        </div>
      )}
      <Modal open={adding} onClose={() => setAdding(false)} title={T.add} size="md">
        <AddHook
          wsId={wsId}
          onDone={(secret) => {
            setAdding(false)
            setCreated(secret)
          }}
        />
      </Modal>
    </div>
  )
}

function AddHook({ wsId, onDone }: { wsId: string; onDone: (secret: string | null) => void }) {
  const create = useCreateWebhook(wsId)
  const [kind, setKind] = useState<'chat' | 'generic'>('chat')
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<WebhookEvent[]>(['mention', 'comment'])
  const [scope, setScope] = useState<WebhookScope>(WORKSPACE_SCOPE)
  const [error, setError] = useState<string | null>(null)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (events.length === 0) return setError(T.needEvent)
    const target = targetOfScope(scope)
    if (target === 'page') return setError(t('webhooks.needPage'))
    if (target === 'section') return setError(t('webhooks.needSection'))
    create.mutate(
      { url: url.trim(), events, ...(target ? { target } : {}), ...(kind === 'generic' ? { kind: 'generic' as const } : {}) },
      { onSuccess: (r) => onDone(r.secret), onError: (err) => setError(errMsg(err)) },
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Segmented
        label={T.kindLabel}
        value={kind}
        onChange={setKind}
        options={[
          { value: 'chat', label: t('webhooks.kindChat') },
          { value: 'generic', label: T.kind.generic },
        ]}
        className="self-start"
      />
      <Field label={kind === 'generic' ? T.genericUrlLabel : T.urlLabel} hint={kind === 'generic' ? T.genericHint : undefined}>
        <Input
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={kind === 'generic' ? T.genericUrlPlaceholder : T.urlPlaceholder}
          autoComplete="off"
        />
      </Field>
      <ScopePicker
        wsId={wsId}
        value={scope}
        onChange={(next) => {
          if (next.kind !== scope.kind) setEvents((cur) => eventsForScope(cur, next.kind))
          setScope(next)
        }}
      />
      <EventPicker value={events} scope={scope.kind} onChange={setEvents} />
      <p className="text-xs leading-relaxed text-sub">{t('webhooks.neverPrivate')}</p>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={create.isPending} disabled={!url.trim()}>
          {T.add}
        </Button>
      </div>
    </form>
  )
}
