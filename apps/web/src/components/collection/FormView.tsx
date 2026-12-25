/**
 * Form view (docs/adr/1820-*, 1821-*): members fill it to add a row; editors choose the questions
 * (order, required, help text) and owners/admins turn on a public link. The public page
 * (pages/PublicForm.tsx) renders the same FormFill with the questions the server hands visitors.
 */
import { useState } from 'react'
import { FeatureOn } from '../quota/FeatureOn'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  defaultFormSettings,
  FORM_FIELD_TYPES,
  FORM_TITLE_FIELD,
  formPastDeadline,
  formSubmissionProps,
  PUBLIC_FORM_FIELD_TYPES,
} from '@inkling/shared'
import type { CollectionField, CollectionViewDTO, FormLinkDTO, FormProblem, FormSettings, MemberDTO, ViewConfig } from '@inkling/shared'
import { api } from '../../api'
import { intlLocale, useT } from '../../i18n'
import { copyText } from '../../lib/clipboard'
import { addableQuestions, deadlineIso, deadlineParts, deadlineText, memberQuestions, moveQuestion } from '../../lib/forms'
import type { FormQuestion } from '../../lib/forms'
import { useCreateRow } from '../../lib/rowTemplatesApi'
import { toast } from '../../lib/toast'
import { useIsGuest } from '../../lib/useGuest'
import { useCollectionReadOnly, useCollectionSetupLocked } from './readOnlyContext'
import { ArrowUpIcon, ArrowDownIcon } from '../Icons'

const INPUT =
  'w-full rounded border border-line bg-app px-2 py-1.5 text-sm text-ink outline-none focus-visible:border-accent'

/** Public form address on this origin. */
export function publicFormUrl(token: string): string {
  return `${location.origin}/f/${token}`
}

// ---------------------------------------------------------------------------
// filling a form (members and visitors)
// ---------------------------------------------------------------------------

export function FormFill({
  title,
  description,
  questions,
  members,
  submitLabel,
  successMessage,
  closesAt,
  honeypot,
  closedNote,
  check,
  onSubmit,
}: {
  title: string
  description: string
  questions: FormQuestion[]
  members?: MemberDTO[]
  submitLabel?: string | null
  successMessage?: string | null
  /** public forms: when it stops taking answers */
  closesAt?: string | null
  /** name of a hidden field people leave empty (public forms) */
  honeypot?: string
  /** in place of the button, for someone who sees the form but may not answer it */
  closedNote?: string
  check: (values: Record<string, unknown>) => Record<string, FormProblem>
  onSubmit: (values: Record<string, unknown>, honeypotValue: string) => Promise<void>
}) {
  const t = useT()
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [problems, setProblems] = useState<Record<string, FormProblem>>({})
  const [trap, setTrap] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  const set = (key: string, v: unknown) => {
    setValues((x) => ({ ...x, [key]: v }))
    if (problems[key]) setProblems(({ [key]: _gone, ...rest }) => rest)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (closedNote) return
    const found = check(values)
    setProblems(found)
    if (Object.keys(found).length) return
    setSending(true)
    setFailure(null)
    try {
      await onSubmit(values, trap)
      setSent(true)
      setValues({})
    } catch (err) {
      const e2 = err as { status?: number; details?: { fields?: Record<string, FormProblem> } }
      if (e2.details?.fields) setProblems(e2.details.fields)
      setFailure(e2.status === 410 ? t('form.closedMeanwhile') : e2.status === 429 ? t('form.tooMany') : t('form.sendFailed'))
    } finally {
      setSending(false)
    }
  }

  if (sent) {
    return (
      <div className="mx-auto max-w-xl rounded-lg border border-line p-6 text-center">
        <p className="whitespace-pre-wrap text-sm text-ink">{successMessage || t('form.sent')}</p>
        <button
          type="button"
          onClick={() => setSent(false)}
          className="mt-4 rounded-md px-3 py-1.5 text-sm text-accent hover:bg-hover"
        >
          {t('form.sendAnother')}
        </button>
      </div>
    )
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="mx-auto flex max-w-xl flex-col gap-4 rounded-lg border border-line p-5" noValidate>
      <div>
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        {description && <p className="mt-1 whitespace-pre-wrap text-sm text-sub">{description}</p>}
        {closesAt && <p className="mt-1 text-sm text-sub">{t('form.openUntil', { date: deadlineText(closesAt, intlLocale()) })}</p>}
      </div>
      {questions.length === 0 && <p className="text-sm text-sub">{t('form.noQuestions')}</p>}
      {questions.map((q) => (
        <div key={q.key} className="flex flex-col gap-1">
          <label htmlFor={`fq-${q.key}`} className="text-sm font-medium text-ink">
            {q.name}
            {q.required && <span className="ml-0.5 text-red-600">*</span>}
          </label>
          {q.description && <p className="whitespace-pre-wrap text-xs text-sub">{q.description}</p>}
          <QuestionInput q={q} value={values[q.key]} members={members} onChange={(v) => set(q.key, v)} />
          {problems[q.key] && (
            <p className="text-xs text-red-600">{problems[q.key] === 'required' ? t('form.problem.required') : t('form.problem.invalid')}</p>
          )}
        </div>
      ))}
      {honeypot && (
        // Off-screen, not focusable, no autofill: people never fill it (docs/adr/1822-*).
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label>
            {t('form.honeypot')}
            <input type="text" name={honeypot} tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} />
          </label>
        </div>
      )}
      {failure && <p className="text-sm text-red-600">{failure}</p>}
      {closedNote ? (
        <p className="text-sm text-sub">{closedNote}</p>
      ) : (
        <div>
          <button
            type="submit"
            disabled={sending || questions.length === 0}
            className="rounded-md bg-accent px-4 py-1.5 text-sm text-white hover:opacity-90 disabled:opacity-60"
          >
            {sending ? t('form.sending') : submitLabel || t('form.submit')}
          </button>
        </div>
      )}
    </form>
  )
}

function QuestionInput({
  q,
  value,
  members,
  onChange,
}: {
  q: FormQuestion
  value: unknown
  members?: MemberDTO[]
  onChange: (v: unknown) => void
}) {
  const t = useT()
  const id = `fq-${q.key}`
  const str = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  switch (q.type) {
    case 'text':
      return <textarea id={id} value={str} onChange={(e) => onChange(e.target.value)} rows={3} maxLength={5000} className={INPUT} />
    case 'number':
      return <input id={id} type="number" inputMode="decimal" value={str} onChange={(e) => onChange(e.target.value)} className={INPUT} />
    case 'date':
      return <input id={id} type="date" value={str} onChange={(e) => onChange(e.target.value)} className={INPUT} />
    case 'url':
      return <input id={id} type="url" value={str} onChange={(e) => onChange(e.target.value)} maxLength={2000} className={INPUT} />
    case 'email':
      return <input id={id} type="email" autoComplete="email" value={str} onChange={(e) => onChange(e.target.value)} maxLength={2000} className={INPUT} />
    case 'phone':
      return <input id={id} type="tel" autoComplete="tel" value={str} onChange={(e) => onChange(e.target.value)} maxLength={2000} className={INPUT} />
    case 'checkbox':
      return (
        <label className="flex items-center gap-2 text-sm text-ink">
          <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          {t('form.yes')}
        </label>
      )
    case 'select':
      return (
        <select id={id} value={str} onChange={(e) => onChange(e.target.value)} className={INPUT}>
          <option value="">{t('form.choose')}</option>
          {(q.options ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )
    case 'multiSelect': {
      const list = Array.isArray(value) ? (value as string[]) : []
      return (
        <div id={id} className="flex flex-wrap gap-x-4 gap-y-1">
          {(q.options ?? []).map((o) => (
            <label key={o.id} className="flex items-center gap-1.5 text-sm text-ink">
              <input
                type="checkbox"
                checked={list.includes(o.id)}
                onChange={(e) => onChange(e.target.checked ? [...list, o.id] : list.filter((x) => x !== o.id))}
              />
              {o.name}
            </label>
          ))}
        </div>
      )
    }
    case 'person':
      return (
        <select id={id} value={str} onChange={(e) => onChange(e.target.value)} className={INPUT}>
          <option value="">{t('form.choose')}</option>
          {(members ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      )
    default:
      return <input id={id} type="text" value={str} onChange={(e) => onChange(e.target.value)} maxLength={300} className={INPUT} />
  }
}

// ---------------------------------------------------------------------------
// the view: fill, or edit the questions
// ---------------------------------------------------------------------------

export function FormView({
  view,
  fields,
  members,
  wsId,
  pageId,
  onUpdateConfig,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  members?: MemberDTO[]
  wsId: string
  pageId: string
  onUpdateConfig: (config: ViewConfig) => void
}) {
  const t = useT()
  const readOnly = useCollectionReadOnly()
  const locked = useCollectionSetupLocked()
  const guest = useIsGuest(wsId)
  const [editing, setEditing] = useState(false)
  const createRow = useCreateRow(wsId, pageId)
  const saved: FormSettings = view.config.form ?? defaultFormSettings(fields)
  // a page guest does not assign people (docs/adr/2146-*): as on a public form, those questions are left out
  const settings = guest ? { ...saved, fields: saved.fields.filter((q) => fields.find((f) => f.id === q.fieldId)?.type !== 'person') } : saved
  const titleName = t('table.title')
  const questions = memberQuestions(settings, fields, titleName)

  const onSubmit = async (values: Record<string, unknown>) => {
    const conv = formSubmissionProps(settings, fields, values, { public: false })
    await createRow.mutateAsync({ template: null, title: conv.title, props: conv.props })
  }

  return (
    <div className="flex flex-col gap-3 py-3">
      {!locked && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="rounded-md px-2.5 py-1 text-sm text-sub hover:bg-hover hover:text-ink"
          >
            {editing ? t('form.preview') : t('form.edit')}
          </button>
        </div>
      )}
      {editing && !locked ? (
        <FormEditor
          view={view}
          settings={settings}
          fields={fields}
          titleName={titleName}
          onChange={(form) => onUpdateConfig({ ...view.config, form })}
        />
      ) : (
        <FormFill
          key={view.id}
          title={settings.title?.trim() || view.name}
          description={settings.description ?? ''}
          questions={questions}
          members={members}
          submitLabel={settings.submitLabel}
          successMessage={settings.successMessage}
          closedNote={readOnly ? t('form.noAnswerRight') : undefined}
          check={(v) => formSubmissionProps(settings, fields, v, { public: false }).problems}
          onSubmit={onSubmit}
        />
      )}
    </div>
  )
}

function FormEditor({
  view,
  settings,
  fields,
  titleName,
  onChange,
}: {
  view: CollectionViewDTO
  settings: FormSettings
  fields: CollectionField[]
  titleName: string
  onChange: (s: FormSettings) => void
}) {
  const t = useT()
  const byId = new Map(fields.map((f) => [f.id, f]))
  const addable = addableQuestions(settings, fields, (type) => FORM_FIELD_TYPES.has(type))
  const nameOf = (id: string) => (id === FORM_TITLE_FIELD ? titleName : byId.get(id)?.name ?? id)
  const patchQ = (i: number, p: Partial<FormSettings['fields'][number]>) =>
    onChange({ ...settings, fields: settings.fields.map((q, j) => (j === i ? { ...q, ...p } : q)) })
  // Text inputs save on blur, so typing does not send a view update per key.
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3 rounded-lg border border-line p-4">
      <label className="flex flex-col gap-1 text-xs text-sub">
        {t('form.formTitle')}
        <input key={`t-${view.id}`} defaultValue={settings.title ?? ''} placeholder={view.name} maxLength={200} onBlur={(e) => onChange({ ...settings, title: e.target.value })} className={INPUT} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-sub">
        {t('form.formDescription')}
        <textarea key={`d-${view.id}`} defaultValue={settings.description ?? ''} rows={2} maxLength={2000} onBlur={(e) => onChange({ ...settings, description: e.target.value })} className={INPUT} />
      </label>
      <div className="text-xs font-medium text-sub">{t('form.questions')}</div>
      <ul className="flex flex-col gap-2">
        {settings.fields.map((q, i) => {
          const f = byId.get(q.fieldId)
          const notPublic = f && !PUBLIC_FORM_FIELD_TYPES.has(f.type)
          return (
            <li key={q.fieldId} className="rounded-md border border-line p-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm text-ink">
                  {nameOf(q.fieldId)}
                  {notPublic && <span className="ml-1 text-xs text-sub">({t('form.publicNote')})</span>}
                </span>
                <label className="flex items-center gap-1 text-xs text-sub">
                  <input type="checkbox" checked={!!q.required} onChange={(e) => patchQ(i, { required: e.target.checked })} />
                  {t('form.required')}
                </label>
                <button type="button" aria-label={t('form.moveUp')} onClick={() => onChange(moveQuestion(settings, i, -1))} className="rounded p-1 text-sub hover:bg-hover hover:text-ink"><ArrowUpIcon size={13} /></button>
                <button type="button" aria-label={t('form.moveDown')} onClick={() => onChange(moveQuestion(settings, i, 1))} className="rounded p-1 text-sub hover:bg-hover hover:text-ink"><ArrowDownIcon size={13} /></button>
                <button
                  type="button"
                  onClick={() => onChange({ ...settings, fields: settings.fields.filter((_, j) => j !== i) })}
                  className="rounded px-1 text-xs text-sub hover:bg-hover hover:text-red-600"
                >
                  {t('form.remove')}
                </button>
              </div>
              <input
                key={`h-${view.id}-${q.fieldId}`}
                defaultValue={q.description ?? ''}
                placeholder={t('form.helpText')}
                maxLength={500}
                onBlur={(e) => patchQ(i, { description: e.target.value || undefined })}
                className={`${INPUT} mt-1.5 text-xs`}
              />
            </li>
          )
        })}
      </ul>
      {addable.length > 0 && (
        <select
          value=""
          onChange={(e) => e.target.value && onChange({ ...settings, fields: [...settings.fields, { fieldId: e.target.value }] })}
          className={INPUT}
        >
          <option value="">{t('form.addQuestion')}</option>
          {addable.map((id) => (
            <option key={id} value={id}>
              {nameOf(id)}
            </option>
          ))}
        </select>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-sub">
          {t('form.submitLabel')}
          <input key={`s-${view.id}`} defaultValue={settings.submitLabel ?? ''} placeholder={t('form.submit')} maxLength={60} onBlur={(e) => onChange({ ...settings, submitLabel: e.target.value })} className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-sub">
          {t('form.successMessage')}
          <input key={`m-${view.id}`} defaultValue={settings.successMessage ?? ''} placeholder={t('form.sent')} maxLength={500} onBlur={(e) => onChange({ ...settings, successMessage: e.target.value })} className={INPUT} />
        </label>
      </div>
      {/* the public form link is off on this server (DISABLED_FEATURES=public-forms, docs/adr/2507-*) */}
      <FeatureOn name="public-forms">
        <FormLinkPanel viewId={view.id} closesAt={settings.closesAt} onClosesAt={(closesAt) => onChange({ ...settings, closesAt })} />
      </FeatureOn>
    </div>
  )
}

function FormLinkPanel({ viewId, closesAt, onClosesAt }: { viewId: string; closesAt?: string; onClosesAt: (iso: string | undefined) => void }) {
  const t = useT()
  const qc = useQueryClient()
  const key = ['form-link', viewId]
  const status = useQuery({ queryKey: key, queryFn: () => api<FormLinkDTO>(`/api/collection-views/${viewId}/form-link`) })
  const [busy, setBusy] = useState(false)
  const run = async (method: 'POST' | 'DELETE') => {
    setBusy(true)
    try {
      const r = await api<FormLinkDTO>(`/api/collection-views/${viewId}/form-link`, { method, body: '{}' })
      qc.setQueryData(key, r)
    } catch (e) {
      toast({ message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const d = status.data
  const token = d?.shared ? d.token : null
  const past = formPastDeadline({ closesAt })
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line p-3">
      <div className="text-xs font-medium text-sub">{t('form.publicLink')}</div>
      <p className="text-xs text-sub">{!token ? t('form.publicOff') : past ? t('form.publicPast') : t('form.publicOn')}</p>
      {token ? (
        <div className="flex flex-wrap items-center gap-2">
          <input readOnly value={publicFormUrl(token)} className={`${INPUT} min-w-0 flex-1 text-xs`} onFocus={(e) => e.target.select()} />
          <button
            type="button"
            onClick={() => void copyText(publicFormUrl(token)).then((ok) => ok && toast({ message: t('form.copied') }))}
            className="rounded-md px-2.5 py-1 text-sm text-accent hover:bg-hover"
          >
            {t('form.copyLink')}
          </button>
          <button type="button" disabled={busy} onClick={() => void run('DELETE')} className="rounded-md px-2.5 py-1 text-sm text-sub hover:bg-hover hover:text-red-600">
            {t('form.unpublish')}
          </button>
        </div>
      ) : d?.canPublish ? (
        <div>
          <button type="button" disabled={busy} onClick={() => void run('POST')} className="rounded-md bg-accent px-3 py-1 text-sm text-white hover:opacity-90 disabled:opacity-60">
            {t('form.publish')}
          </button>
        </div>
      ) : (
        <p className="text-xs text-sub">{t('form.onlyManagers')}</p>
      )}
      {/* Opening it longer is publishing it: owners and admins only while the link is on (docs/adr/2811-*). */}
      <DeadlineField key={viewId} value={closesAt} locked={!!token && !!closesAt && !d?.canPublish} onChange={onClosesAt} />
      <p className="text-xs text-sub">{t('form.publicNote')}</p>
    </div>
  )
}

/** "Take answers until": a date and a time in the editor's time zone; no date = until it is turned off. */
function DeadlineField({ value, locked, onChange }: { value?: string; locked: boolean; onChange: (iso: string | undefined) => void }) {
  const t = useT()
  const [parts, setParts] = useState(() => deadlineParts(value))
  // changed elsewhere, or a refused save was taken back; a date being typed here stays as it is
  const [shown, setShown] = useState(value)
  if (value !== shown) {
    setShown(value)
    if ((deadlineIso(parts.date, parts.time) ?? undefined) !== value) setParts(deadlineParts(value))
  }
  const set = (next: { date: string; time: string }) => {
    setParts(next)
    const iso = deadlineIso(next.date, next.time)
    if (iso && iso !== value) onChange(iso)
  }
  const box = 'rounded border border-line bg-app px-2 py-1.5 text-sm text-ink outline-none focus-visible:border-accent disabled:opacity-60'
  return (
    <fieldset disabled={locked} className="flex flex-col gap-1" data-testid="form-deadline">
      <legend className="mb-1 text-xs text-sub">{t('form.deadline')}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <input type="date" aria-label={t('form.deadlineDate')} value={parts.date} onChange={(e) => set({ ...parts, date: e.target.value })} className={box} />
        {parts.date && (
          <>
            <input type="time" aria-label={t('form.deadlineTime')} value={parts.time} onChange={(e) => set({ ...parts, time: e.target.value })} className={box} />
            {!locked && (
              <button
                type="button"
                onClick={() => {
                  setParts(deadlineParts(undefined))
                  if (value) onChange(undefined)
                }}
                className="rounded-md px-2.5 py-1.5 text-sm text-sub hover:bg-hover hover:text-ink"
              >
                {t('form.deadlineClear')}
              </button>
            )}
          </>
        )}
      </div>
      <p className="text-xs text-sub">{locked ? t('form.deadlineManagers') : value ? t('form.deadlineSet', { date: deadlineText(value, intlLocale()) }) : t('form.deadlineNone')}</p>
    </fieldset>
  )
}
