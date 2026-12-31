import { useState, type ReactNode } from 'react'
import { useAuthMode, useIssueResetCode, useIssueTempPassword } from '../../api'
import { t } from '../../i18n'
import { askConfirm } from '../../lib/confirm'
import { Notice } from '../ui/Notice'
import { errMsg, IssuedPanel, RowMsg, type Issued } from './adminParts'

/** Making a reset code or a temporary password for somebody, from their row or from their request. */
export function useIssueCredential() {
  const mode = useAuthMode()
  const issueCode = useIssueResetCode()
  const issueTemp = useIssueTempPassword()
  const [issued, setIssued] = useState<Issued | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ slot: string; text: string; error?: boolean } | null>(null)
  const suffix = `@${mode.data?.delegatedEmailDomain ?? ''}`

  /** Leave the default mail recipient empty for a delegated account's placeholder domain */
  const mailDefault = (email: string) => (suffix.length > 1 && email.toLowerCase().endsWith(suffix) ? '' : email)

  const issue = async (u: { id: string; email: string; name: string }, kind: Issued['kind'], slot: string) => {
    setMsg(null)
    const isCode = kind === 'reset-code'
    if (!(await askConfirm(t(isCode ? 'admin.confirmIssueCode' : 'admin.confirmIssueTemp', { name: u.name, email: u.email }), t('admin.issue')))) return
    const onError = (err: unknown) =>
      setMsg({ slot, text: errMsg(err, t(isCode ? 'admin.issueCodeFailed' : 'admin.issueTempFailed')), error: true })
    const base = { slot, userId: u.id, kind, defaultTo: mailDefault(u.email) }
    if (isCode) issueCode.mutate(u.id, { onSuccess: (r) => setIssued({ ...base, secret: r.code, expiresAt: r.expiresAt }), onError })
    else issueTemp.mutate(u.id, { onSuccess: (r) => setIssued({ ...base, secret: r.password, disconnected: r.disconnected }), onError })
  }

  /** what stands under the row of `slot` */
  const under = (slot: string): ReactNode => (
    <>
      {msg?.slot === slot && <RowMsg msg={msg} />}
      {issued?.slot === slot && (
        <div className="px-1 pb-2 pt-1">
          <IssuedPanel
            key={issued.secret}
            issued={issued}
            mailEnabled={mode.data?.mailEnabled ?? false}
            onClose={() => setIssued(null)}
            onError={setError}
          />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      )}
    </>
  )

  return { issue, busy: issueCode.isPending || issueTemp.isPending, setMsg, under }
}
