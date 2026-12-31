import { useState, type ReactNode } from 'react'
import { ApiError, useSendCredentialMail, type DisconnectedLogin } from '../../api'
import { fmtDate as fmtD, fmtDateTime as fmtDT, t } from '../../i18n'
import { CopyIcon, XIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import { Input } from '../ui/Field'
import { Notice } from '../ui/Notice'

// Pieces the parts of the admin screen share (docs/adr/2945-*).

export const fmtDate = (iso: string | null) => (iso ? fmtD(iso) : '—')
export const fmtDateTime = (iso: string | null) => (iso ? fmtDT(iso) : '—')
export const errMsg = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

const TAG = {
  plain: 'bg-hover text-sub',
  ok: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  warn: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  bad: 'bg-red-500/10 text-red-600',
}
export type TagTone = keyof typeof TAG

/** One word about a row. Colour only for what differs from the ordinary. */
export function Tag({ tone = 'plain', children }: { tone?: TagTone; children: ReactNode }) {
  return <span className={`shrink-0 rounded-sm px-1.5 py-0.5 text-xs leading-4 ${TAG[tone]}`}>{children}</span>
}

/** Renders a translated string with its `{env}` placeholder as inline code. */
export function withCode(text: string, code: string): ReactNode {
  const [before, after = ''] = text.split('{env}')
  return (
    <>
      {before}
      <code>{code}</code>
      {after}
    </>
  )
}

/** The grey lines under a surface. */
export function Foot({ children }: { children: ReactNode }) {
  return <p className="mt-2 px-4 text-xs leading-relaxed text-sub">{children}</p>
}

/** Clipboard copy with a "Copied" state for the text that was copied. */
export function useCopy(onError: (msg: string) => void) {
  const [copied, setCopied] = useState<string | null>(null)
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(text)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      onError(t('admin.copyFailed'))
    }
  }
  return { copied, copy }
}

/** Recipient and "Send by email", with what came of it underneath. */
export function MailSender({ defaultTo, onSend, label }: { defaultTo: string; onSend: (to: string) => Promise<unknown>; label?: string }) {
  const [to, setTo] = useState(defaultTo)
  const [state, setState] = useState<
    { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent'; to: string } | { kind: 'error'; msg: string }
  >({ kind: 'idle' })

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    const addr = to.trim()
    if (!addr) {
      setState({ kind: 'error', msg: t('admin.recipientRequired') })
      return
    }
    setState({ kind: 'sending' })
    try {
      await onSend(addr)
      setState({ kind: 'sent', to: addr })
    } catch (err) {
      setState({ kind: 'error', msg: errMsg(err, t('auth.mailFailed')) })
    }
  }

  return (
    <form onSubmit={send} className="flex w-full flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <Input
          type="email"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder={t('admin.recipient')}
          aria-label={t('admin.recipientLabel')}
          className="min-w-0 flex-1 basis-40"
        />
        <Button type="submit" busy={state.kind === 'sending'}>
          {state.kind === 'sending' ? t('admin.sending') : (label ?? t('admin.sendEmail'))}
        </Button>
      </div>
      {state.kind === 'sent' && (
        <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">
          {t('admin.sentTo', { email: state.to })}
        </p>
      )}
      {state.kind === 'error' && (
        <p role="alert" className="text-xs text-red-600">
          {state.msg}
        </p>
      )}
    </form>
  )
}

export type Issued = {
  /** Where to show the result: 'user:<id>' or 'req:<id>' */
  slot: string
  userId: string
  kind: 'reset-code' | 'temp-password'
  secret: string
  expiresAt?: string
  defaultTo: string
  /** Sign-in services a temporary password disconnected (docs/adr/2845-*) */
  disconnected?: DisconnectedLogin[]
}

/** A reset code or temporary password that was just made: shown once, with copy and email. */
export function IssuedPanel({
  issued,
  mailEnabled,
  onClose,
  onError,
}: {
  issued: Issued
  mailEnabled: boolean
  onClose: () => void
  onError: (msg: string) => void
}) {
  const { copied, copy } = useCopy(onError)
  const sendMail = useSendCredentialMail()
  const isCode = issued.kind === 'reset-code'
  return (
    <Notice
      action={
        <IconButton label={t('common.close')} onClick={onClose}>
          <XIcon size={16} />
        </IconButton>
      }
    >
      <span className="block text-xs text-sub">{isCode ? t('admin.resetCodeLabel') : t('admin.tempPassword')}</span>
      <code className="block select-all break-all py-1 font-mono text-base font-semibold text-ink">{issued.secret}</code>
      <span className="flex flex-wrap gap-2 py-1">
        <Button size="sm" icon={<CopyIcon size={13} />} onClick={() => copy(issued.secret)}>
          {copied === issued.secret ? t('common.copied') : t('common.copy')}
        </Button>
        {isCode && (
          <Button
            size="sm"
            onClick={() =>
              copy(`${window.location.origin}/reset?email=${encodeURIComponent(issued.defaultTo)}&code=${encodeURIComponent(issued.secret)}`)
            }
          >
            {copied?.includes('/reset?') ? t('common.copied') : t('admin.copyResetLink')}
          </Button>
        )}
      </span>
      <span className="block text-xs leading-relaxed text-sub">
        {isCode ? t('admin.resetCodeHint', { date: fmtDateTime(issued.expiresAt ?? null) }) : t('admin.tempPasswordHint')} {t('admin.issuedOnce')}
      </span>
      {!!issued.disconnected?.length && (
        <span className="mt-1 block text-xs leading-relaxed text-ink">
          {t('admin.disconnected', { names: issued.disconnected.map((d) => (d.email ? `${d.name} (${d.email})` : d.name)).join(', ') })}
        </span>
      )}
      {mailEnabled && (
        <span className="mt-2 block">
          <MailSender
            defaultTo={issued.defaultTo}
            onSend={(to) => sendMail.mutateAsync({ id: issued.userId, to, kind: issued.kind, secret: issued.secret })}
          />
        </span>
      )}
    </Notice>
  )
}

/** What came of the last thing done to a row, under it. */
export function RowMsg({ msg }: { msg: { text: string; error?: boolean } }) {
  return (
    <p role={msg.error ? 'alert' : 'status'} className={`px-2 pb-1.5 text-xs leading-relaxed ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
      {msg.text}
    </p>
  )
}
