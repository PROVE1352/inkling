import type { WorkspaceUsageDTO } from '@inkling/shared'
import { formatMb } from '../../i18n/errors'
import { useT } from '../../i18n'
import { Group } from '../SettingsRows'
import { Notice } from '../ui/Notice'
import { isStorageFull, useWorkspaceUsage } from './usage'

/**
 * Workspace settings › General: what the workspace uses (docs/adr/2506-*). With no limit only the
 * numbers; with one, "used of limit" and a bar.
 */
export function WorkspaceUsage({ wsId }: { wsId: string }) {
  const t = useT()
  const usage = useWorkspaceUsage(wsId)
  const u = usage.data
  return (
    <Group title={t('limits.usageTitle')}>
      {!u ? (
        <p className="px-4 py-2.5 text-sm text-sub">{t(usage.isError ? 'limits.loadFailed' : 'limits.loading')}</p>
      ) : (
        <dl>
          <UsageRow label={t('limits.members')} used={u.members} limit={u.limits.members} />
          <UsageRow label={t('limits.pages')} used={u.pages} limit={u.limits.pages} />
          <UsageRow
            label={t('limits.storage')}
            used={u.storageBytes}
            limit={u.limits.storageBytes}
            format={formatMb}
            note={`${t('limits.storageFiles', { size: formatMb(u.fileBytes) })}. ${t('limits.storageHint')}`}
          />
        </dl>
      )}
    </Group>
  )
}

/** The workspace takes no more writing: said at the top of its settings, before anything else. */
export function StorageFullNotice({ wsId }: { wsId: string }) {
  const t = useT()
  const u = useWorkspaceUsage(wsId).data
  if (!u || !isStorageFull(u)) return null
  return (
    <div className="mb-6">
      <Notice tone="warn">
        <span className="font-medium">{t('limits.fullTitle')}</span>
        <span className="block text-sub">{t('limits.fullBody')}</span>
      </Notice>
    </div>
  )
}

function UsageRow({
  label,
  used,
  limit,
  format = (n: number) => n.toLocaleString(),
  note,
}: {
  label: string
  used: number
  limit?: number
  format?: (n: number) => string
  note?: string
}) {
  const t = useT()
  const ratio = limit ? Math.min(1, used / limit) : 0
  return (
    <div className="px-4 py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <dt className="text-[length:var(--nd-row-text)] leading-5 text-ink">{label}</dt>
        <dd className="text-sm tabular-nums text-sub">
          {limit != null ? t('limits.ofLimit', { used: format(used), limit: format(limit) }) : format(used)}
        </dd>
      </div>
      {limit != null && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={Math.min(used, limit)}
          className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover"
        >
          <div className={`h-full rounded-full ${ratio >= 1 ? 'bg-amber-500' : 'bg-accent'}`} style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      {note && <p className="mt-0.5 text-xs leading-relaxed text-sub">{note}</p>}
    </div>
  )
}

export type { WorkspaceUsageDTO }
