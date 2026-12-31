import { useEffect, useState } from 'react'
import { AUTO_ACCEPT_MODES, DEFAULT_AUTO_ACCEPT_RULES, type AutoAcceptMode, type AutoAcceptRules } from '@inkling/shared'
import { useT, type TKey } from '../i18n'
import { Button } from './ui/Button'
import { Field, Input } from './ui/Field'

// Auto-accept rules (docs/adr/1545-*): which agent edits are accepted without a person. Used by the
// workspace default (Workspace settings › Connected agents) and by an "auto" lock node (lock dialog).
// The rule "the section is unchanged since the agent read it" always applies and is not a setting.

const MODE_LABEL: Record<AutoAcceptMode, TKey> = {
  append: 'agentPolicy.mode.append',
  insert_after: 'agentPolicy.mode.insert_after',
  prepend: 'agentPolicy.mode.prepend',
  replace: 'agentPolicy.mode.replace',
  delete: 'agentPolicy.mode.delete',
}

export function AgentRulesEditor({
  rules,
  connections,
  disabled,
  saving,
  onSave,
}: {
  rules: AutoAcceptRules | undefined
  /** Connections that may be listed ('grant:<id>' → label); empty when the caller cannot see them. */
  connections: { key: string; label: string }[]
  disabled: boolean
  saving: boolean
  onSave: (rules: AutoAcceptRules) => void
}) {
  const t = useT()
  const [draft, setDraft] = useState<AutoAcceptRules>(rules ?? DEFAULT_AUTO_ACCEPT_RULES)
  useEffect(() => {
    if (rules) setDraft(rules)
  }, [rules])
  const num = (v: string): number | null => {
    const n = Number.parseInt(v, 10)
    return Number.isFinite(n) && n > 0 ? n : null
  }
  const toggle = <T,>(list: T[], v: T, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v))
  const dirty = JSON.stringify(draft) !== JSON.stringify(rules ?? DEFAULT_AUTO_ACCEPT_RULES)

  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="agent-rules-editor">
      <p className="text-xs leading-relaxed text-sub">{t('agentPolicy.alwaysRule')}</p>
      <fieldset className="flex flex-col" disabled={disabled}>
        <legend className="mb-1 text-xs font-medium text-sub">{t('agentPolicy.modes')}</legend>
        <div className="flex flex-wrap gap-x-5">
          {AUTO_ACCEPT_MODES.map((m) => (
            <label key={m} className="flex min-h-8 items-center gap-2 text-ink pointer-coarse:min-h-11">
              <input
                type="checkbox"
                checked={draft.modes.includes(m)}
                onChange={(e) => setDraft({ ...draft, modes: toggle(draft.modes, m, e.target.checked) })}
              />
              {t(MODE_LABEL[m])}
              {(m === 'replace' || m === 'delete') && <span className="text-sub">({t('agentPolicy.optional')})</span>}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col" disabled={disabled}>
        <legend className="mb-1 text-xs font-medium text-sub">{t('agentPolicy.connections')}</legend>
        <p className="text-xs leading-relaxed text-sub">{t('agentPolicy.connectionsHint')}</p>
        {connections.length > 0 && (
          <div className="flex flex-col">
            {connections.map((c) => (
              <label key={c.key} className="flex min-h-8 min-w-0 items-center gap-2 text-ink pointer-coarse:min-h-11">
                <input
                  type="checkbox"
                  checked={draft.connections.includes(c.key)}
                  onChange={(e) => setDraft({ ...draft, connections: toggle(draft.connections, c.key, e.target.checked) })}
                />
                <span className="truncate">{c.label}</span>
              </label>
            ))}
          </div>
        )}
        {draft.connections.length > 0 && connections.length === 0 && (
          <p className="text-xs leading-relaxed text-sub">{t('agentPolicy.connectionsCount', { count: draft.connections.length })}</p>
        )}
      </fieldset>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label={t('agentPolicy.maxLines')}>
          <Input
            type="number"
            min={1}
            disabled={disabled}
            value={draft.maxLines ?? ''}
            placeholder={t('agentPolicy.noLimit')}
            onChange={(e) => setDraft({ ...draft, maxLines: num(e.target.value) })}
          />
        </Field>
        <Field label={t('agentPolicy.maxChars')}>
          <Input
            type="number"
            min={1}
            disabled={disabled}
            value={draft.maxChars ?? ''}
            placeholder={t('agentPolicy.noLimit')}
            onChange={(e) => setDraft({ ...draft, maxChars: num(e.target.value) })}
          />
        </Field>
        <Field label={t('agentPolicy.grace')}>
          <Input
            type="number"
            min={0}
            disabled={disabled}
            value={draft.graceMinutes}
            onChange={(e) => setDraft({ ...draft, graceMinutes: Math.max(0, num(e.target.value) ?? 0) })}
          />
        </Field>
      </div>
      <p className="text-xs leading-relaxed text-sub">{draft.graceMinutes > 0 ? t('agentPolicy.graceOn', { minutes: draft.graceMinutes }) : t('agentPolicy.graceOff')}</p>
      {!disabled && (
        <div className="flex items-center justify-end gap-2">
          <Button variant="primary" busy={saving} disabled={!dirty} onClick={() => onSave(draft)}>
            {t('agentPolicy.saveRules')}
          </Button>
        </div>
      )}
    </div>
  )
}
