import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useAdminBackups, useRunBackup } from '../backup/api'
import { Code } from '../components/admin/settings/parts'
import { useServerSettings } from '../components/admin/settings/store'
import { errMsg } from '../components/admin/adminParts'
import { Button, buttonClass } from '../components/ui/Button'
import { useT, type TKey } from '../i18n'
import type { StatusItem } from './api'

// How to put right what the server status finds (docs/adr/3216-*): a sentence, and the command to copy or the button that
// goes there. `fixOf` is a table, so that a new item of status/evaluate.ts without a way out fails its test.

type Part = 'backups' | 'limits' | 'signup' | 'login' | 'links' | 'update' | 'settings'
export type FixStep = { text?: string; code?: string; open?: Part; run?: 'backup' }

const UP = 'docker compose up -d'
const env = (line: string): FixStep[] => [{ text: 'envLine', code: line }, { text: 'restart', code: UP }]
const LOG = (service: string): FixStep => ({ text: 'log', code: `docker compose logs --tail 200 ${service}` })

/** Keys of `adminStatus.fix.*`, in the order they are done. Empty = nobody has to do anything. */
export function fixOf(it: Pick<StatusItem, 'key' | 'data'>): FixStep[] {
  const d = it.data
  switch (it.key) {
    case 'backup.service':
      return d.state === 'disabled' ? env('BACKUP_ENABLED=1') : [{ text: 'backupService', code: `${UP} backup` }, { text: 'backupThen', run: 'backup' }]
    case 'backup.lastRun':
      return d.reason === 'failed' ? [LOG('backup'), { text: 'backupThen', run: 'backup' }] : [{ text: 'backupNow', run: 'backup' }]
    case 'backup.verify':
      return [{ text: 'backupVerify', run: 'backup' }]
    case 'backup.restoreTest':
      return d.reason === 'skipped' ? [{ text: 'diskBackups', open: 'backups' }] : [LOG('backup')]
    case 'backup.remote':
      return [{ text: 'backupRemote', code: 'docker compose logs --tail 200 backup' }]
    case 'backup.encryption':
      return [{ text: 'backupEncrypt' }, ...env('BACKUP_PASSPHRASE=')]
    case 'storage.dataDisk':
    case 'storage.backupDisk':
      return [{ text: 'diskBackups', open: 'backups' }, { text: 'diskTrash', open: 'limits' }]
    case 'storage.instanceFuse':
      return [{ text: 'fuse', open: 'limits' }]
    case 'app.settings':
      return [{ text: 'settings', open: 'settings' }]
    case 'app.restarts':
    case 'app.errors':
      return [LOG('app')]
    case 'app.migrations':
      return d.state === 'dbNewer' ? [{ text: 'newerDatabase', open: 'update' }] : [{ text: 'migrate', code: 'docker compose restart app' }, LOG('app')]
    case 'app.push':
      return [LOG('app')]
    case 'app.automations':
      return [{ text: 'queue', code: 'docker compose restart app' }]
    case 'security.secretKey':
      return Number(d.unreadable) > 0 ? [{ text: 'oldKey' }, ...env('APP_SECRET_KEY=')] : [{ text: 'newKey', code: 'openssl rand -base64 32' }, ...env('APP_SECRET_KEY=')]
    case 'security.publicUrl':
    case 'security.cookies':
      return env('PUBLIC_URL=https://')
    case 'security.signup':
      return d.policy === 'open' ? [{ text: 'signup', open: 'signup' }] : [{ text: 'domains', open: 'login' }]
    case 'security.signupCap':
      return [{ text: 'signupCap', open: 'signup' }]
    case 'security.dbPassword':
      return [{ text: 'dbPassword' }]
    case 'security.agentUploads':
      return [{ text: 'uploads', open: 'links' }]
    case 'security.accountLifetime':
      return env('ACCOUNT_LIFETIME_DRY_RUN=0')
    case 'update.check':
      return [{ text: 'update', open: 'update' }]
    default:
      return []
  }
}

function RunBackup() {
  const t = useT()
  const { data } = useAdminBackups()
  const run = useRunBackup()
  const busy = !!(data?.pending || data?.status?.running) || run.isPending
  const can = !!data?.configured && !!data.status && data.status.config?.enabled !== false && !data.stale
  return (
    <span className="flex flex-col gap-1 max-sm:items-start sm:items-end">
      <Button size="sm" busy={busy} disabled={!can} onClick={() => run.mutate()}>{t('backup.runNow')}</Button>
      {!can && data && <span className="text-xs text-sub">{t('adminStatus.fix.serviceFirst')}</span>}
      {run.error && <span role="alert" className="text-xs text-red-600">{errMsg(run.error, t('backup.runFailed'))}</span>}
    </span>
  )
}

const LABEL: Record<Exclude<Part, 'settings'>, TKey> = {
  backups: 'backup.title',
  limits: 'serverSettings.section.limits',
  signup: 'serverSettings.section.signup',
  login: 'serverSettings.section.login',
  links: 'serverSettings.section.links',
  update: 'serverSettings.section.update',
}

function Open({ part, it }: { part: Part; it: StatusItem }) {
  const t = useT()
  // the first setting that cannot be read says where to go
  const first = String(it.data.names ?? '').split(', ')[0]
  const section = useServerSettings(part === 'settings').data?.settings.find((s) => s.name === first)?.section ?? 'general'
  const id = part === 'settings' ? section : part
  const label = part === 'settings' ? t(`serverSettings.section.${section}` as TKey) : t(LABEL[part])
  return <Link to={{ hash: id }} className={buttonClass('default', 'sm')}>{t('adminStatus.fix.open', { name: label })}</Link>
}

/** What to do about `it`, one step under the other. */
export function Fix({ it }: { it: StatusItem }): ReactNode {
  const t = useT()
  return fixOf(it).map((s, i) => (
    <div key={i} className="flex flex-col gap-1.5" data-testid="fix-step">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {s.text && <p className="min-w-[12rem] flex-1 text-[0.8125rem] leading-5 text-ink">{t(`adminStatus.fix.${s.text}` as TKey)}</p>}
        {s.run && <RunBackup />}
        {s.open && <Open part={s.open} it={it} />}
      </div>
      {s.code && <Code>{s.code}</Code>}
    </div>
  ))
}
