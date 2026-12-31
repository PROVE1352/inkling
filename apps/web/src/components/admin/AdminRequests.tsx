import { useState } from 'react'
import type { ResetRequestDTO } from '@inkling/shared'
import { useAuthMode, useDismissResetRequest, useResetRequests } from '../../api'
import { t, useT } from '../../i18n'
import { delegatedDisplayName } from '../../pages/Login'
import { KeyIcon } from '../Icons'
import { Pager, paginate } from '../Pager'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { Group } from '../ui/Group'
import { errMsg, fmtDateTime, Foot, Tag } from './adminParts'
import { useIssueCredential } from './useIssueCredential'

const PER_PAGE = 10

/** Password reset requests: the waiting ones first with what can be done, then the ones that were dealt with. */
export function AdminRequests() {
  useT()
  const mode = useAuthMode()
  const requests = useResetRequests(true)
  const dismiss = useDismissResetRequest()
  const cred = useIssueCredential()
  const [page, setPage] = useState(1)
  const all = requests.data ?? []
  const pending = all.filter((r) => r.status === 'pending')
  const view = paginate(
    all.filter((r) => r.status !== 'pending'),
    page,
    PER_PAGE,
  )

  const row = (r: ResetRequestDTO) => {
    const slot = `req:${r.id}`
    // OIDC-created accounts have no password here either (docs/adr/1161-*)
    const external = r.origin !== 'local'
    const service = r.origin === 'oidc' ? (mode.data?.oidc?.name ?? 'SSO') : delegatedDisplayName(mode.data?.delegatedName)
    const open = r.status === 'pending'
    const who = { id: r.userId, email: r.email, name: r.name }
    return (
      <li key={r.id} className="flex flex-col">
        <div className="flex flex-col gap-2 px-2 py-2">
          <div className="flex flex-col">
            <span className="flex min-w-0 items-center gap-1.5 text-[length:var(--nd-row-text)] leading-5">
              <span className={`truncate ${open ? 'text-ink' : 'text-sub'}`}>{r.name}</span>
              {external && <Tag>{service}</Tag>}
              {!open && <Tag>{t(r.status === 'resolved' ? 'admin.reqResolved' : 'admin.reqDismissed')}</Tag>}
              <span className="ml-auto shrink-0 text-xs text-sub">{fmtDateTime(r.createdAt)}</span>
            </span>
            <span className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
              {r.email}
              {r.ip && ` · IP ${r.ip}`}
            </span>
            {!open && (
              <span className="text-xs leading-5 text-sub">
                {t(r.status === 'resolved' ? 'admin.resolvedBy' : 'admin.dismissedBy', { name: r.resolvedByName ?? '—', date: fmtDateTime(r.resolvedAt) })}
              </span>
            )}
          </div>
          {r.note && <p className="whitespace-pre-wrap rounded-md bg-hover px-2.5 py-1.5 text-sm text-ink [overflow-wrap:anywhere]">{r.note}</p>}
          {open && external && <p className="text-xs leading-relaxed text-sub">{t('admin.delegatedReset', { name: service })}</p>}
          {open && (
            <div className="flex flex-wrap gap-2">
              {!external && (
                <>
                  <Button size="sm" variant="primary" disabled={cred.busy} onClick={() => void cred.issue(who, 'reset-code', slot)}>
                    {t('admin.issueResetCode')}
                  </Button>
                  <Button size="sm" disabled={cred.busy} onClick={() => void cred.issue(who, 'temp-password', slot)}>
                    {t('admin.issueTempPassword')}
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  dismiss.mutate(r.id, { onError: (err) => cred.setMsg({ slot, text: errMsg(err, t('admin.actionFailed')), error: true }) })
                }
              >
                {t('admin.dismiss')}
              </Button>
            </div>
          )}
        </div>
        {cred.under(slot)}
      </li>
    )
  }

  const hint = `${t('admin.requestsHint')}${mode.data?.mailEnabled ? ` ${t('admin.requestsHintMail')}` : ''}`
  if (requests.isLoading) return <Spinner size={18} />
  if (all.length === 0) return <EmptyState icon={<KeyIcon size={20} />} title={t('admin.noRequests')} hint={hint} />
  return (
    <div className="flex flex-col gap-5">
      {pending.length > 0 && (
        <Group title={t('admin.reqPending')} count={pending.length} testId="reset-requests">
          <ul>{pending.map(row)}</ul>
        </Group>
      )}
      {view.items.length > 0 && (
        <div>
          <Group title={t('admin.reqDone')} count={all.length - pending.length}>
            <ul>{view.items.map(row)}</ul>
          </Group>
          <Pager page={view.page} pageCount={view.pageCount} onChange={setPage} />
        </div>
      )}
      <Foot>{hint}</Foot>
    </div>
  )
}
