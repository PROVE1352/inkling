import { useParams } from 'react-router'
import { useAiRequestsToAnswer } from '../aiAccessApi'
import { useT } from '../i18n'
import { useLayout } from './AppLayout'
import { MenuIcon } from './Icons'
import { WaitingDot } from './WaitingDot'

/**
 * The first button of a screen's bar: shows and hides the sidebar. While the sidebar is out of sight, the notice in it
 * that an AI waits for an answer (AiRequestsNotice) is a dot here. The dot follows the sidebar's own breakpoint.
 */
export function SidebarButton({ title }: { title?: string }) {
  const t = useT()
  const { onToggleSidebar, sidebarCollapsed } = useLayout()
  const waiting = useAiRequestsToAnswer(useParams().wsId ?? '').length
  return (
    <button type="button" onClick={onToggleSidebar} title={title} className="nd-icon-btn" data-testid="sidebar-button">
      <span className="relative block">
        <MenuIcon size={18} />
        {/* not an aria-label: what is hidden with the dot must not be read either */}
        <span className="sr-only">{t('page.toggleSidebar')}</span>
        {waiting > 0 && <WaitingDot count={waiting} className={sidebarCollapsed ? '' : 'md:hidden'} />}
      </span>
    </button>
  )
}
