import { useState } from 'react'
import { Link } from 'react-router'
import { ApiError } from '../api'
import { useRemoveGuests, useWorkspaceGuests } from '../pageAccessApi'
import { levelLabel } from '../lib/pageAccess'
import { useT } from '../i18n'
import { ConfirmPopover } from './ConfirmPopover'
import { UserMinusIcon } from './Icons'
import { Spinner } from './Spinner'
import { WorkspaceAvatar } from './WorkspaceAvatar'
import { Button } from './ui/Button'
import { Group } from './ui/Group'
import { Notice } from './ui/Notice'

// Guests of a workspace (docs/adr/1252-*): people outside it who were given some pages.
// Owners and admins see them with their pages and remove several at once.

const PAGES_SHOWN = 3

export function GuestsPanel({ wsId }: { wsId: string }) {
  const t = useT()
  const guests = useWorkspaceGuests(wsId)
  const remove = useRemoveGuests(wsId)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const list = guests.data ?? []
  // Drop selections of guests that are gone (removed elsewhere, or their last page was taken away).
  const picked = list.filter((g) => selected.has(g.userId)).map((g) => g.userId)
  const all = list.length > 0 && picked.length === list.length

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const doRemove = () => {
    setConfirm(false)
    setError(null)
    remove.mutate(picked, {
      onSuccess: () => setSelected(new Set()),
      onError: (e) => setError(e instanceof ApiError ? e.message : t('guests.removeFailed')),
    })
  }

  return (
    <div className="mt-6">
      <Group
        title={t('guests.title')}
        count={guests.data ? list.length : undefined}
        testId="guests"
        action={
          picked.length > 0 && (
            <ConfirmPopover
              open={confirm}
              onCancel={() => setConfirm(false)}
              onConfirm={doRemove}
              message={t('guests.removeConfirm', { count: picked.length })}
              confirmLabel={t('guests.removeSelected', { count: picked.length })}
            >
              <Button size="sm" variant="danger" busy={remove.isPending} icon={<UserMinusIcon size={14} />} onClick={() => setConfirm(true)}>
                {t('guests.removeSelected', { count: picked.length })}
              </Button>
            </ConfirmPopover>
          )
        }
      >
        {guests.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner size={18} />
          </div>
        ) : guests.isError ? (
          <p className="px-2 py-6 text-center text-sm text-red-600">
            {guests.error instanceof ApiError ? guests.error.message : t('common.unknownError')}
          </p>
        ) : list.length === 0 ? (
          <p className="px-2 py-2 text-sm text-sub">{t('guests.empty')}</p>
        ) : (
          <>
            {list.length > 1 && (
              <label className="nd-row cursor-pointer text-sub!">
                <input
                  type="checkbox"
                  checked={all}
                  onChange={() => setSelected(all ? new Set() : new Set(list.map((g) => g.userId)))}
                  aria-label={t('guests.selectAll')}
                />
                {t('guests.selectAll')}
              </label>
            )}
            <ul>
              {list.map((g) => {
                const shown = g.pages.slice(0, PAGES_SHOWN)
                const more = g.pages.length - shown.length
                return (
                  <li key={g.userId}>
                    <label className="nd-row cursor-pointer py-1.5!">
                      <input
                        type="checkbox"
                        checked={selected.has(g.userId)}
                        onChange={() => toggle(g.userId)}
                        aria-label={t('guests.select', { name: g.name || g.email })}
                      />
                      <WorkspaceAvatar name={g.name || g.email} size={28} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{g.name || g.email}</span>
                        <span className="truncate text-xs leading-4 text-sub">{g.email}</span>
                        <span className="mt-1 flex flex-wrap gap-1">
                          {shown.map((p) => (
                            <Link
                              key={p.pageId}
                              to={`/w/${wsId}/p/${p.pageId}`}
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex max-w-full items-center gap-1 rounded-sm bg-hover px-1.5 py-0.5 text-xs text-ink hover:bg-active pointer-coarse:min-h-8"
                            >
                              <span className="truncate">{p.title || t('common.untitled')}</span>
                              <span className="shrink-0 text-sub">· {levelLabel(p.level)}</span>
                            </Link>
                          ))}
                          {more > 0 && <span className="px-1 py-0.5 text-xs text-sub">{t('guests.morePages', { count: more })}</span>}
                        </span>
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </Group>
      <p className="mt-2 px-4 text-xs leading-relaxed text-sub">{t('guests.desc')}</p>
      {error && (
        <div className="mt-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
    </div>
  )
}
