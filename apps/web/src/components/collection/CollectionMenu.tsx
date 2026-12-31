import { useEffect, useRef, useState } from 'react'
import { AgentIcon, CheckIcon, DownloadIcon, CopyIcon, HistoryIcon, MoreHorizontalIcon, PlugIcon, RefreshIcon, TemplateIcon, UploadIcon } from '../Icons'
import { SettingsIcon } from '../Icons'
import { useT } from '../../i18n'
import { MENU_ROW } from './panel'
import { S } from './strings'

/** Collection toolbar "⋯" menu: row templates / import / export / copy / sheets sync (experimental). */
export function CollectionMenu({
  onRowTemplates,
  onAutomations,
  onConnect,
  onHistory,
  onAgentBrief,
  onImport,
  onExportCsv,
  onExportXlsx,
  onCopyTsv,
  onSheetSync,
  subItems,
  onToggleSubItems,
}: {
  /** row templates (docs/adr/1180-*) */
  onRowTemplates?: () => void
  /** automations (docs/adr/2240-*); omitted for page guests */
  onAutomations?: () => void
  /** another site that puts rows in here (docs/adr/3165-*); omitted when read-only and where public forms are off */
  onConnect?: () => void
  /** what was done to the rows, and undo (docs/adr/2820-*); omitted for page guests */
  onHistory?: () => void
  /** the text for the agent that directs others (docs/adr/3133-*); only for a board of tasks */
  onAgentBrief?: () => void
  /** omitted when the collection is read-only (edit lock) */
  onImport?: () => void
  onExportCsv: () => void
  onExportXlsx: () => void
  onCopyTsv: () => void
  /** shown only when the experimental `sheets-sync` flag is enabled */
  onSheetSync?: () => void
  /** the collection has a sub-items ("Parent item") field */
  subItems?: boolean
  /** turn sub-items on / off (omitted when read-only) */
  onToggleSubItems?: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const id = window.setTimeout(() => {
      document.addEventListener('mousedown', onDown)
      document.addEventListener('keydown', onKey)
    }, 0)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const item = MENU_ROW
  const run = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }
  return (
    <div ref={ref} className="relative" data-print-hide>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={S.more}
        title={S.more}
        className="nd-db-tool"
      >
        <MoreHorizontalIcon size={16} />
      </button>
      {open && (
        <div className="nd-pop nd-menu absolute right-0 top-full z-40 mt-1 w-56 origin-top-right overflow-hidden">
          {onRowTemplates && (
            <>
              <button type="button" className={item} onClick={run(onRowTemplates)}>
                <TemplateIcon size={14} /> {t('rowTpl.manage')}
              </button>
              <div role="separator" className="nd-menu-sep" />
            </>
          )}
          {onAutomations && (
            <>
              <button type="button" className={item} onClick={run(onAutomations)} data-open-automations>
                <SettingsIcon size={14} /> {t('automation.menu')}
              </button>
              <div role="separator" className="nd-menu-sep" />
            </>
          )}
          {onConnect && (
            <>
              <button type="button" className={item} onClick={run(onConnect)} data-testid="connect-menu">
                <PlugIcon size={14} /> {t('connect.menu')}
              </button>
              <div role="separator" className="nd-menu-sep" />
            </>
          )}
          {onHistory && (
            <>
              <button type="button" className={item} onClick={run(onHistory)}>
                <HistoryIcon size={14} /> {t('rowHistory.open')}
              </button>
              <div role="separator" className="nd-menu-sep" />
            </>
          )}
          {onAgentBrief && (
            <>
              <button type="button" className={item} onClick={run(onAgentBrief)} data-testid="agent-brief-menu">
                <AgentIcon size={14} /> {t('agentBrief.menu')}
              </button>
              <div role="separator" className="nd-menu-sep" />
            </>
          )}
          {onToggleSubItems && (
            <>
              <button type="button" className={item} onClick={run(onToggleSubItems)} aria-pressed={!!subItems}>
                <span className="flex w-3.5 justify-center">{subItems ? <CheckIcon size={14} /> : null}</span>
                {subItems ? t('subItems.turnOff') : t('subItems.turnOn')}
              </button>
              <div role="separator" className="nd-menu-sep" />
            </>
          )}
          {onImport && (
            <button type="button" className={item} onClick={run(onImport)}>
              <UploadIcon size={14} /> {S.importFile}
            </button>
          )}
          <button type="button" className={item} onClick={run(onExportCsv)}>
            <DownloadIcon size={14} /> {S.exportCsv}
          </button>
          <button type="button" className={item} onClick={run(onExportXlsx)}>
            <DownloadIcon size={14} /> {S.exportXlsx}
          </button>
          <button type="button" className={item} onClick={run(onCopyTsv)}>
            <CopyIcon size={14} /> {S.copyTsv}
          </button>
          {onSheetSync && (
            <>
              <div role="separator" className="nd-menu-sep" />
              <button type="button" className={item} onClick={run(onSheetSync)}>
                <RefreshIcon size={14} /> {S.sheetSync}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
