import type { ReactNode } from 'react'
import { InstanceBadge } from '../InstanceBadge'
import { InstanceNotice } from '../InstanceNotice'
import { LanguageSelect } from '../LanguageSelect'
import { LegalLinks } from '../legal/LegalLinks'

// The frame of every screen outside the app (docs/UI.md): sign in, sign up, reset, join, invitations. The mark and
// what this screen is for, one surface with the form, and under it the way to the screen next to this one.

export function AuthScreen({
  title = 'Inkling',
  sub,
  instance = false,
  above,
  children,
  below,
  language = false,
  width = 'sm',
  testId,
}: {
  title?: ReactNode
  /** one line of grey under the title */
  sub?: ReactNode
  /** the operator's label and notice, on the screens where a person decides to enter this server */
  instance?: boolean
  /** something before the form that is not part of it (try without an account) */
  above?: ReactNode
  children: ReactNode
  /** links to the neighbouring screens (AuthLinks) */
  below?: ReactNode
  /** the documents' links and the language, at the foot */
  language?: boolean
  width?: 'sm' | 'lg'
  testId?: string
}) {
  return (
    <main className="nd-ground flex min-h-full items-center justify-center break-keep px-3 py-10" data-testid={testId}>
      <div className={`w-full ${width === 'lg' ? 'max-w-2xl' : 'max-w-sm'}`}>
        <div className="mb-6 flex flex-col items-center gap-2 px-2 text-center">
          <img src="/icon.svg" alt="" className="h-11 w-11" />
          <h1 className="text-xl font-semibold text-ink [overflow-wrap:anywhere]">{title}</h1>
          {sub && <p className="text-sm leading-relaxed text-sub">{sub}</p>}
          {instance && <InstanceBadge placement="auth" />}
          {instance && <InstanceNotice placement="auth" />}
        </div>
        {above}
        {children}
        {below}
        {language && (
          <div className="mt-6 flex flex-col items-center gap-2">
            <LegalLinks />
            <LanguageSelect compact />
          </div>
        )}
      </div>
    </main>
  )
}

/** The surface of the form or the message. */
export const AUTH_PANEL = 'nd-panel flex flex-col gap-4 p-5!'

/** The lines under the surface: a grey question and the link that answers it, each tall enough for a finger. */
export function AuthLinks({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-col items-center text-center text-sm text-sub">{children}</div>
}

export const AUTH_LINE = 'flex min-h-8 flex-wrap items-center justify-center gap-x-1.5 pointer-coarse:min-h-11'
export const AUTH_LINK = 'inline-flex items-center font-medium text-ink underline decoration-sub/50 underline-offset-4 hover:decoration-current pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center'

/** A message instead of a form: what happened, what it means, and the one way on. */
export function AuthMessage({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`${AUTH_PANEL} items-center text-center`}>
      <div className="flex w-full flex-col gap-1.5">
        <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
        {children && <div className="text-sm leading-relaxed text-sub [overflow-wrap:anywhere]">{children}</div>}
      </div>
      {action && <div className="flex w-full flex-col gap-2">{action}</div>}
    </div>
  )
}
