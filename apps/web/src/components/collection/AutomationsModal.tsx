// Automations of a collection (docs/adr/2240-* .. 2243-*): the rules, their on/off switch, a rule
// that turned itself off after failures, the editor, and each rule's recent runs. The server runs
// the rules (as their author); this screen only sets them up. Without edit rights it reads only.
import { useState } from 'react'
import type { AutomationDTO, AutomationRunDTO, CollectionField, MemberDTO } from '@inkling/shared'
import { AUTOMATIONS_MAX_PER_COLLECTION, AUTOMATION_DISABLE_AFTER } from '@inkling/shared'
import { useT, fmtRelative } from '../../i18n'
import { askConfirm } from '../../lib/confirm'
import { useAutomationRuns, useAutomations, useDeleteAutomation, useUpdateAutomation } from '../../lib/automationsApi'
import { Modal } from '../Modal'
import { Spinner } from '../Spinner'
import { ArrowLeftIcon, HistoryIcon, PlusIcon, RefreshIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { RowText } from '../ui/Group'
import { Switch } from '../ui/Switch'
import { AutomationEditor, automationActionKey } from './AutomationEditor'

function RunRow({ run, rule }: { run: AutomationRunDTO; rule: AutomationDTO }) {
  const t = useT()
  const failed = run.status === 'failed'
  const act = run.failedAction !== null ? rule.actions[run.failedAction] : undefined
  return (
    <li className="flex flex-col gap-0.5 rounded-[var(--radius-sm)] px-2 py-2 text-sm" data-automation-run={run.status}>
      <div className="flex items-center gap-2">
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${
            run.status === 'ok'
              ? 'bg-green-100 text-green-800 dark:bg-green-500/25 dark:text-green-100'
              : failed
                ? 'bg-red-100 text-red-800 dark:bg-red-500/25 dark:text-red-100'
                : 'bg-gray-200 text-gray-700 dark:bg-gray-600/50 dark:text-gray-100'
          }`}
        >
          {t(`automation.status.${run.status}` as never)}
        </span>
        <span className="min-w-0 flex-1 truncate text-ink">{run.rowTitle === null ? t('automation.runNoRow') : run.rowTitle.trim() || t('button.untitled')}</span>
        <time className="shrink-0 text-xs text-sub" dateTime={run.at} title={new Date(run.at).toLocaleString()}>
          {fmtRelative(run.at)}
        </time>
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs text-sub">
        <span>{run.actorName ? t('automation.runBy', { name: run.actorName }) : t('automation.runByDate')}</span>
        {run.depth > 0 && <span>{t('automation.runDepth', { n: run.depth })}</span>}
      </div>
      {(failed || run.status === 'skipped') && (run.error || run.failedAction !== null) && (
        <p className="text-xs text-red-600">
          {run.failedAction !== null
            ? t('automation.runFailedAt', {
                n: run.failedAction + 1,
                kind: act ? t(automationActionKey(act.type)) : '?',
                message: run.error ?? '',
              })
            : run.error}
        </p>
      )}
    </li>
  )
}

/** When → what, in the reader's language (`summarizeAutomation` is the English line agents read). */
function summary(rule: AutomationDTO, fields: CollectionField[], t: ReturnType<typeof useT>): string {
  const name = (id: string) => fields.find((f) => f.id === id)?.name?.trim() || t('common.untitled')
  const w = rule.trigger
  let when: string
  if (w.type === 'rowAdded') when = t('automation.trigger.rowAdded')
  else if (w.type === 'fieldChanged') {
    const value = typeof w.to === 'string' ? (fields.find((f) => f.id === w.fieldId)?.options?.find((o) => o.id === w.to)?.name ?? w.to) : w.to
    when = value === undefined ? t('automation.summary.changed', { field: name(w.fieldId) }) : t('automation.summary.changedTo', { field: name(w.fieldId), value: String(value) })
  } else
    when = w.daysBefore
      ? t('automation.summary.daysBefore', { field: name(w.fieldId), count: w.daysBefore })
      : t('automation.summary.onDate', { field: name(w.fieldId) })
  const filtered = rule.condition?.items.length ? ` · ${t('automation.summary.filtered')}` : ''
  return `${when}${filtered} → ${rule.actions.map((a) => t(automationActionKey(a.type))).join(', ')}`
}

function RunsPanel({ collectionId, rule, onBack }: { collectionId: string; rule: AutomationDTO; onBack: () => void }) {
  const t = useT()
  const runs = useAutomationRuns(collectionId, rule.id)
  return (
    <div className="flex flex-col gap-3" data-automation-runs>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="quiet" className="-ml-2.5" icon={<ArrowLeftIcon size={14} />} onClick={onBack}>
          {t('automation.back')}
        </Button>
        <span className="min-w-0 truncate text-sm font-medium text-ink">{rule.name}</span>
      </div>
      {runs.isLoading ? (
        <Spinner size={16} />
      ) : runs.isError ? (
        <p className="text-xs text-red-600">{(runs.error as Error).message}</p>
      ) : !runs.data?.length ? (
        <p className="py-6 text-center text-sm text-sub">{t('automation.noRuns')}</p>
      ) : (
        <ul className="nd-scroll -mx-2 max-h-[50vh]">
          {runs.data.map((r) => (
            <RunRow key={r.id} run={r} rule={rule} />
          ))}
        </ul>
      )}
    </div>
  )
}

export function AutomationsModal({
  open,
  onClose,
  wsId,
  collectionId,
  fields,
  members,
}: {
  open: boolean
  onClose: () => void
  wsId: string
  collectionId: string
  fields: CollectionField[]
  members?: MemberDTO[]
}) {
  const t = useT()
  const list = useAutomations(collectionId, open)
  const update = useUpdateAutomation(collectionId)
  const del = useDeleteAutomation(collectionId)
  // null: the list; 'new' / a rule: the editor; { runs }: a rule's run log
  const [screen, setScreen] = useState<null | 'new' | { edit: AutomationDTO } | { runs: AutomationDTO }>(null)
  const [error, setError] = useState<string | null>(null)
  const canEdit = !!list.data?.canEdit
  const rules = list.data?.automations ?? []

  const close = () => {
    setScreen(null)
    setError(null)
    onClose()
  }

  let body
  if (screen === 'new' || (screen && 'edit' in screen)) {
    body = (
      <AutomationEditor
        key={screen === 'new' ? 'new' : screen.edit.id}
        wsId={wsId}
        collectionId={collectionId}
        fields={fields}
        members={members}
        initial={screen === 'new' ? null : screen.edit}
        onDone={() => setScreen(null)}
        onDelete={
          screen === 'new'
            ? undefined
            : () =>
                void askConfirm(t('automation.deleteConfirm', { name: screen.edit.name })).then((ok) => {
                  if (!ok) return
                  setScreen(null)
                  del.mutate(screen.edit.id, { onError: (err) => setError((err as Error).message) })
                })
        }
      />
    )
  } else if (screen && 'runs' in screen) {
    body = <RunsPanel collectionId={collectionId} rule={screen.runs} onBack={() => setScreen(null)} />
  } else {
    body = (
      <div className="flex flex-col gap-3">
        {list.isLoading ? (
          <Spinner size={16} />
        ) : list.isError ? (
          <p className="text-sm text-red-600">{(list.error as Error).message}</p>
        ) : rules.length === 0 ? (
          <EmptyState
            icon={<RefreshIcon size={20} />}
            title={t('automation.empty')}
            hint={t('automation.intro')}
            action={
              canEdit && (
                <Button variant="primary" data-automation-new onClick={() => setScreen('new')}>
                  {t('automation.new')}
                </Button>
              )
            }
          />
        ) : (
          <>
            <p className="text-xs leading-relaxed text-sub">{t('automation.intro')}</p>
            <ul className="-mx-2">
              {rules.map((rule) => (
                <li key={rule.id} className="nd-row nd-row-press" data-automation-rule={rule.id}>
                  {/* the row opens the rule; whoever may not change it goes straight to what it did */}
                  <button
                    type="button"
                    className="nd-row-main"
                    onClick={() => setScreen(canEdit ? { edit: rule } : { runs: rule })}
                    title={rule.createdByName ? t('automation.author', { name: rule.createdByName }) : undefined}
                  >
                    <RowText
                      title={
                        <>
                          {rule.name}
                          {rule.autoDisabledAt && (
                            <span
                              className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-800 dark:bg-red-500/25 dark:text-red-100"
                              title={t('automation.autoDisabledHint', { n: AUTOMATION_DISABLE_AFTER })}
                              data-automation-auto-disabled
                            >
                              {t('automation.autoDisabled')}
                            </span>
                          )}
                        </>
                      }
                      sub={<span className="truncate">{[summary(rule, fields, t), rule.createdByName && t('automation.author', { name: rule.createdByName })].filter(Boolean).join(' · ')}</span>}
                    />
                  </button>
                  <span className="relative z-[1] flex shrink-0 items-center gap-2">
                    <IconButton label={t('automation.runs')} data-automation-open-runs onClick={() => setScreen({ runs: rule })}>
                      <HistoryIcon size={16} />
                    </IconButton>
                    <Switch
                      label={`${rule.name}: ${t('automation.enabled')}`}
                      checked={rule.enabled}
                      disabled={!canEdit || update.isPending}
                      onChange={(enabled) => update.mutate({ id: rule.id, patch: { enabled } }, { onError: (err) => setError((err as Error).message) })}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        )}
        {list.data && !canEdit && <p className="text-xs text-sub">{t('automation.readOnly')}</p>}
        {canEdit && rules.length > 0 && (
          <Button variant="primary" className="self-start" data-automation-new disabled={rules.length >= AUTOMATIONS_MAX_PER_COLLECTION} icon={<PlusIcon size={15} />} onClick={() => setScreen('new')}>
            {t('automation.new')}
          </Button>
        )}
      </div>
    )
  }

  return (
    <Modal open={open} onClose={close} title={t('automation.title')} size="md">
      <div data-automations-modal>{body}</div>
    </Modal>
  )
}
