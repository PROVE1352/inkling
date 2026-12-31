import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router'
import type { ServerSetupDTO } from '@inkling/shared'
import { api, useCreateSignupKey, useMe } from '../api'
import { useAdminBackups, useRunBackup } from '../backup/api'
import { errMsg } from '../components/admin/adminParts'
import { Code } from '../components/admin/settings/parts'
import { bytes } from '../components/admin/settings/words'
import { CheckIcon } from '../components/Icons'
import { Modal } from '../components/Modal'
import { Spinner } from '../components/Spinner'
import { Button, buttonClass } from '../components/ui/Button'
import { Segmented } from '../components/ui/Field'
import { fmtDateTime, getLocale, useT } from '../i18n'
import { buildMcpConfig, type McpClient } from '../lib/mcpConfig'
import { useOnboarding } from './api'
import { SETUP_EVENT } from './serverSetupEvent'

// The first steps of a new server (docs/adr/3216-*): invite, backups, connect an AI. By itself once, for the first
// administrator, after the introduction for a new account; closed by hand it stays closed, and "General" on the admin
// screen opens it again.

const KEY = ['admin', 'setup'] as const

export function ServerSetupHost() {
  const isAdmin = useMe().data?.isAdmin ?? false
  const qc = useQueryClient()
  const { pathname } = useLocation()
  const intro = useOnboarding()?.intro
  const due = useQuery({ queryKey: KEY, queryFn: () => api<ServerSetupDTO>('/api/admin/setup'), enabled: isAdmin, staleTime: Infinity, retry: false }).data?.open ?? false
  const [open, setOpen] = useState(false)
  const shown = useRef(false)

  useEffect(() => {
    const ask = () => setOpen(true)
    window.addEventListener(SETUP_EVENT, ask)
    return () => window.removeEventListener(SETUP_EVENT, ask)
  }, [])
  // one at a time: the introduction first, and never over somebody writing; then on the next screen
  useEffect(() => {
    if (!due || intro !== false || shown.current || document.querySelector('[role="dialog"]')) return
    const el = document.activeElement
    if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
    shown.current = true
    setOpen(true)
  }, [due, intro, pathname])

  if (!isAdmin) return null
  const close = () => {
    setOpen(false)
    if (due) void api<ServerSetupDTO>('/api/admin/setup/close', { method: 'POST' }).then((d) => qc.setQueryData(KEY, d), () => {})
  }
  return <ServerSetup open={open} onClose={close} />
}

const STEPS = ['invite', 'backup', 'agent'] as const

function ServerSetup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const [at, setAt] = useState(0)
  const Step = [Invite, Backup, Agent][at]
  const last = at === STEPS.length - 1
  return (
    <Modal open={open} onClose={onClose} title={t('serverSetup.title')} size="md">
      <ol className="mb-5 grid grid-cols-3 gap-1">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === at ? 'step' : undefined} className={`flex min-h-8 items-center justify-center gap-1.5 rounded-md text-[0.8125rem] ${i === at ? 'bg-active font-medium text-ink' : 'text-sub'}`}>
            {i < at && <CheckIcon size={14} className="text-emerald-600" />}
            {t(`serverSetup.${s}`)}
          </li>
        ))}
      </ol>
      <div className="flex min-h-[14.5rem] flex-col gap-4 break-keep" data-testid={`setup-${STEPS[at]}`}>
        <Step />
      </div>
      <div className="mt-5 flex items-center justify-between">
        {at > 0 ? <Button variant="quiet" onClick={() => setAt(at - 1)}>{t('serverSetup.previous')}</Button> : <span />}
        <Button variant="primary" onClick={() => (last ? (onClose(), setAt(0)) : setAt(at + 1))}>{t(last ? 'serverSetup.finish' : 'serverSetup.next')}</Button>
      </div>
    </Modal>
  )
}

const Lead = ({ children }: { children: ReactNode }) => <p className="text-sm leading-6">{children}</p>
const Line = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="flex items-center gap-3 text-sm">
    <span className="min-w-0 flex-1">{label}</span>
    {children}
  </div>
)

function Amount({ label, unit, value, max, onChange }: { label: string; unit: string; value: string; max: number; onChange: (v: string) => void }) {
  return (
    <Line label={<span className="text-sub">{label}</span>}>
      <span className="nd-field inline-flex w-28 items-center gap-2">
        <input
          aria-label={label}
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, String(max).length))}
          className="w-full min-w-0 bg-transparent text-right tabular-nums outline-none"
        />
        <span className="shrink-0 text-sub">{unit}</span>
      </span>
    </Line>
  )
}

const MAX_PEOPLE = 100
const MAX_DAYS = 365

function Invite() {
  const t = useT()
  const create = useCreateSignupKey()
  const [people, setPeople] = useState('5')
  const [days, setDays] = useState('7')
  const ok = (v: string, max: number) => Number(v) >= 1 && Number(v) <= max
  const key = create.data?.key
  return (
    <>
      <Lead>{t('serverSetup.inviteLead')}</Lead>
      <Amount label={t('serverSetup.people')} unit={t('serverSettings.unit.people')} max={MAX_PEOPLE} value={people} onChange={(v) => (setPeople(v), create.reset())} />
      <Amount label={t('serverSetup.days')} unit={t('serverSettings.unit.days')} max={MAX_DAYS} value={days} onChange={(v) => (setDays(v), create.reset())} />
      {key ? (
        <Code label={t('serverSetup.copyLink')}>{`${window.location.origin}/register?key=${encodeURIComponent(key)}`}</Code>
      ) : (
        <Button className="self-start" busy={create.isPending} disabled={!ok(people, MAX_PEOPLE) || !ok(days, MAX_DAYS)} onClick={() => create.mutate({ maxUses: Number(people), expiresInDays: Number(days) })}>
          {t('serverSetup.makeLink')}
        </Button>
      )}
      {create.error && <p role="alert" className="text-xs text-red-600">{errMsg(create.error, t('serverSetup.linkFailed'))}</p>}
      <p className="text-xs leading-5 text-sub">{t('serverSetup.inviteMore')}</p>
    </>
  )
}

function Backup() {
  const t = useT()
  const { data, isLoading } = useAdminBackups()
  const run = useRunBackup()
  if (isLoading) return <Spinner />
  const st = data?.status
  const cfg = st?.config
  if (!data?.configured || !st || cfg?.enabled === false || data.stale) {
    return (
      <>
        <Lead>{t('serverSetup.backupOff')}</Lead>
        {cfg?.enabled !== false && <Code>docker compose up -d backup</Code>}
      </>
    )
  }
  const busy = !!(data.pending || st.running) || run.isPending
  return (
    <>
      <Lead>{st.nextRunAt ? t('serverSetup.backupLead', { time: fmtDateTime(st.nextRunAt) }) : t('serverSetup.backupByHand')}</Lead>
      <Line label={t('serverSetup.firstBackup')}>
        {busy ? (
          <span className="flex items-center gap-2 text-sub"><Spinner size={14} />{t('serverSetup.backingUp')}</span>
        ) : st.lastSuccess ? (
          <span className="flex items-center gap-1.5"><CheckIcon size={14} className="text-emerald-600" />{t('serverSetup.backedUp', { time: fmtDateTime(st.lastSuccess.at), size: bytes(st.lastSuccess.sizeBytes ?? 0) })}</span>
        ) : (
          <Button size="sm" onClick={() => run.mutate()}>{t('backup.runNow')}</Button>
        )}
      </Line>
      <Line label={t('serverSetup.kept')}>
        <span className="text-sub">{t('serverSetup.keptValue', { days: cfg?.keepDaily ?? 0, weeks: cfg?.keepWeekly ?? 0, months: cfg?.keepMonthly ?? 0 })}</span>
      </Line>
      <div className="flex items-start gap-3 text-sm">
        <span className="flex min-w-0 flex-1 flex-col">
          {t('serverSetup.outside')}
          <span className="text-xs leading-5 text-sub">{t(cfg?.remote ? 'serverSetup.outsideSet' : 'serverSetup.outsideNone')}</span>
        </span>
        {!cfg?.remote && (
          <a href={`https://github.com/PROVE1352/inkling/blob/main/docs/BACKUP${getLocale() === 'ko' ? '.ko' : ''}.md`} target="_blank" rel="noopener noreferrer" className={buttonClass('default', 'sm')}>
            {t('serverSetup.outsideHow')}
          </a>
        )}
      </div>
    </>
  )
}

const CLIENTS: { value: McpClient; label: string }[] = [
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'vscode', label: 'VS Code' },
]

function Agent() {
  const t = useT()
  const [client, setClient] = useState<McpClient>('claude-code')
  const connected = useOnboarding({ waitForAgent: true })?.agentConnected
  const config = buildMcpConfig({ client, auth: 'oauth', profile: 'full', origin: window.location.origin })
  return (
    <>
      <Lead>{t('serverSetup.agentLead')}</Lead>
      <Segmented value={client} label={t('serverSetup.app')} onChange={setClient} className="w-full [&>button]:flex-1" options={[...CLIENTS, { value: 'generic', label: t('serverSetup.otherApp') }]} />
      <Code block={config.kind === 'json'}>{config.text}</Code>
      <p className="text-xs leading-5 text-sub">{config.kind === 'command' ? t('serverSetup.agentCommand') : config.where.length ? t('serverSetup.agentFile', { file: config.where[0] }) : t('serverSetup.agentOther')}</p>
      <p className="flex items-center gap-2 text-sm text-sub" role="status">
        {connected ? <CheckIcon size={14} className="text-emerald-600" /> : <Spinner size={14} />}
        {t(connected ? 'serverSetup.connected' : 'serverSetup.waiting')}
      </p>
    </>
  )
}
