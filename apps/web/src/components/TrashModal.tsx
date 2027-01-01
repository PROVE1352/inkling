import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useAuthMode, usePurgePage, useRestorePage, useTrash, useWorkspaceSettings } from '../api'
import { PageIconGlyph } from './PageIconGlyph'
import { relativeTime } from '../lib/time'
import { ConfirmPopover } from './ConfirmPopover'
import { RestoreIcon, TrashIcon } from './Icons'
import { Modal } from './Modal'
import { Spinner } from './Spinner'
import { Button, IconButton } from './ui/Button'
import { EmptyState } from './ui/EmptyState'
import { RowText } from './ui/Group'
import { useT } from '../i18n'

export function TrashModal({
  open,
  onClose,
  wsId,
}: {
  open: boolean
  onClose: () => void
  wsId: string
}) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const trash = useTrash(wsId, open)
  const restore = useRestorePage(wsId)
  const purge = usePurgePage(wsId)
  // how long the workspace keeps them, and at most as long as the server does (docs/adr/2525-*)
  const settings = useWorkspaceSettings(open ? wsId : '').data?.settings
  const mode = useAuthMode().data
  const days = settings && mode && Math.min(settings.trashRetentionDays, mode.limits?.trashDays ?? Infinity)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const currentPageId = location.pathname.match(/\/p\/([^/]+)/)?.[1]

  const doPurge = (id: string) => {
    setConfirmId(null)
    purge.mutate(id, {
      onSuccess: () => {
        if (currentPageId === id) navigate(`/w/${wsId}`)
      },
    })
  }

  const items = trash.data ?? []

  return (
    <Modal open={open} onClose={onClose} title={t('trash.title')} size="md">
      {items.length > 0 && days && <p className="mb-2 text-xs text-sub">{t('trash.keptDays', { days })}</p>}
      {trash.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : items.length === 0 ? (
        <EmptyState icon={<TrashIcon size={20} />} title={t('trash.empty')} />
      ) : (
        <ul className="nd-scroll -mx-2 max-h-[65dvh]">
          {items.map((page) => (
            <li key={page.id} className="nd-row nd-row-press">
              <span className="flex w-5 shrink-0 justify-center leading-none text-sub">
                <PageIconGlyph page={page} size={16} />
              </span>
              <RowText
                title={page.title || t('common.untitled')}
                sub={t('trash.deletedAt', { when: relativeTime(page.deletedAt ?? page.updatedAt) })}
              />
              <Button size="sm" icon={<RestoreIcon size={14} />} onClick={() => restore.mutate(page.id)}>
                {t('common.restore')}
              </Button>
              {/* what cannot be undone is one step further away: an icon, and a question */}
              <ConfirmPopover
                open={confirmId === page.id}
                onCancel={() => setConfirmId(null)}
                onConfirm={() => doPurge(page.id)}
                message={t('trash.purgeConfirm')}
                confirmLabel={t('trash.purge')}
              >
                <IconButton label={t('trash.purge')} onClick={() => setConfirmId(page.id)}>
                  <TrashIcon size={15} />
                </IconButton>
              </ConfirmPopover>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
