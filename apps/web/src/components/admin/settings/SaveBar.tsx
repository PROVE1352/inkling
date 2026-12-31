import { useRef, useState, type FormEvent } from 'react'
import type { ServerSettingDTO, SettingEffectDTO } from '@inkling/shared'
import { ApiError, useMe } from '../../../api'
import { useT } from '../../../i18n'
import { Modal } from '../../Modal'
import { Button } from '../../ui/Button'
import { Field, Input } from '../../ui/Field'
import { errMsg } from '../adminParts'
import { Bar } from './parts'
import { clearDrafts, useDrafts, useSaveSettings, useSettingEffect, type Proof } from './store'
import { changeText, settingLabel, type Kinds } from './words'

const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : null)

/** What goes for good, and when: "Saving this deletes 3 pages, 1 workspace within the hour." Empty when nothing does. */
export function useGoes() {
  const t = useT()
  return (e: Partial<SettingEffectDTO> | undefined): string => {
    const what = [e?.trashPages && t('serverSettings.goPages', { count: e.trashPages }), e?.workspaces && t('serverSettings.goWorkspaces', { count: e.workspaces })].filter(Boolean).join(', ')
    return [what && t('serverSettings.wouldDelete', { what }), e?.versions && t('serverSettings.wouldPrune', { count: e.versions }), (what || e?.versions) && t('serverSettings.noWayBack')].filter(Boolean).join(' ')
  }
}

/**
 * Asks who it is when the server wants to know, and once more when something would be deleted. What is started does it
 * with what was given and throws what the server said.
 */
export function useAsk(title: string) {
  const t = useT()
  const goes = useGoes()
  const local = useMe().data?.origin === 'local'
  const [step, setStep] = useState<{ proof: Proof; password?: boolean; code?: boolean; effect?: SettingEffectDTO } | null>(null)
  const run = useRef<(proof: Proof) => Promise<unknown>>(async () => {})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const go = async (proof: Proof, now: typeof step) => {
    setBusy(true)
    setError(null)
    try {
      await run.current(proof)
      setStep(null)
    } catch (err) {
      const code = codeOf(err)
      if (code === 'PASSWORD_REQUIRED') setStep({ ...now, proof, password: true })
      else if (code === 'TOTP_REQUIRED') setStep({ ...now, proof, password: true, code: true })
      else if (code === 'SETTINGS_WOULD_DELETE' && err instanceof ApiError) {
        const { trashPages, workspaces, versions } = err.details as unknown as SettingEffectDTO
        setStep({ ...now, proof, effect: { trashPages, workspaces, versions } })
      } else {
        setError(errMsg(err, t('serverSettings.saveFailed')))
        // a wrong password is said where it is typed; anything else is over
        if (!(now?.password && (code === 'INVALID_PASSWORD' || code === 'INVALID_TOTP_CODE' || code === 'TOTP_CODE_REUSED'))) setStep(null)
      }
    } finally {
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (step) void go({ ...step.proof, ...(step.effect ? { agreed: step.effect } : {}) }, step)
  }
  const type = (part: Proof) => setStep((s) => s && { ...s, proof: { ...s.proof, ...part } })

  const dialog = (
    <Modal open={!!step} onClose={() => !busy && setStep(null)} title={title}>
      {step && (
        <form onSubmit={submit} className="flex flex-col gap-4">
          {step.effect && <p className="text-sm leading-6 text-red-600">{goes(step.effect)}</p>}
          {step.password && (
            <Field label={t('serverSettings.yourPassword')} error={step.code ? undefined : error}>
              <Input type="password" autoComplete="current-password" autoFocus={!step.code} value={step.proof.password ?? ''} onChange={(e) => type({ password: e.target.value })} />
            </Field>
          )}
          {step.code && (
            <Field label={t('serverSettings.yourCode')} error={error}>
              <Input inputMode="numeric" autoComplete="one-time-code" autoFocus value={step.proof.code ?? ''} onChange={(e) => type({ code: e.target.value })} />
            </Field>
          )}
          <div className="flex justify-end gap-1.5">
            <Button variant="quiet" onClick={() => setStep(null)}>{t('common.cancel')}</Button>
            <Button type="submit" variant={step.effect ? 'dangerFill' : 'primary'} busy={busy}>{step.effect ? t('serverSettings.deleteAndSave') : t('common.save')}</Button>
          </div>
        </form>
      )}
    </Modal>
  )
  /** `asks`: it is known that the password will be wanted. */
  const start = (what: (proof: Proof) => Promise<unknown>, asks: boolean, agreed?: SettingEffectDTO) => {
    run.current = what
    const proof: Proof = agreed ? { agreed } : {}
    setError(null)
    if (asks && local) setStep({ proof, password: true })
    else void go(proof, null)
  }
  return { start, dialog, busy, error: step ? null : error }
}

export function SaveBar({ settings }: { settings: ServerSettingDTO[] }) {
  const t = useT()
  const drafts = useDrafts()
  const names = Object.keys(drafts)
  const save = useSaveSettings()
  const effect = useSettingEffect()
  const ask = useAsk(t('serverSettings.saveTitle'))
  const gone = useGoes()(effect)
  const kinds: Kinds = new Map(settings.map((s) => [s.name, s]))
  const asks = settings.some((s) => s.confirm && drafts[s.name])
  const bad = names.some((n) => drafts[n].bad)
  // one change is named; of several, how many
  const only = names.length === 1 ? kinds.get(names[0]) && settings.find((s) => s.name === names[0]) : undefined
  const line = bad
    ? t('serverSettings.fixFirst')
    : ask.error ??
      // said here too: the row that says it may be scrolled away, and Save agrees to it
      (gone ? gone : asks ? t('serverSettings.willAsk') : only ? `${settingLabel(only.name)}: ${changeText({ name: only.name, before: only.value, after: drafts[only.name].value }, kinds)}` : null)
  if (!names.length) return ask.dialog
  return (
    <>
      <Bar>
        <p className="min-w-0 flex-1 text-sm leading-5 text-ink" role="status">
          {t('serverSettings.unsaved', { count: names.length })}
          {line && <span className={`block text-xs leading-5 ${ask.error || bad || gone ? 'text-red-600' : 'truncate text-sub'}`}>{line}</span>}
        </p>
        <div className="flex gap-1.5">
          <Button variant="quiet" disabled={ask.busy} onClick={clearDrafts}>{t('common.cancel')}</Button>
          <Button variant="primary" busy={ask.busy} disabled={bad} onClick={() => ask.start(save.mutateAsync, asks, effect)}>{t('common.save')}</Button>
        </div>
      </Bar>
      {ask.dialog}
    </>
  )
}
