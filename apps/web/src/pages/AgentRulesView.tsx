import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { RULE_KNOWN_LOADS, RULE_MAX_CHARS } from '@inkling/shared'
import type { AgentRuleDTO, AgentRulesDTO, DecideRuleInput, RuleCandidateDTO, RuleReach, RuleScopeDTO } from '@inkling/shared'
import { CheckIcon, FileTextIcon, HistoryIcon, LockIcon, UsersIcon, WarningIcon } from '../components/Icons'
import type { MenuEntry } from '../components/MenuList'
import { RowMenu } from '../components/RowMenu'
import { Spinner } from '../components/Spinner'
import { Button } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { SelectInput } from '../components/ui/Field'
import { Group } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Switch } from '../components/ui/Switch'
import { fmtDate, useT } from '../i18n'
import { relativeTime } from '../lib/time'
import { useAgentRules, useDecideRule, useUpdateRule } from '../teamAgentsApi'

// What agents learned from corrections (docs/adr/3225-*, 3226-*), on Team agents: sentences they propose, for a person to approve, and the approved
// ones with where they hold. No score and no verdict: how often a rule was given to an AI is known, whether the AI followed it is not.

const AMBER = 'text-amber-700 dark:text-amber-400'
const day = (iso: string) => fmtDate(iso, { month: 'long', day: 'numeric' })

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-xs leading-5">
      <dt className="w-16 shrink-0 text-sub">{name}</dt>
      <dd className="min-w-0 flex-1 break-words text-ink">{children}</dd>
    </div>
  )
}

const useScopeName = () => {
  const t = useT()
  return (s: RuleScopeDTO) => (s.pageId === null ? t('agentRules.everywhere') : t('agentRules.under', { title: s.title || t('common.untitled') }))
}

/** Whose AIs are not given the rule, because of its goal or of the page it holds for; the stricter of the two. */
function useReach() {
  const t = useT()
  return (goal: RuleReach | undefined, scope: RuleReach | undefined): string | null =>
    goal === 'nobody' ? t('agentRules.goalHidden') : scope === 'nobody' ? t('agentRules.scopeHidden') : goal ? t('agentRules.limited') : scope ? t('agentRules.scopeLimited') : null
}

/** The places a rule can hold for, the narrowest first. */
function useScopeItems() {
  const t = useT()
  const nameOf = useScopeName()
  return (scopes: RuleScopeDTO[], current: string | null, onSelect: (pageId: string | null) => void): MenuEntry[] =>
    scopes.map((s) => ({
      id: s.pageId ?? 'all',
      label: nameOf(s),
      icon: s.pageId ? <FileTextIcon size={16} /> : <UsersIcon size={16} />,
      checked: s.pageId === current,
      state: t('agentRules.current'),
      onSelect: () => onSelect(s.pageId),
    }))
}

function Candidate({ wsId, c, rules, canDecide }: { wsId: string; c: RuleCandidateDTO; rules: AgentRuleDTO[]; canDecide: boolean }) {
  const t = useT()
  const nameOf = useScopeName()
  const scopeItems = useScopeItems()
  const decide = useDecideRule(wsId)
  const [chosen, setScope] = useState(c.scopes[0].pageId)
  // a place that is gone since: the narrowest there is
  const place = c.scopes.find((x) => x.pageId === chosen) ?? c.scopes[0]
  const scope = place.pageId
  const reach = useReach()(c.reach, place.reach)
  const [text, setText] = useState<string | null>(null)
  const [same, setSame] = useState(false)
  const send = (d: Omit<DecideRuleInput, 'suggestionId' | 'item'>) => decide.mutate({ suggestionId: c.suggestionId, item: c.item, ...d })
  const approve = () => send({ decision: 'approve', scopePageId: scope, ...(text !== null ? { text: text.trim() } : {}) })
  return (
    <li className="nd-panel p-3.5!" data-testid="rule-candidate">
      {text === null ? (
        <p className="break-words text-[0.9375rem] font-medium leading-6 text-ink">{c.text}</p>
      ) : (
        <textarea
          autoFocus
          rows={2}
          value={text}
          maxLength={RULE_MAX_CHARS}
          aria-label={t('agentRules.text')}
          onChange={(e) => setText(e.target.value)}
          className="nd-field h-auto! w-full resize-y py-2 text-[0.9375rem] leading-6"
          data-testid="rule-text"
        />
      )}
      <dl className="mt-2 flex flex-col gap-1">
        {c.said && (
          <Fact name={t('agentRules.said')}>
            “{c.said}” <span className="text-sub">{t('agentRules.saidByAi')}</span>
          </Fact>
        )}
        <Fact name={t('agentRules.from')}>
          {[c.person ? t('agentRules.ofPerson', { person: c.person, client: c.client }) : c.client, null, relativeTime(c.at)].map((x, i) =>
            i === 1 ? (
              c.goal && (
                <span key="goal">
                  {' · '}
                  {t('agentRules.goal')}{' '}
                  <Link to={`/w/${wsId}/p/${c.goal.id}`} className="hover:underline">
                    {c.goal.title || t('common.untitled')}
                  </Link>
                </span>
              )
            ) : (
              <span key={i}>{i ? ` · ${x}` : x}</span>
            ),
          )}
        </Fact>
        <div className="flex items-center gap-3 text-xs leading-5">
          <dt className="w-16 shrink-0 text-sub">{t('agentRules.scope')}</dt>
          <dd className="min-w-0 flex-1">
            {canDecide && c.scopes.length > 1 ? (
              <span className="-ml-[0.6875rem] inline-flex max-w-full">
                <RowMenu label={t('agentRules.scopeOf', { rule: c.text })} testId="rule-scope" groups={[scopeItems(c.scopes, scope, setScope)]}>
                  <span className="truncate text-xs font-normal text-ink">{nameOf(place)}</span>
                </RowMenu>
              </span>
            ) : (
              nameOf(c.scopes[0])
            )}
          </dd>
        </div>
        {reach && (
          <Fact name={t('agentRules.who')}>
            <LockIcon size={12} className="mr-1 inline-block align-[-1px]" />
            {reach}
          </Fact>
        )}
      </dl>
      {c.suspicious && (
        <p className={`mt-2 flex items-start gap-1 text-xs leading-5 ${AMBER}`}>
          <WarningIcon size={12} className="mt-1 shrink-0" />
          {t('agentRules.suspicious')}
        </p>
      )}
      {canDecide && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {text === null ? (
            <>
              <Button size="sm" onClick={() => setText(c.text)} data-testid="rule-edit">
                {t('agentRules.editApprove')}
              </Button>
              <Button size="sm" variant="quiet" busy={decide.isPending} onClick={approve} data-testid="rule-approve">
                {t('agentRules.approve')}
              </Button>
              <Button size="sm" variant="quiet" disabled={decide.isPending} onClick={() => send({ decision: 'drop' })} data-testid="rule-drop">
                {t('agentRules.drop')}
              </Button>
              {rules.length > 0 && (
                <Button size="sm" variant="quiet" aria-expanded={same} onClick={() => setSame((v) => !v)} data-testid="rule-same">
                  {t('agentRules.same')}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button size="sm" busy={decide.isPending} disabled={!text.trim()} onClick={approve} data-testid="rule-approve">
                {t('agentRules.approve')}
              </Button>
              <Button size="sm" variant="quiet" onClick={() => setText(null)}>
                {t('common.cancel')}
              </Button>
            </>
          )}
          {same && text === null && (
            <SelectInput value="" aria-label={t('agentRules.sameAs')} onChange={(e) => e.target.value && send({ decision: 'same', ruleId: e.target.value })} className="w-full text-xs!" data-testid="rule-same-as">
              <option value="">{t('agentRules.sameAs')}</option>
              {rules.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.text}
                </option>
              ))}
            </SelectInput>
          )}
        </div>
      )}
    </li>
  )
}

function Rule({ wsId, r, canDecide }: { wsId: string; r: AgentRuleDTO; canDecide: boolean }) {
  const t = useT()
  const nameOf = useScopeName()
  const scopeItems = useScopeItems()
  const update = useUpdateRule(wsId)
  const reach = useReach()(r.reach, r.scope.reach)
  const known = r.loads >= RULE_KNOWN_LOADS || r.repeats > 0
  const sub = [
    nameOf(r.scope),
    r.approvedBy ? t('agentRules.approvedBy', { name: r.approvedBy, date: day(r.approvedAt) }) : t('agentRules.approvedOn', { date: day(r.approvedAt) }),
    r.offAt && t('agentRules.offSince', { date: day(r.offAt) }),
    r.goal && `${t('agentRules.goal')} ${r.goal.title || t('common.untitled')}`,
  ].filter(Boolean)
  return (
    <li className="nd-row items-start! py-2!" data-testid="agent-rule" data-on={r.on}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`break-words ${r.on ? 'text-ink' : 'text-sub'}`}>{r.text}</span>
        <span className="text-xs leading-5 text-sub">{sub.join(' · ')}</span>
        <span className="text-xs leading-5 tabular-nums text-sub">
          {t('agentRules.loads', { count: r.loads })} · {known ? t('agentRules.repeats', { count: r.repeats }) : t('agentRules.unknown')}
        </span>
        {reach && (
          <span className="flex items-start gap-1 text-xs leading-5 text-sub" data-testid="rule-reach">
            <LockIcon size={12} className="mt-1 shrink-0" />
            {reach}
          </span>
        )}
        {r.check && (
          <span className={`flex flex-wrap items-center gap-x-2 text-xs leading-5 ${AMBER}`} data-testid="rule-check">
            <span className="inline-flex items-center gap-1">
              <WarningIcon size={12} className="shrink-0" />
              {t('agentRules.check')}
            </span>
            {canDecide && (
              <Button size="sm" variant="quiet" icon={<CheckIcon size={14} />} busy={update.isPending} onClick={() => update.mutate({ id: r.id, checked: true })}>
                {t('agentRules.checked')}
              </Button>
            )}
          </span>
        )}
      </span>
      {canDecide && r.scopes.length > 1 && (
        <RowMenu
          label={t('agentRules.scopeOf', { rule: r.text })}
          disabled={update.isPending}
          testId="rule-menu"
          groups={[scopeItems(r.scopes, r.scope.pageId, (scopePageId) => update.mutate({ id: r.id, scopePageId }))]}
        />
      )}
      <Switch checked={r.on} disabled={!canDecide || update.isPending} onChange={(on) => update.mutate({ id: r.id, on })} label={r.text} />
    </li>
  )
}

function Lists({ wsId, d }: { wsId: string; d: AgentRulesDTO }) {
  const t = useT()
  const nearlyFull = d.size.lines > d.limits.lines * 0.8 || d.size.bytes > d.limits.bytes * 0.8
  return (
    <>
      <section data-testid="rule-candidates">
        <div className="nd-label mb-0.5">
          <h2 className="flex items-center gap-1.5">
            {t('agentRules.candidates')}
            <span className="font-normal tabular-nums">{d.candidates.length + d.more}</span>
          </h2>
        </div>
        {d.candidates.length === 0 ? (
          <div className="nd-panel">
            <EmptyState icon={<HistoryIcon size={20} />} title={t('agentRules.none')} hint={t(d.hasPage ? 'agentRules.noneHint' : 'agentRules.noPage')} />
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {d.candidates.map((c) => (
              <Candidate key={`${c.suggestionId}:${c.item}`} wsId={wsId} c={c} rules={d.rules} canDecide={d.canDecide} />
            ))}
          </ul>
        )}
        {d.more > 0 && (
          <p className="mt-2 px-2 text-xs leading-relaxed text-sub" data-testid="rules-more">
            {t('agentRules.more', { count: d.more })}
          </p>
        )}
      </section>
      {d.rules.length > 0 && (
        <Group title={t('agentRules.approved')} count={d.rules.length} testId="agent-rules">
          <ul>
            {d.rules.map((r) => (
              <Rule key={r.id} wsId={wsId} r={r} canDecide={d.canDecide} />
            ))}
          </ul>
        </Group>
      )}
      <p className="px-2 text-xs leading-relaxed text-sub" data-testid="rules-foot">
        {d.rules.length > 0 && `${t('agentRules.known')} `}
        {nearlyFull && `${t('agentRules.size', { lines: d.size.lines, kb: Math.round(d.size.bytes / 100) / 10, maxLines: d.limits.lines, maxKb: d.limits.bytes / 1000 })} `}
        {!d.canDecide && t('agentRules.managers')}
      </p>
    </>
  )
}

export function AgentRules({ wsId }: { wsId: string }) {
  const t = useT()
  const rules = useAgentRules(wsId)
  if (rules.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spinner size={20} />
      </div>
    )
  }
  if (!rules.data) {
    return (
      <Notice tone="danger" action={<Button size="sm" onClick={() => void rules.refetch()}>{t('common.retry')}</Button>}>
        {t('agentRules.failed')}
      </Notice>
    )
  }
  return <Lists wsId={wsId} d={rules.data} />
}
