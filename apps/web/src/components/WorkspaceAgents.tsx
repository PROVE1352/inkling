import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { AGENT_EDIT_LEVELS, DEFAULT_AUTO_ACCEPT_RULES, type AgentEditLevel, type AutoAcceptRules, type WorkspaceDTO } from '@inkling/shared'
import { useSetWorkspaceAgentPolicy, useWorkspaceAgentPolicy } from '../agentPolicyApi'
import {
  ApiError,
  useBlockAgent,
  useMembers,
  useSetAgentInk,
  useSetAgentTaint,
  useSetAgentUploads,
  useUnblockAgent,
  useWorkspaceAgents,
  useWorkspaceSettings,
} from '../api'
import { capsOf } from '../lib/settingsPlaces'
import { fmtDate, fmtDateTime, fmtNumber, fmtRelative, t as tr, useT, type TKey } from '../i18n'
import { useOnboarding } from '../onboarding/api'
import { AI_CONNECT_PATH, samplePageOf } from '../onboarding/firstSteps'
import { useSetAgentDefaultParent } from '../sidebarOrderApi'
import { AgentRulesEditor } from './AgentRulesEditor'
import { AgentIcon, LockIcon } from './Icons'
import { Group as RowGroup, Row, Select, Toggle } from './SettingsRows'
import { Spinner } from './Spinner'
import { Button, buttonClass } from './ui/Button'
import { EmptyState } from './ui/EmptyState'
import { Choice, SelectInput } from './ui/Field'
import { Group, RowText } from './ui/Group'
import { HelpButton } from './ui/Help'
import { Notice } from './ui/Notice'

// Workspace settings › Connected agents (docs/adr/2945-*). First who is connected, what each may do here and the button
// that stops it; then how their edits land; then the few things that are allowed or not.

const failed = (e: unknown) => (e instanceof ApiError ? e.message : tr('wsSettings.saveFailed'))

export function WorkspaceAgents({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const agents = useWorkspaceAgents(ws.id)
  const policy = useWorkspaceAgentPolicy(ws.id)
  const block = useBlockAgent(ws.id)
  const unblock = useUnblockAgent(ws.id)
  const members = useMembers(ws.id)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [help, setHelp] = useState(false)
  const roleOf = (userId: string) => members.data?.find((m) => m.id === userId)?.role
  const mayTouch = (userId: string) => ws.role === 'owner' || roleOf(userId) !== 'owner'
  const onErr = (e: unknown) => setError(failed(e))
  const connections = agents.data?.connections ?? []
  const blocks = agents.data?.blocks ?? []
  const stoppable = (members.data ?? []).filter((m) => mayTouch(m.id))
  const level = policy.data?.level ?? 'direct'
  // the viewer's sample page here, which carries the example agent's suggestions (docs/adr/2388-*)
  const sample = samplePageOf(useOnboarding(), ws.id)
  type Connection = (typeof connections)[number]
  // what it may do here, in one word: only read, or how its edits land
  const may = (c: Connection) => (c.access === 'write' ? t(`agentPolicy.may.${level}` as TKey) : t('agents.accessRead'))

  return (
    <>
      <Group
        title={t('agents.connections')}
        count={connections.length || undefined}
        testId="ws-agents"
        action={
          connections.length > 0 && (
            <Link to={AI_CONNECT_PATH} className={buttonClass('quiet', 'sm')}>
              {t('getStarted.item.ai')}
            </Link>
          )
        }
      >
        {agents.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner size={18} />
          </div>
        ) : connections.length === 0 ? (
          // what shows up here once a member connects an agent, and the way to connect one (docs/adr/2380-*)
          <div data-testid="ws-agents-empty">
            <EmptyState
              icon={<AgentIcon size={20} />}
              title={t('agents.empty')}
              hint={t('agents.emptyNext')}
              action={
                <div className="flex flex-col items-center gap-2">
                  <Link to={AI_CONNECT_PATH} className={buttonClass('primary')} data-testid="agents-empty-connect">
                    {t('getStarted.item.ai')}
                  </Link>
                  {sample && (
                    <Link to={`/w/${ws.id}/p/${sample}`} className={buttonClass('quiet')} data-testid="agents-empty-sample" title={t('getStarted.sampleSuggestions')}>
                      {t('getStarted.sampleOpen')}
                    </Link>
                  )}
                </div>
              }
            />
          </div>
        ) : (
          <ul>
            {connections.map((c) => (
              <li key={c.grantId}>
                <div className="nd-row nd-row-press py-1.5!">
                  <button type="button" className="nd-row-main gap-2.5" aria-expanded={open === c.grantId} onClick={() => setOpen(open === c.grantId ? null : c.grantId)}>
                    <span className={`grid size-7 shrink-0 place-items-center rounded-md bg-hover ${c.blocked ? 'text-red-600' : 'text-sub'}`}>
                      {c.blocked ? <LockIcon size={15} /> : <AgentIcon size={16} />}
                    </span>
                    <RowText
                      title={
                        <>
                          {c.client.name} <span className="text-sub">· {c.user.name}</span>
                        </>
                      }
                      sub={
                        c.blocked ? (
                          <span className="text-red-600">{t('agents.blocked')}</span>
                        ) : (
                          <span className="truncate">
                            {may(c)} · {fmtRelative(c.lastUsedAt)}
                          </span>
                        )
                      }
                    />
                  </button>
                  {!c.blocked && mayTouch(c.user.id) && (
                    <Button
                      size="sm"
                      disabled={block.isPending}
                      aria-label={`${t('agents.block')}: ${c.client.name}, ${c.user.name}`}
                      onClick={() => block.mutate({ userId: c.user.id, clientId: c.client.id }, { onError: onErr })}
                      className="relative"
                    >
                      {t('agents.block')}
                    </Button>
                  )}
                </div>
                {open === c.grantId && (
                  <div className="flex flex-col gap-0.5 pb-2 pl-[2.875rem] pr-2 text-xs leading-relaxed text-sub">
                    <span>{t('agents.lastUsed', { when: fmtDateTime(c.lastUsedAt) })}</span>
                    {/* numbers since the server started, calls that reached this workspace (docs/adr/1552-*) */}
                    <span data-testid="agent-usage">
                      {c.usage
                        ? [
                            t('agents.usage.calls', { count: c.usage.calls }),
                            t('agents.usage.tokens', { tokens: fmtNumber(c.usage.tokens, { notation: 'compact', maximumFractionDigits: 1 }) }),
                            t('agents.usage.errors', { count: c.usage.errors }),
                            t('agents.usage.cache', { count: c.usage.cacheHits }),
                          ].join(' · ')
                        : t('agents.usageNone')}
                    </span>
                    {agents.data?.usageSince && <span>{t('agents.usageSince', { when: fmtDateTime(agents.data.usageSince) })}</span>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Group>
      <div className="mb-6 mt-2 px-4 text-xs leading-relaxed text-sub">
        <span className="inline-flex items-center gap-1">
          {t('agents.scopeNote')}
          <HelpButton open={help} onToggle={() => setHelp((v) => !v)} about={t('agents.connections')} />
        </span>
        {help && (
          <>
            <p className="mt-1">{t('agents.intro')}</p>
            <p className="mt-1">{t('agents.revokeNote')}</p>
          </>
        )}
      </div>
      {error && (
        <div className="mb-6">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}

      {(blocks.length > 0 || stoppable.length > 0) && (
        <Group title={t('agents.blocks')} count={blocks.length || undefined} className="mb-6">
          {blocks.map((b) => (
            <div key={b.id} className="nd-row py-1.5!">
              <span className="grid size-7 shrink-0 place-items-center rounded-md bg-hover text-sub">
                <LockIcon size={15} />
              </span>
              <RowText
                title={
                  <>
                    {b.client ? b.client.name : t('agents.allAgents')} <span className="text-sub">· {b.user.name}</span>
                  </>
                }
                sub={t('agents.blockedBy', { name: b.createdBy ?? '—', date: fmtDate(b.createdAt) })}
              />
              {mayTouch(b.user.id) && (
                <Button size="sm" disabled={unblock.isPending} onClick={() => unblock.mutate(b.id, { onError: onErr })}>
                  {t('agents.unblock')}
                </Button>
              )}
            </div>
          ))}
          <div className="nd-row">
            <span className="min-w-0 flex-1">{t('agents.blockAllTitle')}</span>
            <SelectInput
              value=""
              disabled={block.isPending || stoppable.length === 0}
              aria-label={t('agents.blockAllTitle')}
              onChange={(e) => e.target.value && block.mutate({ userId: e.target.value, clientId: null }, { onError: onErr })}
              className="max-w-[50%]"
            >
              <option value="">{t('agents.pickMember')}</option>
              {stoppable.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </SelectInput>
          </div>
        </Group>
      )}

      <PolicyGroup ws={ws} connections={connections.map((c) => ({ key: `grant:${c.grantId}`, label: `${c.client.name} · ${c.user.name}` }))} />
      <RowGroup title={t('agents.allowed')}>
        <InkRow ws={ws} />
        <UploadsRow ws={ws} />
        <DefaultParentRow ws={ws} />
        <TaintRow ws={ws} />
      </RowGroup>
    </>
  )
}

/**
 * How agents' edits land (docs/adr/1544-*, 1545-*): directly, accepted by rules, or reviewed by a
 * person. The workspace default; locked pages and folders can override it in the lock dialog.
 */
function PolicyGroup({ ws, connections }: { ws: WorkspaceDTO; connections: { key: string; label: string }[] }) {
  const t = useT()
  const policy = useWorkspaceAgentPolicy(ws.id)
  const set = useSetWorkspaceAgentPolicy(ws.id)
  const [error, setError] = useState<string | null>(null)
  const p = policy.data
  const manage = !!p?.canManage
  const save = (level: AgentEditLevel, rules: AutoAcceptRules) => {
    setError(null)
    set.mutate({ level, rules }, { onError: (e) => setError(failed(e)) })
  }
  return (
    <Group title={t('agentPolicy.group')} className="mb-6">
      <fieldset data-testid="agent-policy-levels">
        <legend className="sr-only">{t('agentPolicy.group')}</legend>
        {AGENT_EDIT_LEVELS.map((level) => (
          <Choice
            key={level}
            name="agent-edit-level"
            checked={(p?.level ?? 'direct') === level}
            disabled={!manage || set.isPending}
            onChange={() => save(level, p?.rules ?? DEFAULT_AUTO_ACCEPT_RULES)}
            title={t(`agentPolicy.level.${level}` as TKey)}
            hint={t(`agentPolicy.level.${level}Desc` as TKey)}
          />
        ))}
      </fieldset>
      {p?.level === 'auto' && (
        <div className="px-3 pb-2 pt-3">
          <AgentRulesEditor rules={p.rules} connections={connections} disabled={!manage} saving={set.isPending} onSave={(rules) => save('auto', rules)} />
        </div>
      )}
      <p className="px-3 pb-1.5 pt-2 text-xs leading-relaxed text-sub">
        {t('agentPolicy.lockNote')}
        {p?.updatedBy && (
          <span className="block">{t('agentPolicy.setBy', { name: p.updatedBy.name, time: p.updatedAt ? new Date(p.updatedAt).toLocaleString() : '' })}</span>
        )}
      </p>
      {error && <Failed>{error}</Failed>}
    </Group>
  )
}

const Failed = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="px-4 pb-2 text-xs text-red-600">
    {children}
  </p>
)

/** "Agents can read handwriting" (docs/adr/1510-*): off by default; owners and admins switch it. */
function InkRow({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const settings = useWorkspaceSettings(ws.id)
  const set = useSetAgentInk(ws.id)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Row id="agentInkRead" title={t('agentInk.title')} desc={t('agentInk.desc')}>
        <Toggle
          checked={settings.data?.settings.agentInkRead ?? false}
          disabled={!capsOf(ws).manage || !settings.data || set.isPending}
          label={t('agentInk.title')}
          onChange={(v) => {
            setError(null)
            set.mutate({ enabled: v }, { onError: (e) => setError(failed(e)) })
          }}
        />
      </Row>
      {error && <Failed>{error}</Failed>}
    </>
  )
}

/** "Suggest only after flagged content" (docs/adr/2040-*, 2043-*): on by default; owners and admins switch it. */
function TaintRow({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const settings = useWorkspaceSettings(ws.id)
  const set = useSetAgentTaint(ws.id)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Row id="agentTaintDemote" title={t('agentTaint.title')} desc={t('agentTaint.desc')}>
        <Toggle
          checked={settings.data?.settings.agentTaintDemote ?? true}
          disabled={!capsOf(ws).manage || !settings.data || set.isPending}
          label={t('agentTaint.title')}
          onChange={(v) => {
            setError(null)
            set.mutate({ enabled: v }, { onError: (e) => setError(failed(e)) })
          }}
        />
      </Row>
      {error && <Failed>{error}</Failed>}
    </>
  )
}

/**
 * "Uploads by AI agents" (docs/adr/2065-*): follow the server default, on or off. Owners and admins;
 * a server with AGENT_UPLOADS=never shows it disabled with the reason.
 */
function UploadsRow({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const settings = useWorkspaceSettings(ws.id)
  const set = useSetAgentUploads(ws.id)
  const [error, setError] = useState<string | null>(null)
  const s = settings.data?.settings
  const server = s?.agentUploadsServer ?? 'on'
  const never = server === 'never'
  const value: 'default' | 'on' | 'off' = never ? 'off' : (s?.agentUploads ?? 'default')
  const options: { value: 'default' | 'on' | 'off'; label: string }[] = [
    { value: 'default', label: t(server === 'off' ? 'agentUploads.defaultOff' : 'agentUploads.defaultOn') },
    { value: 'on', label: t('agentUploads.on') },
    { value: 'off', label: t('agentUploads.off') },
  ]
  return (
    <>
      <Row
        id="agentUploads"
        title={t('agentUploads.title')}
        desc={
          <>
            {t('agentUploads.desc')}
            {never && (
              <span className="mt-1 block" data-testid="agent-uploads-never">
                {t('agentUploads.never')}
              </span>
            )}
          </>
        }
        stack
      >
        <Select
          value={value}
          options={never ? options.filter((o) => o.value === 'off') : options}
          label={t('agentUploads.title')}
          disabled={never || !capsOf(ws).manage || !settings.data || set.isPending}
          onChange={(v) => {
            setError(null)
            set.mutate({ value: v }, { onError: (e) => setError(failed(e)) })
          }}
        />
      </Row>
      {error && <Failed>{error}</Failed>}
    </>
  )
}

/**
 * Where agents' new pages go (docs/adr/2592-*): shown with its page, cleared here; picked from the page's
 * sidebar menu. Owners and admins.
 */
function DefaultParentRow({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const settings = useWorkspaceSettings(ws.id)
  const set = useSetAgentDefaultParent(ws.id)
  const [error, setError] = useState<string | null>(null)
  const current = settings.data?.settings.agentDefaultParent ?? null
  return (
    <>
      <Row
        id="agentDefaultParent"
        title={t('agentDefault.title')}
        help={t('agentDefault.desc')}
        desc={
          current ? (
            <Link to={`/w/${ws.id}/p/${current.id}`} className="text-ink underline underline-offset-2" data-testid="agent-default-page">
              {current.title || t('common.untitled')}
            </Link>
          ) : (
            <span data-testid="agent-default-page">{t('agentDefault.none')}</span>
          )
        }
      >
        {current && (
          <Button
            size="sm"
            disabled={!capsOf(ws).manage || set.isPending}
            onClick={() => {
              setError(null)
              set.mutate(null, { onError: (e) => setError(failed(e)) })
            }}
          >
            {t('agentDefault.clear')}
          </Button>
        )}
      </Row>
      {error && <Failed>{error}</Failed>}
    </>
  )
}
