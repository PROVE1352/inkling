import { useState } from 'react'
import type { SignupKeyDTO } from '@inkling/shared'
import { useAuthMode, useCreateSignupKey, useRevokeSignupKey, useSendInviteMail, useSignupKeys } from '../../api'
import { t, useT } from '../../i18n'
import { askConfirm } from '../../lib/confirm'
import { useIdMode } from '../account/useIdMode'
import { CopyIcon, KeyIcon, PlusIcon } from '../Icons'
import { Modal } from '../Modal'
import { Pager, paginate } from '../Pager'
import { useFeatureOff } from '../quota/features'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { Field, Input } from '../ui/Field'
import { Group } from '../ui/Group'
import { Notice } from '../ui/Notice'
import { errMsg, fmtDate, Foot, MailSender, Tag, useCopy } from './adminParts'

const PER_PAGE = 10
/** From here on a list is easier searched than read. */
const FILTER_FROM = 6

/** Signup keys: the ones there are, and making one behind a button. */
export function AdminKeys() {
  useT()
  const idMode = useIdMode()
  const keys = useSignupKeys(true)
  const revoke = useRevokeSignupKey()
  const [error, setError] = useState<string | null>(null)
  const { copied, copy } = useCopy(setError)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [making, setMaking] = useState(false)

  const all = keys.data ?? []
  const q = query.trim().toLowerCase()
  const view = paginate(
    all.filter(
      (k) =>
        !q ||
        (k.key ?? k.keyHint ?? '').toLowerCase().includes(q) ||
        (k.note ?? '').toLowerCase().includes(q) ||
        k.usedBy.some((u) => u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)),
    ),
    page,
    PER_PAGE,
  )

  const row = (k: SignupKeyDTO) => {
    const spent = k.expired || k.exhausted
    // Used up (or its encrypted copy is unreadable): only the last four characters (docs/adr/1110-*)
    const shown = k.key ?? `••••-••••-••••-${k.keyHint ?? '••••'}`
    return (
      <li key={k.id ?? k.key} className="nd-row flex-wrap items-start! py-2!">
        <span className="flex min-w-0 flex-1 basis-36 flex-col">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <code className={`font-mono text-sm ${spent ? 'text-sub' : 'text-ink'}`} title={k.key ? undefined : t('admin.keyHidden')}>
              {shown}
            </code>
            {spent && <Tag>{t(k.expired ? 'admin.keyExpired' : 'admin.keyExhausted')}</Tag>}
          </span>
          <span className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
            {k.note && <span className="text-ink">{k.note} · </span>}
            {k.expiresAt
              ? t('admin.keyUsage', { used: k.usedCount, max: k.maxUses, date: fmtDate(k.expiresAt) })
              : t('admin.keyUsageForever', { used: k.usedCount, max: k.maxUses })}
          </span>
          {k.usedBy.length > 0 && (
            <span className="text-xs leading-5 text-sub [overflow-wrap:anywhere]">
              {t('admin.usedBy')} {k.usedBy.map((u) => `${u.name} (${u.email})`).join(', ')}
            </span>
          )}
        </span>
        <span className="flex shrink-0 gap-1">
          {k.key && (
            <Button size="sm" variant="quiet" icon={<CopyIcon size={13} />} aria-label={`${t('admin.copyKey')}: ${k.key}`} onClick={() => copy(k.key!)}>
              {copied === k.key ? t('common.copied') : t('common.copy')}
            </Button>
          )}
          <Button
            size="sm"
            disabled={revoke.isPending}
            aria-label={`${t('admin.revoke')}: ${shown}`}
            onClick={() => void askConfirm(t('admin.revokeConfirm', { key: shown }), t('admin.revoke')).then((ok) => ok && revoke.mutate(k.id ?? k.key ?? ''))}
          >
            {t('admin.revoke')}
          </Button>
        </span>
      </li>
    )
  }

  const add = (variant: 'primary' | 'default', size: 'md' | 'sm') => (
    <Button size={size} variant={variant} icon={<PlusIcon size={14} />} onClick={() => setMaking(true)} data-testid="admin-new-key">
      {t('admin.newKey')}
    </Button>
  )

  return (
    <>
      {error && (
        <div className="mb-4">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {keys.isLoading ? (
        <Spinner size={18} />
      ) : all.length === 0 ? (
        <EmptyState icon={<KeyIcon size={20} />} title={t('admin.noKeys')} hint={t('admin.intro')} action={add('primary', 'md')} />
      ) : (
        <>
          <Group title={t('admin.issuedKeys')} count={all.length} action={add('primary', 'sm')}>
            {all.length >= FILTER_FROM && (
              <Input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setPage(1)
                }}
                placeholder={idMode ? t('accountLifecycle.searchKeys') : t('admin.searchKeys')}
                aria-label={idMode ? t('accountLifecycle.searchKeys') : t('admin.searchKeys')}
                className="mb-1"
              />
            )}
            {view.items.length ? <ul>{view.items.map(row)}</ul> : <p className="px-2 py-4 text-center text-sm text-sub">{t('admin.noSearchResults')}</p>}
          </Group>
          <Pager page={view.page} pageCount={view.pageCount} onChange={setPage} />
          <Foot>{t('admin.revokeHint')}</Foot>
        </>
      )}
      {making && <NewKeyDialog onClose={() => setMaking(false)} />}
    </>
  )
}

function NewKeyDialog({ onClose }: { onClose: () => void }) {
  const mode = useAuthMode()
  // invitation mail turned off by the server (DISABLED_FEATURES, docs/adr/2507-*)
  const inviteOff = useFeatureOff('email-invites')
  const create = useCreateSignupKey()
  const sendInvite = useSendInviteMail()
  const [note, setNote] = useState('')
  const [maxUses, setMaxUses] = useState(1)
  const [days, setDays] = useState('')
  const [made, setMade] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { copied, copy } = useCopy(setError)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    create.mutate(
      { note: note.trim() || undefined, maxUses, expiresInDays: days.trim() ? Number(days) : undefined },
      { onSuccess: (k) => setMade(k.key), onError: (err) => setError(errMsg(err, t('admin.keyIssueFailed'))) },
    )
  }

  return (
    <Modal open onClose={onClose} title={made ? t('admin.issuedKey') : t('admin.newKey')} size="md">
      {made ? (
        <div className="flex flex-col gap-4" data-testid="admin-made-key">
          <code className="nd-code select-all break-all py-3! text-center text-base! font-semibold">{made}</code>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<CopyIcon size={14} />} onClick={() => copy(`${window.location.origin}/register?key=${encodeURIComponent(made)}`)}>
              {copied?.includes('/register') ? t('common.copied') : t('admin.copySignupLink')}
            </Button>
            <Button onClick={() => copy(made)}>{copied === made ? t('common.copied') : t('admin.copyKey')}</Button>
          </div>
          {mode.data?.mailEnabled && !inviteOff && (
            <MailSender defaultTo="" label={t('admin.sendInvite')} onSend={(to) => sendInvite.mutateAsync({ key: made, to })} />
          )}
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label={t('admin.keyNote')}>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.keyNotePlaceholder')} autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('admin.maxUses')}>
              <Input type="number" min={1} max={100} value={maxUses} onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))} />
            </Field>
            <Field label={t('admin.expiresDays')}>
              <Input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} placeholder={t('admin.noExpiry')} />
            </Field>
          </div>
          <p className="text-xs leading-relaxed text-sub">{t('admin.singleUseHint')}</p>
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" busy={create.isPending}>
              {t('admin.issue')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
