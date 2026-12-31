import { useState } from 'react'
import type { MemberDTO, RoleDTO, WorkspaceDTO } from '@inkling/shared'
import { ApiError, useMembers } from '../api'
import { useT } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { useCreateRole, useDeleteRole, useRoles, useSetMemberRoles, useUpdateRole } from '../rolesApi'
import { ChevronDownIcon, TrashIcon } from './Icons'
import { Group } from './SettingsRows'
import { Spinner } from './Spinner'

// Roles, under the members of the workspace settings (docs/adr/3012-*). Owners and admins make them and give them out;
// every member may see which there are and who has them. Pages are named only where the reader sees them.

const say = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

export function RolesPanel({ ws, manage }: { ws: WorkspaceDTO; manage: boolean }) {
  const t = useT()
  const roles = useRoles(ws.id)
  const members = useMembers(ws.id)
  const create = useCreateRole(ws.id)
  const [name, setName] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const list = roles.data ?? []
  if (!manage && !list.length) return null
  const make = () => {
    const n = name.trim()
    if (!n) return
    setError(null)
    create.mutate({ name: n }, { onSuccess: (r) => (setName(''), setOpen(r.id)), onError: (e) => setError(say(e, t('roles.saveFailed'))) })
  }
  return (
    <div data-testid="roles-panel" className="mt-8">
      <Group title={t('roles.title')} desc={t('roles.desc')}>
        {roles.isLoading && (
          <div className="flex justify-center py-3">
            <Spinner size={16} />
          </div>
        )}
        {list.map((r) => (
          <RoleRow key={r.id} role={r} ws={ws} manage={manage} members={members.data ?? []} open={open === r.id} onOpen={() => setOpen(open === r.id ? null : r.id)} onError={setError} />
        ))}
        {manage && (
          <div className="flex items-center gap-2 px-4 py-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) make()
              }}
              maxLength={60}
              placeholder={t('roles.newName')}
              aria-label={t('roles.newName')}
              className="min-h-9 min-w-0 flex-1 rounded-md bg-hover px-2.5 text-sm text-ink placeholder:text-sub focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-h-11"
            />
            <button type="button" onClick={make} disabled={!name.trim() || create.isPending} className="min-h-9 shrink-0 rounded-md bg-hover px-3 text-sm text-ink hover:bg-active disabled:opacity-50 pointer-coarse:min-h-11">
              {t('roles.make')}
            </button>
          </div>
        )}
      </Group>
      {error && (
        <p className="-mt-6 mb-6 px-1 text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function RoleRow({
  role,
  ws,
  manage,
  members,
  open,
  onOpen,
  onError,
}: {
  role: RoleDTO
  ws: WorkspaceDTO
  manage: boolean
  members: MemberDTO[]
  open: boolean
  onOpen: () => void
  onError: (e: string | null) => void
}) {
  const t = useT()
  const roles = useRoles(ws.id)
  const update = useUpdateRole(ws.id)
  const remove = useDeleteRole(ws.id)
  const give = useSetMemberRoles(ws.id)
  const [name, setName] = useState(role.name)
  const failed = (e: unknown) => onError(say(e, t('roles.saveFailed')))

  const rename = () => {
    const n = name.trim()
    if (!n || n === role.name) return setName(role.name)
    onError(null)
    update.mutate({ id: role.id, input: { name: n } }, { onError: (e) => (setName(role.name), failed(e)) })
  }
  const del = async () => {
    onError(null)
    const ok = await askConfirm(role.pages.length ? t('roles.deletePages', { name: role.name, count: role.pages.length }) : t('roles.deleteUnused', { name: role.name }))
    if (ok) remove.mutate(role.id, { onError: failed })
  }
  const toggle = (m: MemberDTO, on: boolean) => {
    onError(null)
    const now = (roles.data ?? []).filter((r) => r.memberIds.includes(m.id)).map((r) => r.id)
    give.mutate({ userId: m.id, roleIds: on ? [...now, role.id] : now.filter((x) => x !== role.id) }, { onError: failed })
  }

  return (
    <div>
      <button type="button" onClick={onOpen} aria-expanded={open} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-4 py-2 text-left text-sm hover:bg-hover">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ink">{role.name}</span>
          <span className="block truncate text-xs text-sub">
            {t('roles.members', { count: role.memberIds.length })} · {role.pages.length ? t('roles.pages', { count: role.pages.length }) : t('roles.unused')}
          </span>
        </span>
        <ChevronDownIcon size={14} className={`shrink-0 text-sub ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="flex flex-col gap-3 px-4 pb-3 pt-1">
          {manage && (
            <div className="flex items-center gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={rename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
                }}
                maxLength={60}
                aria-label={t('roles.name')}
                className="min-h-9 min-w-0 flex-1 rounded-md bg-hover px-2.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-h-11"
              />
              <button type="button" onClick={() => void del()} aria-label={t('roles.delete')} title={t('roles.delete')} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-red-600 hover:bg-hover pointer-coarse:h-11 pointer-coarse:w-11">
                <TrashIcon size={14} />
              </button>
            </div>
          )}
          <ul className="max-h-64 overflow-y-auto rounded-lg bg-hover p-1" aria-label={t('roles.whoHas', { name: role.name })}>
            {members
              .filter((m) => manage || role.memberIds.includes(m.id))
              .map((m) => (
                <li key={m.id}>
                  <label className={`flex min-h-9 items-center gap-2 rounded-md px-2 text-sm text-ink pointer-coarse:min-h-11 ${manage ? 'cursor-pointer hover:bg-app' : ''}`}>
                    {manage && <input type="checkbox" checked={role.memberIds.includes(m.id)} disabled={give.isPending} onChange={(e) => toggle(m, e.target.checked)} />}
                    <span className="min-w-0 flex-1 truncate">{m.name || m.email}</span>
                    {m.role !== 'member' && <span className="shrink-0 text-xs text-sub">{t('roles.seesAll')}</span>}
                  </label>
                </li>
              ))}
          </ul>
          {role.pages.length > 0 && (
            <p className="text-xs text-sub">
              {t('roles.usedBy')}{' '}
              {role.pages.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ', '}
                  <a href={`/w/${ws.id}/p/${p.id}`} className="text-ink underline underline-offset-2">
                    {p.title || t('common.untitled')}
                  </a>
                </span>
              ))}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
