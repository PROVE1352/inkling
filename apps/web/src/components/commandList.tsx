import { useMemo, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useWorkspaces } from '../api'
import { en } from '../i18n/en'
import { ko } from '../i18n/ko'
import { useT, type TKey } from '../i18n'
import { PLATFORM, SHORTCUTS, isAvailable, runCommand, shortcutLabel } from '../lib/shortcuts'
import { keyLabels } from '../lib/shortcuts/registry'
import { settingsPlaces } from '../lib/settingsPlaces'
import { PrinterIcon } from './ExportPdfButton'
import {
  AgentIcon,
  AlarmIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CalendarDayIcon,
  CalendarIcon,
  CanvasIcon,
  CheckIcon,
  ClockIcon,
  ContrastIcon,
  CopyIcon,
  DatabaseIcon,
  DiceIcon,
  DownloadIcon,
  EditIcon,
  FileJumpIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  GraphIcon,
  HistoryIcon,
  LockIcon,
  MessageIcon,
  PanelLeftIcon,
  PanelRightIcon,
  NotePlusIcon,
  PenIcon,
  PlugIcon,
  PropertiesIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  SplitIcon,
  StarIcon,
  TagIcon,
  TemplateIcon,
  TextSearchIcon,
  TrashIcon,
  UploadIcon,
  WidthIcon,
} from './Icons'
import { VerifiedIcon } from './PageVerify'
import { PresentIcon } from './Presentation'
import { RecallIcon } from './Recall'
import { useDisabledFeatures } from './quota/features'

// The registry's commands as list items, for the command palette (⌘P) and the end of the search (⌘K).

const icon16 = (C: (p: { size?: number }) => ReactNode) => <C size={16} />
const COMMAND_ICONS: Record<string, ReactNode> = {
  'app.search': icon16(SearchIcon),
  'app.quickSwitcher': icon16(FileJumpIcon),
  'app.fullTextSearch': icon16(TextSearchIcon),
  'app.newPage': icon16(FileTextIcon),
  'nav.back': icon16(ArrowLeftIcon),
  'nav.forward': icon16(ArrowRightIcon),
  'app.graph': icon16(GraphIcon),
  'app.settings': icon16(SettingsIcon),
  'app.toggleSidebar': icon16(PanelLeftIcon),
  'app.help': <span className="text-[13px] font-semibold">?</span>,
  'app.newFolder': icon16(FolderIcon),
  'app.newDatabase': icon16(DatabaseIcon),
  'app.newCanvas': icon16(CanvasIcon),
  'app.fromTemplate': icon16(TemplateIcon),
  'app.dailyToday': icon16(CalendarDayIcon),
  'app.dailyYesterday': icon16(CalendarDayIcon),
  'app.dailyTomorrow': icon16(CalendarDayIcon),
  'app.randomPage': icon16(DiceIcon),
  'app.due': icon16(AlarmIcon),
  'app.tags': icon16(TagIcon),
  'app.webShares': icon16(GlobeIcon),
  'app.exportAll': icon16(DownloadIcon),
  'app.importFiles': icon16(UploadIcon),
  'app.importFolder': icon16(UploadIcon),
  'app.importNotion': icon16(UploadIcon),
  'app.quickNote': icon16(NotePlusIcon),
  'app.calendar': icon16(CalendarIcon),
  'app.activity': icon16(HistoryIcon),
  'app.teamAgents': icon16(AgentIcon),
  'app.later': icon16(ClockIcon),
  'app.threads': icon16(MessageIcon),
  'app.trash': icon16(TrashIcon),
  'app.reload': icon16(RefreshIcon),
  'app.cycleTheme': icon16(ContrastIcon),
  'app.customizeSidebar': icon16(PanelLeftIcon),
  'app.mcp': icon16(PlugIcon),
  'page.renameTitle': icon16(EditIcon),
  'page.properties': icon16(PropertiesIcon),
  'page.toggleRightPanel': icon16(PanelRightIcon),
  'page.toggleFavorite': icon16(StarIcon),
  'page.togglePen': icon16(PenIcon),
  'page.saveForLater': icon16(ClockIcon),
  'page.fullWidth': icon16(WidthIcon),
  'page.lock': icon16(LockIcon),
  'page.expandCanvas': icon16(CanvasIcon),
  'page.agentDefault': icon16(AgentIcon),
  'page.split': icon16(SplitIcon),
  'page.present': icon16(PresentIcon),
  'page.recall': icon16(RecallIcon),
  'page.agentView': icon16(TextSearchIcon),
  'page.history': icon16(HistoryIcon),
  'page.verify': icon16(VerifiedIcon),
  'page.exportPdf': icon16(PrinterIcon),
  'editor.duplicateBlock': icon16(CopyIcon),
  'editor.deleteBlock': icon16(TrashIcon),
  'editor.checkTodo': icon16(CheckIcon),
  'editor.toggleCheckbox': icon16(CheckIcon),
}
// Editor commands without their own picture get a pilcrow, the sign for "a block of text".
const EDITOR_GLYPH = <span className="text-[14px] leading-none">¶</span>

export type CommandItem = {
  /** also what the search and the recent list know it by */
  id: string
  key: string
  /** Registry id; absent for a part of the settings */
  command?: string
  icon: ReactNode
  label: string
  hint?: string
  texts: string[]
  run: () => void
}

/** Every command that can run now, in the order of the registry, findable by its name in both languages and its key. */
export function availableCommands(t: ReturnType<typeof useT>): CommandItem[] {
  const out: CommandItem[] = []
  for (const def of SHORTCUTS) {
    if (def.palette === false || !isAvailable(def.id)) continue
    const names: TKey[] = def.paletteLabel ? [def.paletteLabel, def.label] : [def.label]
    out.push({
      id: def.id,
      key: def.id,
      command: def.id,
      icon: COMMAND_ICONS[def.id] ?? (def.scope === 'editor' ? EDITOR_GLYPH : icon16(FileTextIcon)),
      label: t(names[0]),
      hint: shortcutLabel(def.id),
      texts: [
        ...names.flatMap((k) => [(en as Record<string, string>)[k] ?? '', (ko as Record<string, string | undefined>)[k] ?? '']),
        ...keyLabels(def.id, PLATFORM),
      ],
      run: () => void runCommand(def.id),
    })
  }
  return out
}

const inBoth = (k: TKey) => [(en as Record<string, string>)[k] ?? '', (ko as Record<string, string | undefined>)[k] ?? '']

/** The parts of the personal and the workspace settings this person can open: "Workspace settings › Audit log". */
export function useSettingsItems(wsId: string): CommandItem[] {
  const t = useT()
  const navigate = useNavigate()
  const ws = useWorkspaces().data?.find((w) => w.id === wsId)
  const off = useDisabledFeatures()
  return useMemo(
    () =>
      ws
        ? settingsPlaces(ws, off).map((p) => ({
            id: p.id,
            key: p.id,
            icon: icon16(SettingsIcon),
            label: `${t(p.group)} › ${t(p.label)}`,
            texts: [...inBoth(p.label), ...inBoth(p.group)],
            run: () => navigate(p.to),
          }))
        : [],
    [ws, off, navigate, t],
  )
}
