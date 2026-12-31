import { useEffect, useState } from 'react'
import type { PageLimitPersonDTO, RoleDTO, WorkspaceDTO } from '@inkling/shared'
import { ApiError } from '../api'
import { useT } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { fetchLimitChange, useCreateRole, useLimitChange, usePageLimit, useRoles, useSetPageLimit } from '../rolesApi'
import { XIcon } from './Icons'
import { Spinner } from './Spinner'

// "Who can see it" in the share dialog (docs/adr/3012-*): everyone in the workspace, or only some roles. What a change
// does is said before it is made: how many people no longer see the page and which public links go off.

const say = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)
const names = (people: Pick<PageLimitPersonDTO, 'name'>[], more: (n: number) => string) =>
  people.slice(0, 5).map((p) => p.name).join(', ') + (people.length > 5 ? ` ${more(people.length - 5)}` : '')

export function ShareLimit({ pageId, ws }: { pageId: string; ws: WorkspaceDTO }) {
  const t = useT()
  const limit = usePageLimit(pageId)
  const roles = useRoles(ws.id)
  const save = useSetPageLimit(pageId, ws.id)
  const create = useCreateRole(ws.id)
  const manager = ws.role === 'owner' || ws.role === 'admin'

  // what is being chosen: undefined = as it is, null = everyone, else roles
  const [draft, setDraft] = useState<string[] | null | undefined>(undefined)
  const [name, setName] = useState('')
  const [showPeople, setShowPeople] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setDraft(undefined)
    setError(null)
  }, [pageId])

  const own = limit.data?.own?.roleIds ?? null
  const chosen = draft === undefined ? own : draft
  const same = JSON.stringify([...(chosen ?? ['*'])].sort()) === JSON.stringify([...(own ?? ['*'])].sort())
  const input = !same && (chosen === null || chosen.length > 0) ? { roleIds: chosen } : null
  const change = useLimitChange(pageId, input)

  if (limit.isLoading || roles.isLoading) {
    return (
      <div className="flex justify-center py-3">
        <Spinner size={16} />
      </div>
    )
  }
  if (!limit.data || !roles.data) return <p className="text-xs text-red-600">{say(limit.error ?? roles.error, t('roles.loadFailed'))}</p>

  const l = limit.data
  const all = roles.data
  const list = (ids: string[]) => ids.map((id) => all.find((r) => r.id === id)?.name).filter(Boolean).join(', ') || t('roles.nobody')
  const more = (n: number) => t('roles.andMore', { count: n })
  const waiting = (emails: string[]) => t('roles.waiting', { count: emails.length, names: names(emails.map((name) => ({ name })), more) })
  const toggle = (id: string) => {
    setError(null)
    setDraft((d) => {
      const now = (d === undefined ? own : d) ?? []
      return now.includes(id) ? now.filter((x) => x !== id) : [...now, id]
    })
  }
  const apply = () => {
    if (!input) return
    setError(null)
    save.mutate(input, { onSuccess: () => setDraft(undefined), onError: (e) => setError(say(e, t('roles.saveFailed'))) })
  }
  const drop = async (id: string) => {
    setError(null)
    try {
      const c = await fetchLimitChange(pageId, { drop: id })
      const text = c.gain.length ? t('roles.dropGain', { count: c.gain.length, names: names(c.gain, more) }) : t('roles.dropSame')
      if (await askConfirm(text, t('roles.drop'), { tone: 'plain', primary: 'cancel' })) await save.mutateAsync({ drop: id })
    } catch (e) {
      setError(say(e, t('roles.saveFailed')))
    }
  }
  const make = () => {
    const n = name.trim()
    if (!n) return
    setError(null)
    create.mutate({ name: n }, { onSuccess: (r) => (setName(''), toggle(r.id)), onError: (e) => setError(say(e, t('roles.saveFailed'))) })
  }

  const some = chosen !== null
  return (
    <div className="flex flex-col gap-2" data-testid="share-limit">
      {l.canManage ? (
        <div className="flex gap-1 rounded-lg bg-hover p-1" role="radiogroup" aria-label={t('roles.whoSees')}>
          {([false, true] as const).map((v) => (
            <button
              key={String(v)}
              type="button"
              role="radio"
              aria-checked={some === v}
              onClick={() => (setError(null), setDraft(v ? (own ?? []) : null))}
              className={`min-h-9 flex-1 rounded-md px-3 text-sm transition-colors duration-150 pointer-coarse:min-h-11 ${
                some === v ? 'bg-app font-medium text-ink shadow-sm' : 'text-sub hover:text-ink'
              }`}
            >
              {t(v ? 'roles.someRoles' : 'roles.everyone')}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-ink">{some ? t('roles.onlyThese', { roles: list(chosen) }) : t('roles.everyone')}</p>
      )}

      {l.canManage && some && (
        <div className="rounded-lg bg-hover p-1">
          {all.length === 0 && !manager && <p className="px-2 py-2 text-xs text-sub">{t('roles.noneYet')}</p>}
          <ul className="max-h-52 overflow-y-auto">
            {all.map((r) => (
              <RoleChoice key={r.id} role={r} on={chosen.includes(r.id)} onToggle={() => toggle(r.id)} />
            ))}
          </ul>
          {manager && (
            <div className="flex items-center gap-1 px-1 py-1">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    make()
                  }
                }}
                maxLength={60}
                placeholder={t('roles.newName')}
                aria-label={t('roles.newName')}
                className="min-h-8 min-w-0 flex-1 rounded-md bg-app px-2 text-sm text-ink placeholder:text-sub focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:min-h-11"
              />
              <button
                type="button"
                onClick={make}
                disabled={!name.trim() || create.isPending}
                className="min-h-8 shrink-0 rounded-md px-3 text-sm text-ink hover:bg-app disabled:opacity-50 pointer-coarse:min-h-11"
              >
                {t('roles.make')}
              </button>
            </div>
          )}
        </div>
      )}

      {l.kept.map((k) => (
        <div key={k.id} className="flex items-center gap-2 text-xs text-sub">
          <span className="min-w-0 flex-1">{t('roles.kept', { roles: list(k.roleIds) })}</span>
          {l.canManage && (
            <button type="button" onClick={() => void drop(k.id)} disabled={save.isPending} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-ink hover:bg-hover pointer-coarse:min-h-11">
              <XIcon size={12} />
              {t('roles.drop')}
            </button>
          )}
        </div>
      ))}
      {l.above.map((a, i) => (
        <p key={i} className="text-xs text-sub">
          {t('roles.above', { title: a.title || t('common.untitled'), roles: list(a.roleIds) })}
        </p>
      ))}

      {some && chosen.length === 0 && draft !== undefined && <p className="text-xs text-sub">{t('roles.pickOne')}</p>}
      {input && change.data && (
        <div className="flex flex-col gap-1 rounded-lg bg-hover px-3 py-2 text-xs text-ink" role="status" data-testid="limit-change">
          {change.data.losesYou ? (
            <p>{t('roles.losesYou')}</p>
          ) : (
            <>
              <p>
                {change.data.lose.length > 0
                  ? t('roles.lose', { count: change.data.lose.length, names: names(change.data.lose, more) })
                  : change.data.gain.length > 0
                    ? t('roles.gain', { count: change.data.gain.length, names: names(change.data.gain, more) })
                    : t('roles.sameSee')}
              </p>
              {chosen !== null && change.data.links > 0 && <p>{t('roles.linksOff', { count: change.data.links })}</p>}
              {chosen !== null && change.data.charts > 0 && <p>{t('roles.chartsOff', { count: change.data.charts })}</p>}
              {chosen !== null && change.data.invited.length > 0 && <p>{waiting(change.data.invited)}</p>}
              {chosen !== null && change.data.withdrawn.length > 0 && (
                <p>{t('roles.withdrawn', { count: change.data.withdrawn.length, names: names(change.data.withdrawn.map((name) => ({ name })), more) })}</p>
              )}
              {chosen !== null && change.data.inPublicFolder && <p>{t('roles.leavesPublicFolder')}</p>}
              {chosen !== null && change.data.first && <p className="text-sub">{t('roles.first')}</p>}
            </>
          )}
        </div>
      )}
      {input && change.isError && <p className="text-xs text-red-600">{say(change.error, t('roles.loadFailed'))}</p>}
      {draft !== undefined && !same && (
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setDraft(undefined)} className="min-h-9 rounded-md px-3 text-sm text-sub hover:bg-hover hover:text-ink pointer-coarse:min-h-11">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={!input || !change.data || change.data.losesYou || save.isPending}
            className="flex min-h-9 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60 pointer-coarse:min-h-11"
          >
            {save.isPending && <Spinner size={14} className="border-white/40 border-t-white" />}
            {t('roles.apply')}
          </button>
        </div>
      )}
      {error && (
        <p className="text-xs text-red-600" role="alert">
          {error}
        </p>
      )}

      {same && (
        <div className="text-xs text-sub">
          <button type="button" onClick={() => setShowPeople((v) => !v)} aria-expanded={showPeople} className="rounded underline-offset-2 hover:text-ink hover:underline pointer-coarse:min-h-11">
            {t('roles.nowSee', { count: l.people.length })}
          </button>
          {showPeople && <p className="mt-1">{l.people.map((p) => (p.guest ? `${p.name} (${t('guest.badge')})` : p.name)).join(', ')}</p>}
          {showPeople && own !== null && !!l.invited?.length && <p className="mt-1">{waiting(l.invited)}</p>}
        </div>
      )}
    </div>
  )
}

function RoleChoice({ role, on, onToggle }: { role: RoleDTO; on: boolean; onToggle: () => void }) {
  const t = useT()
  return (
    <li>
      <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-ink hover:bg-app pointer-coarse:min-h-11">
        <input type="checkbox" checked={on} onChange={onToggle} />
        <span className="min-w-0 flex-1 truncate">{role.name}</span>
        <span className="shrink-0 text-xs text-sub">{t('roles.members', { count: role.memberIds.length })}</span>
      </label>
    </li>
  )
}
