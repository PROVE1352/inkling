import { useState } from 'react'
import { useBanIp, useIpBans, useUnbanIp } from '../../api'
import { t, useT } from '../../i18n'
import { PlusIcon } from '../Icons'
import { Modal } from '../Modal'
import { Pager, paginate } from '../Pager'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { Field, Input } from '../ui/Field'
import { Group, RowText } from '../ui/Group'
import { Notice } from '../ui/Notice'
import { errMsg, fmtDateTime, Foot, Tag, withCode } from './adminParts'

const PER_PAGE = 10
const FILTER_FROM = 6

/** Addresses kept out after too many wrong passwords, lifting a ban and banning by hand. */
export function AdminBans() {
  useT()
  const bans = useIpBans(true)
  const unban = useUnbanIp()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)

  const data = bans.data
  const all = data?.bans ?? []
  const q = query.trim().toLowerCase()
  const view = paginate(
    all.filter((b) => !q || b.ip.toLowerCase().includes(q) || b.reason.toLowerCase().includes(q)),
    page,
    PER_PAGE,
  )

  return (
    <>
      {msg && (
        <div className="mb-4">
          <Notice tone={msg.error ? 'danger' : 'info'}>{msg.text}</Notice>
        </div>
      )}
      <Group
        title={t('admin.bannedIps')}
        count={all.filter((b) => b.active).length}
        action={
          <Button size="sm" icon={<PlusIcon size={14} />} onClick={() => setAdding(true)}>
            {t('admin.manualBan')}
          </Button>
        }
      >
        {all.length >= FILTER_FROM && (
          <Input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
            placeholder={t('admin.searchBans')}
            aria-label={t('admin.searchBans')}
            className="mb-1"
          />
        )}
        {bans.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner size={18} />
          </div>
        ) : view.items.length === 0 ? (
          <p className="px-2 py-2 text-sm text-sub">{t(q ? 'admin.noSearchResults' : 'admin.noBans')}</p>
        ) : (
          <ul>
            {view.items.map((b) => (
              <li key={b.id} className="nd-row py-2!">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-2">
                    <code className={`truncate font-mono text-sm ${b.active ? 'text-ink' : 'text-sub'}`}>{b.ip}</code>
                    {b.active ? <Tag tone="bad">{t('admin.banActive')}</Tag> : <Tag>{t('admin.banEnded')}</Tag>}
                  </span>
                  <span className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
                    {[b.reason, b.failures > 0 && t('admin.failures', { count: b.failures })].filter(Boolean).join(' · ')}
                  </span>
                  <span className="text-xs leading-5 text-sub">
                    {fmtDateTime(b.createdAt)} → {fmtDateTime(b.bannedUntil)}
                  </span>
                </span>
                {b.active && (
                  <Button
                    size="sm"
                    aria-label={`${t('admin.unban')}: ${b.ip}`}
                    onClick={() => unban.mutate(b.id, { onError: (err) => setMsg({ text: errMsg(err, t('admin.unbanFailed')), error: true }) })}
                  >
                    {t('admin.unban')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Group>
      <Pager page={view.page} pageCount={view.pageCount} onChange={setPage} />
      {data && (
        <>
          <Group title={t('admin.banRules')} className="mt-6">
            <div className="nd-row py-2!">
              <RowText title={t('admin.yourIp')} sub={data.yourIpAllowlisted ? t('admin.allowlisted') : undefined} />
              <code className="shrink-0 text-xs text-ink">{data.yourIp}</code>
            </div>
            <p className="px-2 py-1.5 text-xs leading-relaxed text-sub [overflow-wrap:anywhere]">
              {withCode(t('admin.allowlistLabel'), 'ALLOWLIST_IPS')} <span className="text-ink">{data.allowlist.length ? data.allowlist.join(', ') : t('common.none')}</span>
            </p>
          </Group>
          <Foot>
            {t('admin.banPolicy', {
              window: data.policy.windowMinutes,
              failures: data.policy.maxFailures,
              ban: data.policy.banMinutes,
              maxHours: data.policy.banMaxHours,
              accountFailures: data.policy.accountFailures,
            })}
          </Foot>
        </>
      )}
      {adding && (
        <BanDialog
          yourIp={data?.yourIp}
          onClose={() => setAdding(false)}
          onDone={(text) => {
            setAdding(false)
            setMsg({ text })
          }}
        />
      )}
    </>
  )
}

function BanDialog({ yourIp, onClose, onDone }: { yourIp?: string; onClose: () => void; onDone: (text: string) => void }) {
  const banIp = useBanIp()
  const [ip, setIp] = useState('')
  const [minutes, setMinutes] = useState('60')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const mine = !!yourIp && ip.trim() === yourIp

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    banIp.mutate(
      { ip: ip.trim(), minutes: Math.max(1, Number(minutes) || 60), reason: reason.trim() || undefined },
      {
        onSuccess: (r) => onDone(t('admin.banned', { ip: r.ip, date: fmtDateTime(r.bannedUntil) })),
        onError: (err) => setError(errMsg(err, t('admin.banFailed'))),
      },
    )
  }

  return (
    <Modal open onClose={onClose} title={t('admin.manualBan')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t('admin.ipLabel')} error={mine ? t('admin.ownIpBlocked') : undefined}>
          <Input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.7" spellCheck={false} autoFocus className="font-mono" />
        </Field>
        <Field label={t('admin.banMinutes')}>
          <Input type="number" min={1} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        </Field>
        <Field label={t('admin.memo')}>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" busy={banIp.isPending} disabled={!ip.trim() || mine}>
            {t('admin.manualBan')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
