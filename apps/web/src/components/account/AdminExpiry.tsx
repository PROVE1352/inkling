import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, api, qk } from '../../api'
import { useT } from '../../i18n'
import { askConfirm } from '../../lib/confirm'
import { Tag } from '../admin/adminParts'
import { Button } from '../ui/Button'

/**
 * Admin › Users: an account's deletion date (ACCOUNT_LIFETIME_DAYS, docs/adr/2515-*) and "Lift
 * expiry" (PATCH /api/admin/users/:id/expiry with null). Moving the date is an API-only operation.
 */
export function AdminExpiry({ userId, expiresAt }: { userId: string; expiresAt: string }) {
  const t = useT()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const d = new Date(expiresAt)
  const p = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`

  const lift = async () => {
    if (!(await askConfirm(t('accountLifecycle.liftConfirm', { date }), t('accountLifecycle.lift'), { tone: 'plain' }))) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/admin/users/${userId}/expiry`, { method: 'PATCH', body: JSON.stringify({ expiresAt: null }) })
      await qc.invalidateQueries({ queryKey: qk.adminUsers })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('accountLifecycle.liftFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-x-2" data-testid="admin-expiry">
      <Tag tone="warn">{t('accountLifecycle.adminExpires', { date })}</Tag>
      <Button size="sm" variant="quiet" busy={busy} onClick={() => void lift()}>
        {t('accountLifecycle.lift')}
      </Button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  )
}
