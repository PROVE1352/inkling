import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import type { WorkspaceDTO } from '@inkling/shared'
import { ApiError, api, qk, useWorkspaceRestoreDays } from '../../api'
import { useT } from '../../i18n'
import { Modal } from '../Modal'
import { Button } from '../ui/Button'
import { Field, Input } from '../ui/Field'
import { Notice } from '../ui/Notice'

/**
 * Leaving a workspace you are the only member of (docs/adr/2513-*): it is deleted at once with its
 * pages and files, without the restore window. Confirmed with the workspace's name, as a deletion
 * is. The restorable deletion stays one click away.
 */
export function LeaveAloneModal({
  wsId,
  workspace,
  meId,
  onClose,
  onDelete,
}: {
  wsId: string
  workspace: WorkspaceDTO
  meId: string
  onClose: () => void
  /** The restorable deletion instead. */
  onDelete: () => void
}) {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const restoreDays = useWorkspaceRestoreDays()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const leave = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api<void>(`/api/workspaces/${wsId}/members/${meId}`, { method: 'DELETE', body: JSON.stringify({ name }) })
      onClose()
      qc.invalidateQueries({ queryKey: qk.workspaces })
      navigate('/', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('wsDanger.leaveFailed'))
      setBusy(false)
    }
  }

  return (
    <Modal open onClose={onClose} title={t('wsDanger.aloneTitle')}>
      <form onSubmit={leave} className="flex flex-col gap-4" data-testid="leave-alone">
        <p className="text-sm font-medium text-red-600">{t('accountLifecycle.leaveAloneBody')}</p>
        <Field label={t('accountLifecycle.typeName', { name: workspace.name })}>
          <Input type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <Button variant="quiet" className="-ml-3 self-start text-left" onClick={onDelete}>
          {t('accountLifecycle.deleteRestorable', { days: restoreDays })}
        </Button>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="dangerFill" busy={busy} disabled={name.trim() !== workspace.name}>
            {t('accountLifecycle.leaveAndDelete')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * "Delete now" next to Restore in the deleted workspaces list (docs/adr/2513-*): the workspace goes
 * for good, which also frees its place under a workspace limit. Confirmed with the name.
 */
export function PurgeDeletedButton({ ws }: { ws: { id: string; name: string } }) {
  const t = useT()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const purge = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api<void>(`/api/workspaces/${ws.id}/permanent`, { method: 'DELETE', body: JSON.stringify({ name }) })
      setOpen(false)
      qc.invalidateQueries({ queryKey: qk.deletedWorkspaces })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('accountLifecycle.purgeFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="danger"
        onClick={() => {
          setName('')
          setError(null)
          setOpen(true)
        }}
        data-testid="purge-deleted"
      >
        {t('accountLifecycle.purgeNow')}
      </Button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={t('accountLifecycle.purgeTitle', { name: ws.name })}>
          <form onSubmit={purge} className="flex flex-col gap-4">
            <p className="text-sm font-medium text-red-600">{t('accountLifecycle.purgeBody')}</p>
            <Field label={t('accountLifecycle.typeName', { name: ws.name })}>
              <Input type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            </Field>
            {error && <Notice tone="danger">{error}</Notice>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
              <Button type="submit" variant="dangerFill" busy={busy} disabled={name.trim() !== ws.name}>
                {t('accountLifecycle.purgeConfirm')}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
