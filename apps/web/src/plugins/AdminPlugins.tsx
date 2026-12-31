import { useState } from 'react'
import { ApiError } from '../api'
import { PlugIcon } from '../components/Icons'
import { Spinner } from '../components/Spinner'
import { Tag, type TagTone } from '../components/admin/adminParts'
import { Button } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Group } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { askConfirm } from '../lib/confirm'
import {
  useAdminPlugins,
  useApprovePlugin,
  useDisablePlugin,
  usePluginsEnabled,
  useRemovePlugin,
  type AdminPluginDTO,
} from './api'
import { PLUGIN_STRINGS as S } from './strings'
import { fmtDateTime, t } from '../i18n'

// Admin → Plugins (experimental). Lists PLUGINS_DIR, shows requested permissions, and approves
// exactly the reviewed content hash. Renders nothing unless the `plugins` experiment is on.

const STATUS_TONE: Record<string, TagTone> = {
  enabled: 'ok',
  disabled: 'plain',
  'not-approved': 'plain',
  'needs-reapproval': 'warn',
  invalid: 'bad',
  missing: 'bad',
}

const fmt = (iso: string | null) => (iso ? fmtDateTime(iso) : '—')
const errText = (err: unknown) => (err instanceof ApiError ? err.message : t('plugins.requestFailed'))

function PluginRow({ p }: { p: AdminPluginDTO }) {
  const approve = useApprovePlugin()
  const disable = useDisablePlugin()
  const remove = useRemovePlugin()
  const m = p.manifest
  const [granted, setGranted] = useState<Set<string>>(
    () => new Set(p.install?.approvedHash === p.hash ? (p.install?.approvedPermissions ?? m?.permissions) : m?.permissions),
  )
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const busy = approve.isPending || disable.isPending || remove.isPending

  const onApprove = async () => {
    if (!m || !p.hash) return
    const perms = m.permissions.filter((x) => granted.has(x))
    if (!(await askConfirm(S.adminConfirmApprove(m.name, perms), S.adminConfirmLabel, { tone: 'plain' }))) return
    setMsg(null)
    approve.mutate(
      { id: p.id, hash: p.hash, permissions: perms },
      {
        onError: (err) =>
          setMsg({ text: err instanceof ApiError && err.code === 'PLUGIN_CHANGED' ? S.adminChanged : errText(err), error: true }),
      },
    )
  }
  const onRemove = async () => {
    if (!(await askConfirm(S.adminConfirmRemove(m?.name ?? p.id), S.adminRemoveLabel))) return
    remove.mutate(p.id, { onError: (err) => setMsg({ text: errText(err), error: true }) })
  }

  return (
    <li className="flex flex-col gap-2 px-2 py-2.5">
      <div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:var(--nd-row-text)] leading-5">
          <span className="text-ink">{m?.name ?? p.id}</span>
          {m && <span className="text-xs text-sub">v{m.version}</span>}
          <Tag tone={STATUS_TONE[p.status]}>{S.status[p.status] ?? p.status}</Tag>
        </div>
        <p className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
          <code>{p.id}</code>
          {m?.author && ` · ${m.author}`}
          {m?.description && <span className="block">{m.description}</span>}
        </p>
      </div>
      {p.error && <Notice tone="danger">{p.error}</Notice>}

      {m && (
        <>
          <fieldset className="flex min-w-0 flex-col">
            <legend className="text-xs font-medium text-sub">{S.adminRequested}</legend>
            {m.permissions.length === 0 && <span className="text-sm text-sub">—</span>}
            {m.permissions.map((perm) => (
              <label key={perm} className="flex min-h-8 items-center gap-2 text-sm text-ink pointer-coarse:min-h-11">
                <input
                  type="checkbox"
                  checked={granted.has(perm)}
                  onChange={(e) => {
                    const next = new Set(granted)
                    if (e.target.checked) next.add(perm)
                    else next.delete(perm)
                    setGranted(next)
                  }}
                />
                <span>
                  <code className="text-xs">{perm}</code> <span className="text-xs text-sub">{S.permissionHelp[perm] ?? ''}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
            {!!m.commands?.length && (
              <span className="block">
                {S.adminCommands}: {m.commands.map((c) => c.title).join(', ')}
              </span>
            )}
            {!!m.blocks?.length && (
              <span className="block">
                {S.adminBlocks}: {m.blocks.map((b) => b.title).join(', ')}
              </span>
            )}
            <span className="block">
              {S.adminHash}: <code>{p.hash?.slice(0, 16)}…</code>
            </span>
            {p.install?.approvedAt && <span className="block">{S.adminApprovedBy(p.install.approvedByName, fmt(p.install.approvedAt))}</span>}
          </p>
        </>
      )}

      <div className="flex flex-wrap gap-2">
        {m && p.hash && p.status !== 'enabled' && (
          <Button size="sm" disabled={busy} onClick={() => void onApprove()}>
            {p.status === 'needs-reapproval' ? S.adminReapprove : S.adminApprove}
          </Button>
        )}
        {p.status === 'enabled' && (
          <Button size="sm" disabled={busy} onClick={() => disable.mutate(p.id, { onError: (err) => setMsg({ text: errText(err), error: true }) })}>
            {S.adminDisable}
          </Button>
        )}
        {p.install && (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void onRemove()}>
            {S.adminRemove}
          </Button>
        )}
      </div>
      {msg && <Notice tone={msg.error ? 'danger' : 'info'}>{msg.text}</Notice>}
    </li>
  )
}

export function AdminPluginsSection() {
  const enabled = usePluginsEnabled()
  const q = useAdminPlugins(enabled)
  if (!enabled) return null
  if (q.isLoading) return <Spinner />
  if (q.isError || !q.data) return <Notice tone="danger">{errText(q.error)}</Notice>
  const intro = S.adminIntro(q.data.pluginsDir)
  if (q.data.plugins.length === 0) return <EmptyState icon={<PlugIcon size={20} />} title={S.adminEmpty} hint={intro} />
  return (
    <>
      <Group>
        <ul>
          {q.data.plugins.map((p) => (
            <PluginRow key={`${p.id}:${p.hash ?? ''}`} p={p} />
          ))}
        </ul>
      </Group>
      <p className="mt-2 px-4 text-xs leading-relaxed text-sub">{intro}</p>
    </>
  )
}
