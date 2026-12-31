import { useState, type ReactNode } from 'react'
import { ApiError } from '../api'
import { DatabaseIcon, DownloadIcon } from '../components/Icons'
import { Pager, paginate } from '../components/Pager'
import { Spinner } from '../components/Spinner'
import { Button, buttonClass } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Group } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { backupDownloadUrl, useAdminBackups, useRunBackup, type BackupRunInfo } from './api'
import { BACKUP_STRINGS as S } from './strings'
import { fmtDateTime } from '../i18n'

// Admin → Backups: sidecar status, read-only settings, set list with download, "Back up now".
// Restoring is intentionally CLI only (deploy/restore.sh) — see docs/BACKUP.md.

const PER_PAGE = 10

const fmtTime = (iso?: string | null) => (iso ? fmtDateTime(iso) : S.never)

function fmtBytes(n?: number): string {
  if (!n || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col px-2 py-1.5 sm:flex-row sm:gap-3">
      <dt className="shrink-0 text-xs leading-5 text-sub sm:w-36">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm leading-5 text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

function CheckResult({ info }: { info?: BackupRunInfo }) {
  if (!info) return <span className="text-sub">{S.never}</span>
  return (
    <>
      <span className={info.ok === false ? 'text-red-600' : undefined}>{info.ok === false ? S.failed : S.ok}</span>{' '}
      <span className="text-xs text-sub">{fmtTime(info.at)}</span>
      {info.message && <span className="block text-xs text-sub">{info.message}</span>}
    </>
  )
}

export function AdminBackupsSection() {
  const q = useAdminBackups()
  const run = useRunBackup()
  const [page, setPage] = useState(1)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)

  const data = q.data
  const st = data?.status ?? null
  const cfg = st?.config
  const busy = !!(data?.pending || st?.running)
  const canRun =
    !!data?.configured && !!st && cfg?.enabled !== false && !data.stale && !busy && !run.isPending

  const onRun = () => {
    setMsg(null)
    run.mutate(undefined, {
      onSuccess: () => setMsg({ text: S.queuedHint }),
      onError: (err) =>
        setMsg({ text: err instanceof ApiError ? err.message : S.runFailed, error: true }),
    })
  }

  const view = paginate(data?.sets ?? [], page, PER_PAGE)
  const runLabel = st?.running ? S.running : data?.pending || run.isPending ? S.queued : S.runNow

  if (q.isLoading) return <Spinner />
  if (q.error) return <Notice tone="danger">{q.error instanceof ApiError ? q.error.message : S.runFailed}</Notice>
  if (!data) return null
  if (!data.configured) return <EmptyState icon={<DatabaseIcon size={20} />} title={S.title} hint={S.notConfigured} />

  return (
    <div className="flex flex-col gap-2">
      {data.alert && (
        <Notice tone="danger">
          <span className="font-medium">{S.alertKind[data.alert.kind] ?? S.alertTitle}</span>
          <span className="block">{data.alert.message}</span>
          <span className="block text-xs text-sub">{fmtTime(data.alert.at)}</span>
        </Notice>
      )}
      {!st && <Notice>{S.notStarted}</Notice>}
      {cfg?.enabled === false && <Notice>{S.disabled}</Notice>}
      {msg && <Notice tone={msg.error ? 'danger' : 'info'}>{msg.text}</Notice>}

      <Group
        title={S.lastSuccess}
        action={
          <Button size="sm" variant="primary" busy={busy} disabled={!canRun} onClick={onRun}>
            {runLabel}
          </Button>
        }
      >
        <div className="px-2 pb-2 pt-1">
          <p className="text-lg font-semibold leading-7 text-ink">{st?.lastSuccess ? fmtTime(st.lastSuccess.at) : S.never}</p>
          {st?.lastSuccess && (
            <p className="text-xs text-sub">
              {fmtBytes(st.lastSuccess.sizeBytes)}
              {st.lastSuccess.kind ? ` · ${S.kind[st.lastSuccess.kind] ?? st.lastSuccess.kind}` : ''}
              {st.lastSuccess.durationSec != null ? ` · ${st.lastSuccess.durationSec}s` : ''}
            </p>
          )}
        </div>
        <dl>
          <Row label={S.nextRun}>{st?.nextRunAt ? fmtTime(st.nextRunAt) : <span className="text-sub">{S.manualOnly}</span>}</Row>
          <Row label={S.lastFailure}>
            {st?.lastFailure ? (
              <>
                {fmtTime(st.lastFailure.at)}
                {st.lastFailure.message && <span className="block text-xs text-sub">{st.lastFailure.message}</span>}
              </>
            ) : (
              <span className="text-sub">{S.none}</span>
            )}
          </Row>
          <Row label={S.verification}>
            <CheckResult info={st?.lastVerify} />
          </Row>
          <Row label={S.restoreTest}>
            <CheckResult info={st?.lastRestoreTest} />
            {st?.restoreTestSkipped && (
              <span className="mt-1 block">
                <span className="text-amber-700 dark:text-amber-400">{S.restoreTestSkipped}</span>{' '}
                <span className="text-xs text-sub">{fmtTime(st.restoreTestSkipped.at)}</span>
                <span className="block text-xs text-sub">{st.restoreTestSkipped.message}</span>
              </span>
            )}
          </Row>
          <Row label={S.remote}>
            {!cfg?.remote ? (
              <span className="text-sub">{S.remoteOff}</span>
            ) : cfg.remoteTool === 'missing' ? (
              <span className="text-red-600">{S.remoteMissingTool}</span>
            ) : (
              <>
                <code className="block text-xs">{cfg.remote}</code>
                <CheckResult info={st?.remote} />
              </>
            )}
          </Row>
          <Row label={S.encryption}>{cfg?.encrypted ? S.encryptionOn : <span className="text-sub">{S.encryptionOff}</span>}</Row>
          <Row label={S.retention}>{S.retentionValue(cfg?.keepDaily ?? 0, cfg?.keepWeekly ?? 0, cfg?.keepMonthly ?? 0, data.sets.length)}</Row>
        </dl>
      </Group>

      <div>
        <Group title={S.sets} count={data.sets.length}>
          {view.items.length === 0 ? (
            <p className="px-2 py-2 text-sm text-sub">{S.noSets}</p>
          ) : (
            <ul>
              {view.items.map((s) => {
                const tested = st?.lastRestoreTest?.setId === s.id ? st.lastRestoreTest : null
                return (
                  <li key={s.id} className="nd-row py-1.5!">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{fmtTime(s.createdAt)}</span>
                      <span className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
                        {[S.kind[s.kind] ?? s.kind, fmtBytes(s.totalBytes), s.encrypted && S.encryptedBadge, s.migration && `${S.migration} ${s.migration}`]
                          .filter(Boolean)
                          .join(' · ')}
                        {tested && (
                          <span className={tested.ok === false ? 'text-red-600' : undefined}>
                            {' '}
                            · {S.restoreTest} {tested.ok === false ? S.failed : S.ok}
                          </span>
                        )}
                        <code className="block">{s.id}</code>
                      </span>
                    </span>
                    <a
                      href={backupDownloadUrl(s.id)}
                      download
                      title={S.downloadHint(s.encrypted)}
                      aria-label={`${S.download}: ${fmtTime(s.createdAt)}`}
                      className={buttonClass('default', 'sm')}
                    >
                      <DownloadIcon size={13} />
                      <span className="max-sm:hidden">{S.download}</span>
                    </a>
                  </li>
                )
              })}
            </ul>
          )}
        </Group>
        <Pager page={view.page} pageCount={view.pageCount} onChange={setPage} />
        <p className="mt-2 px-4 text-xs leading-relaxed text-sub">
          {S.restoreCli} <code className="text-ink [overflow-wrap:anywhere]">./deploy/restore.sh --dry-run &lt;set-id&gt;</code>
        </p>
      </div>

      <div>
        <Group title={S.settings}>
          <dl>
            <Row label={S.setting.schedule}>
              <code className="text-xs">{cfg?.schedule ?? S.none}</code>
            </Row>
            <Row label={S.setting.timezone}>{cfg?.timezone ?? S.none}</Row>
            <Row label={S.setting.restoreTest}>{S.restoreTestEvery(cfg?.restoreTestDays ?? 0)}</Row>
            <Row label={S.setting.minFree}>{cfg?.minFreeMb != null ? `${cfg.minFreeMb} MB` : S.none}</Row>
            <Row label={S.setting.cipher}>
              <code className="text-xs">{cfg?.cipher ?? S.none}</code>
            </Row>
            <Row label={S.setting.remote}>
              <code className="text-xs">{cfg?.remote || S.none}</code>
            </Row>
          </dl>
        </Group>
        <p className="mt-2 px-4 text-xs leading-relaxed text-sub">
          {S.settingsHint} {S.intro}
        </p>
      </div>
    </div>
  )
}
