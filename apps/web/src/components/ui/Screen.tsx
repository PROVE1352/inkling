import type { ReactNode, Ref } from 'react'
import { useWide } from '../../lib/settingsWindow'
import { NavButtons } from '../NavButtons'
import { SidebarButton } from '../SidebarButton'
import { ThemeToggle } from '../ThemeToggle'

// A screen inside the app (docs/UI.md): the bar (sidebar button, name, actions, theme) at the same place
// everywhere, and one scrolling column on the ground. The bell of AppLayout stands over the bar's right end.
// On a wide window the name and what belongs to it stand over the column, as the title of a page does: in the bar they would
// be at the far corners of the window, away from the list they name. On a phone they are in the bar.

export function ScreenHeader({
  title,
  back,
  nav = true,
  actions,
}: {
  title: ReactNode
  /** false: the installed app's own back and forward arrows step aside for `back` */
  nav?: boolean
  /** a button before the name, on a screen that is a step inside another (Settings) */
  back?: ReactNode
  /** quiet buttons of the whole screen; the main thing to do stands in the content */
  actions?: ReactNode
}) {
  return (
    <header className="nd-bar nd-screen-bar flex h-12 shrink-0 items-center gap-2 pl-3 pr-14">
      <SidebarButton />
      {nav && <NavButtons />}
      {back}
      {title ? (
        <h1 className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.9375rem] font-semibold text-ink">
          {typeof title === 'string' ? <span className="truncate">{title}</span> : title}
        </h1>
      ) : (
        <span className="flex-1" />
      )}
      {actions}
      <ThemeToggle />
    </header>
  )
}

export function Screen({
  title,
  back,
  actions,
  width = 'md',
  spread,
  children,
}: {
  title: ReactNode
  back?: ReactNode
  actions?: ReactNode
  /** md: one list; xl: on a very wide window room for two of them */
  width?: 'md' | 'xl'
  /** A Group with `spread` inside may take the width of the window; everything else stays in the column. */
  spread?: boolean
  children: ReactNode
}) {
  const wide = useWide()
  return (
    <div className="nd-ground flex h-full min-h-0 flex-col">
      {wide ? <ScreenHeader title={null} /> : <ScreenHeader title={title} back={back} actions={actions} />}
      <ScreenBody width={width} spread={spread}>
        {wide && title && (
          <div className="flex min-h-9 items-center gap-2">
            {back}
            <h1 className="flex min-w-0 flex-1 items-center gap-2 text-2xl font-semibold text-ink" data-testid="screen-title">
              {typeof title === 'string' ? <span className="truncate">{title}</span> : title}
            </h1>
            {actions}
          </div>
        )}
        {children}
      </ScreenBody>
    </div>
  )
}

/** The scrolling column under the bar, for a screen that builds its own frame. */
export function ScreenBody({ width = 'md', spread = false, children, ref }: { width?: 'md' | 'xl'; spread?: boolean; children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  const room = width === 'xl' ? 'min-[1700px]:max-w-[96rem]' : 'min-[1700px]:max-w-4xl'
  return (
    <div ref={ref} className="nd-under-bar min-h-0 flex-1 overflow-y-auto">
      <div className={`nd-enter mx-auto flex w-full ${spread ? 'nd-spread' : `max-w-3xl ${room}`} flex-col gap-5 px-3 pb-16 pt-2 sm:px-6 sm:pt-6`} data-width={width}>
        {children}
      </div>
    </div>
  )
}
