import { useAdminRevokeUserTokens, useAdminUserTokens } from '../apiTokens'
import { useT } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { XIcon } from './Icons'
import { Spinner } from './Spinner'
import { Button, IconButton } from './ui/Button'

/**
 * Admin › Users: a member's personal API tokens (docs/adr/1201-*), under their row. Loaded when opened (one request
 * per opened row, not per listed user); "Revoke all" cuts every script of that account at once.
 */
export function AdminUserTokens({ userId, name, onClose }: { userId: string; name: string; onClose: () => void }) {
  const t = useT()
  const tokens = useAdminUserTokens(userId, true)
  const revoke = useAdminRevokeUserTokens()
  const list = tokens.data ?? []
  return (
    <div className="mb-2 ml-12 mr-2 flex items-start gap-2 rounded-md bg-hover py-1.5 pl-3 pr-1.5 text-sm" data-testid="admin-user-tokens-list">
      <div className="min-w-0 flex-1 py-1">
        {tokens.isLoading ? (
          <Spinner size={14} />
        ) : list.length === 0 ? (
          <p className="text-sub">{t('admin.tokensNone')}</p>
        ) : (
          <>
            <ul className="text-ink">
              {list.map((x) => (
                <li key={x.prefix} className="[overflow-wrap:anywhere]">
                  {x.name} <code className="text-xs text-sub">{x.prefix}…</code>
                </li>
              ))}
            </ul>
            <Button
              size="sm"
              variant="danger"
              className="-ml-2.5 mt-1"
              busy={revoke.isPending}
              onClick={() => void askConfirm(t('admin.tokensRevokeConfirm', { name }), t('admin.tokensRevokeAll', { count: list.length })).then((ok) => ok && revoke.mutate(userId))}
            >
              {t('admin.tokensRevokeAll', { count: list.length })}
            </Button>
          </>
        )}
      </div>
      <IconButton label={t('common.close')} onClick={onClose}>
        <XIcon size={14} />
      </IconButton>
    </div>
  )
}
