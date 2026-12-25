// The menu of the block handle (⠿): turn into, duplicate, comment, colour, the items of tables and columns,
// and delete last, behind a line. Turn into and duplicate are the command palette's commands (lib/blockActions.ts).
import type { ReactNode } from 'react'
import { SideMenuExtension } from '@blocknote/core/extensions'
import {
  BlockColorsItem,
  DragHandleMenu,
  RemoveBlockItem,
  SideMenu,
  SideMenuController,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useDictionary,
  useExtensionState,
} from '@blocknote/react'
import { useT } from '../../i18n'
import { duplicateBlocks, turnBlocksInto } from '../../lib/blockActions'
import { isKind, TURN_INTO } from '../../lib/blockTargets'
import { requestBlockComment } from '../../lib/commentRequest'
import { useEditorComments } from '../editorComments'
import { CopyIcon, MessageIcon, RefreshIcon, TrashIcon } from '../Icons'
import { MenuShortcut } from '../MenuShortcut'
import { SLASH_ICONS } from '../slashIcons'
import { ColumnMenuItems } from './Columns'

/** The menu took the focus: give it back so typing goes where the command put the caret. */
function focusEditor(editor: { focus(): void }) {
  window.setTimeout(() => editor.focus(), 0)
}

function Row({ icon, shortcut, className = '', children }: { icon: ReactNode; shortcut?: string; className?: string; children: ReactNode }) {
  return (
    <span className={`flex items-center gap-2 [&_svg]:size-3.5 [&_svg]:shrink-0 ${className}`}>
      {icon}
      <span className="whitespace-nowrap">{children}</span>
      {shortcut && <MenuShortcut id={shortcut} />}
    </span>
  )
}

const PaletteIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.3-1-1.6-1-2.7 0-.9.7-1.5 1.7-1.5H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z" />
    <path d="M7.5 12h.01M9.5 7.8h.01M14.5 7.5h.01" />
  </svg>
)

/** A table with its first row (or column) filled. */
const HeaderIcon = ({ column = false }: { column?: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    {column ? <path d="M9 4v16M3 12h18" /> : <path d="M3 10h18M12 10v10" />}
    <path fill="currentColor" stroke="none" d={column ? 'M5 4h4v16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z' : 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4H3z'} />
  </svg>
)

function BlockMenu() {
  const editor = useBlockNoteEditor<any, any, any>()
  const { Generic } = useComponentsContext()!
  const dict = useDictionary()
  const t = useT()
  const comments = useEditorComments()
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block })
  if (!block) return null
  // the kinds are for blocks with text of their own: not an image, a table, a chart
  const hasText = editor.schema.blockSchema[block.type]?.content === 'inline'
  return (
    <DragHandleMenu>
      {hasText && (
        <Generic.Menu.Root position="right" sub>
          <Generic.Menu.Trigger sub>
            <Generic.Menu.Item className="bn-menu-item" subTrigger>
              <Row icon={<RefreshIcon />}>{t('blockMenu.turnInto')}</Row>
            </Generic.Menu.Item>
          </Generic.Menu.Trigger>
          <Generic.Menu.Dropdown sub className="bn-menu-dropdown">
            {TURN_INTO.map((k) => (
              <Generic.Menu.Item
                key={k.command}
                className="bn-menu-item"
                checked={isKind(block, k)}
                onClick={() => {
                  turnBlocksInto(editor, block.id, k.command)
                  focusEditor(editor)
                }}
              >
                {/* the names of the slash menu and of the toolbar's list */}
                <Row icon={SLASH_ICONS[k.item]}>{dict.slash_menu[k.item].title}</Row>
              </Generic.Menu.Item>
            ))}
          </Generic.Menu.Dropdown>
        </Generic.Menu.Root>
      )}
      <Generic.Menu.Item
        className="bn-menu-item"
        onClick={() => {
          duplicateBlocks(editor, block.id)
          focusEditor(editor)
        }}
      >
        <Row icon={<CopyIcon />} shortcut="editor.duplicateBlock">
          {t('blockMenu.duplicate')}
        </Row>
      </Generic.Menu.Item>
      {comments && (
        <Generic.Menu.Item className="bn-menu-item" onClick={() => requestBlockComment(block.id)}>
          <Row icon={<MessageIcon />}>{t('blockMenu.comment')}</Row>
        </Generic.Menu.Item>
      )}
      <BlockColorsItem>
        <Row icon={<PaletteIcon />}>{t('blockMenu.color')}</Row>
      </BlockColorsItem>
      <TableRowHeaderItem>
        <Row icon={<HeaderIcon />}>{dict.drag_handle.header_row_menuitem}</Row>
      </TableRowHeaderItem>
      <TableColumnHeaderItem>
        <Row icon={<HeaderIcon column />}>{dict.drag_handle.header_column_menuitem}</Row>
      </TableColumnHeaderItem>
      <ColumnMenuItems blockId={block.id} onDone={() => focusEditor(editor)} />
      <Generic.Menu.Divider className="bn-menu-divider" />
      <RemoveBlockItem>
        <Row icon={<TrashIcon />} shortcut="editor.deleteBlock" className="text-red-600">
          {t('blockMenu.delete')}
        </Row>
      </RemoveBlockItem>
    </DragHandleMenu>
  )
}

/** BlockNote's side menu with this menu on its handle (BlockNoteView gets sideMenu={false}). */
export function BlockSideMenu() {
  return <SideMenuController sideMenu={(props) => <SideMenu {...props} dragHandleMenu={BlockMenu} />} />
}
