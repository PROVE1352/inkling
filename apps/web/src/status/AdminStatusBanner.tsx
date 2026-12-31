import { useCallback, useEffect, useReducer } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { useMe } from '../api'
import { WarningIcon, XIcon } from '../components/Icons'
import { buttonClass, IconButton } from '../components/ui/Button'
import { useT } from '../i18n'
import { useAdminStatus } from './api'
import { openProblems, problemId, readClosed, stillClosed, writeClosed } from './seen'
import { problemText } from './text'

// One line about the server for admins, only for what cannot wait (docs/adr/2941-*): a failed or missed backup, a
// disk running full, something that stopped working. What was merely never set up is on the admin screen.
// Mounted by AppLayout as the last line of the screen, under the page: the page gets shorter at its foot, nothing
// is pushed down and nothing is covered. It stays until it is closed or solved; closed, it comes back with the next
// failure or after a day. Not on the admin screen, which has the full cards.
export function AdminStatusBanner() {
  const tr = useT()
  const me = useMe()
  const { wsId } = useParams()
  const loc = useLocation()
  const isAdmin = me.data?.isAdmin ?? false
  const userId = me.data?.id
  const issues = useAdminStatus(isAdmin).data?.issues
  // what was closed is read from the storage at every render; this only draws again
  const [, again] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    if (!issues || !userId) return
    const before = readClosed(userId)
    const left = stillClosed(before, issues, Date.now())
    if (Object.keys(left).length !== Object.keys(before).length) writeClosed(userId, left)
  }, [issues, userId])
  // a screen left open for days shows it again too
  useEffect(() => {
    const id = window.setInterval(again, 10 * 60 * 1000)
    return () => window.clearInterval(id)
  }, [])

  // Its height, for what is fixed to the foot of the window (ink tools, toasts): they sit above this line.
  const foot = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const root = document.documentElement
    const ro = new ResizeObserver(() => root.style.setProperty('--nd-foot', `${el.offsetHeight}px`))
    ro.observe(el)
    return () => {
      ro.disconnect()
      root.style.removeProperty('--nd-foot')
    }
  }, [])

  if (!isAdmin || !userId || !issues || /\/admin\/?$/.test(loc.pathname)) return null
  const shown = openProblems(issues, readClosed(userId), Date.now())
  if (shown.length === 0) return null
  const text =
    shown.length > 1
      ? tr('adminStatus.banner.more', { problem: problemText(shown[0]), count: shown.length - 1 })
      : tr('adminStatus.banner.one', { problem: problemText(shown[0]) })

  return (
    <div
      ref={foot}
      role="status"
      data-testid="admin-status-banner"
      data-tone={shown.some((i) => i.level === 'error') ? 'danger' : 'warn'}
      className="nd-fade nd-notice shrink-0 items-center! gap-2! rounded-none! py-1! pl-4! pr-2! pb-[max(0.25rem,env(safe-area-inset-bottom))]!"
    >
      <WarningIcon size={16} className="mt-0!" />
      <span className="line-clamp-2 min-w-0 flex-1 text-[0.8125rem] leading-5" title={shown.map(problemText).join('\n')}>
        {text}
      </span>
      <Link to={wsId ? `/w/${wsId}/admin` : '/'} className={buttonClass('default', 'sm')}>
        {tr('adminStatus.banner.details')}
      </Link>
      <IconButton
        label={tr('common.close')}
        onClick={() => {
          const at = Date.now()
          writeClosed(userId, { ...readClosed(userId), ...Object.fromEntries(shown.map((p) => [problemId(p), at])) })
          again()
        }}
      >
        <XIcon size={16} />
      </IconButton>
    </div>
  )
}
