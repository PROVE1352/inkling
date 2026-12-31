import { useParams } from 'react-router'
import type { BlockNoteEditor } from '@blocknote/core'
import { FilePanelExtension, filterSuggestionItems } from '@blocknote/core/extensions'
import {
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
} from '@blocknote/react'
import type { DefaultReactSuggestionItem } from '@blocknote/react'
import { CARET_MENU_FLOATING } from '../lib/caretMenu'
import type { CalloutType } from './blocks/Callout'
import { usePluginSlashItems } from '../plugins/integration'
import { linkEmbedSlashItems } from './blocks/LinkEmbed'
import { useDisabledFeatures } from './quota/features'
import { chartSlashItems } from './blocks/ChartBlock'
import { buttonSlashItems } from './blocks/ButtonBlock'
import { dbViewSlashItems } from './blocks/DbViewEmbed'
import { newDatabaseSlashItems } from './newDatabase/slash'
import { useIsGuest } from '../lib/useGuest'
import { querySlashItem } from './blocks/QueryBlock'
import { mathSlashItems } from './blocks/Math'
import { tableSizeSlashItems } from './tableSlash'
import { insertSizedTable } from '../lib/tableQuickInput'
import { caretInCell, pickPicturesForCell } from '../lib/cellImages'
import { columnsSlashItems } from './blocks/Columns'
import { useT, type TKey } from '../i18n'
import { insertFromSlash, withCaretBelow, type SlashEditor } from '../lib/slashInsert'
import { arrangeSlashItems, SLASH_KEYS, type SlashItem } from '../lib/slashLayout'
import { PLATFORM, shortcutLabel } from '../lib/shortcuts'
import { formatKey } from '../lib/shortcuts/keys'
import { SLASH_ICONS } from './slashIcons'
import { noteOnboarding } from '../onboarding/api'
import './slashMenu.css'

/** Default items for blocks without inline content: the caret goes to an empty line below them. */
const CARET_BELOW = new Set(['divider', 'image', 'video', 'audio', 'file'])
const FILE_BLOCKS = new Set(['image', 'video', 'audio', 'file'])

/** The key that makes this block, written as everywhere else in the app ("⌘⌥1", "Ctrl+Alt+1"). */
function keyLabel(key: string): string | undefined {
  const k = SLASH_KEYS[key]
  if (!k) return undefined
  return 'command' in k ? shortcutLabel(k.command) : formatKey(k.spec, PLATFORM)
}

// Slash ("/") menu controller (M14).
// BlockNoteView's default slash menu is turned off with slashMenu={false}; here we render the
// default items (getDefaultReactSlashMenuItems — includes built-ins such as toggle list and quote)
// plus the callout item. → Satisfies B1 (show toggle/quote) and B2 (insert callout) in one menu.
// Default items are unchanged except that blocks without text (divider, file blocks) leave the caret on
// an empty line below them (docs/adr/1270-*). Order, groups, descriptions, icons and key labels are the app's
// (lib/slashLayout.ts, slashIcons.tsx); names and search words stay BlockNote's.
export function SlashMenu({ editor }: { editor: BlockNoteEditor<any, any, any> }) {
  const t = useT()
  useDisabledFeatures() // linkEmbedSlashItems reads the turned-off features outside React
  const place = useParams() // the document's workspace and page: a new database goes under it
  const guest = useIsGuest() // guests do not define properties (docs/adr/2146-*)
  // Plugin blocks (experimental `plugins`; [] when off)
  const pluginItems = usePluginSlashItems(editor)
  // Insert a callout — replaces the current block if it is an empty paragraph, otherwise inserts
  // below it, then puts the cursor inside (lib/slashInsert.ts: rendered before the caret moves in).
  const insertCallout = (type: CalloutType) => {
    insertFromSlash(editor as unknown as SlashEditor, { type: 'callout', props: { type } }, 'inside')
  }

  const getItems = async (query: string): Promise<DefaultReactSuggestionItem[]> => {
    noteOnboarding('slash') // the menu opened (sent once; docs/adr/2380-*)
    const calloutItem: SlashItem = {
      key: 'callout',
      title: t('slash.calloutTitle'),
      // Aliases are search data, not display text: English and Korean aliases are kept in every
      // locale so both "/callout" and "/콜아웃" work regardless of the UI language.
      aliases: ['callout', '콜아웃', '강조', 'admonition', 'note', 'tip', 'warning'],
      onItemClick: () => insertCallout('note'),
    }
    const items: SlashItem[] = [
      ...getDefaultReactSlashMenuItems(editor).map((item: SlashItem) => {
        const key = item.key ?? ''
        // BlockNote's Korean table answers to "표" only, so "/table" would pick another block; and its
        // own item makes a table without a header row (docs/adr/2784-*)
        if (key === 'table') return { ...item, aliases: [...(item.aliases ?? []), 'table', '표'], onItemClick: () => void insertSizedTable(editor, 3, 2) }
        // in a table cell the picture goes into the cell (docs/adr/2953-*), not into a block below the table
        if (key === 'image' && caretInCell(editor) !== null) return { ...item, onItemClick: () => pickPicturesForCell(editor) }
        return CARET_BELOW.has(key)
          ? {
              ...item,
              onItemClick: withCaretBelow(
                editor as unknown as SlashEditor,
                item.onItemClick,
                // BlockNote opens its file panel on insert and closes it on any selection change
                FILE_BLOCKS.has(key)
                  ? (id) => editor.getExtension(FilePanelExtension)?.showMenu(id)
                  : undefined,
              ),
            }
          : item
      }),
      calloutItem,
      ...pluginItems,
      ...linkEmbedSlashItems(editor),
      querySlashItem(editor),
      ...chartSlashItems(editor),
      ...buttonSlashItems(editor),
      ...(guest ? [] : newDatabaseSlashItems(editor, place)),
      ...dbViewSlashItems(editor),
      ...mathSlashItems(editor, t),
      ...tableSizeSlashItems(editor, query, t),
      // /2단 /3단 (docs/adr/2420-*)
      ...columnsSlashItems(editor),
    ]
    return arrangeSlashItems(filterSuggestionItems(items, query), t, query.trim() !== '').map(dress)
  }

  /** The app's description, icon and key label for an item the layout knows; a plugin's item keeps its own. */
  const dress = (item: SlashItem): SlashItem => {
    if (!item.key || !(item.key in SLASH_ICONS)) return item
    return {
      ...item,
      // "3 columns × 4 rows" of a sized table says more than a fixed text
      subtext: item.key === 'table_size' ? item.subtext : t(`slashMenu.sub.${item.key}` as TKey),
      icon: SLASH_ICONS[item.key] as SlashItem['icon'],
      badge: keyLabel(item.key),
    }
  }

  return <SuggestionMenuController triggerCharacter="/" getItems={getItems} floatingUIOptions={CARET_MENU_FLOATING} />
}
