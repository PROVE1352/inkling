// "/new database" (docs/adr/2671-*): the start screen, then the new database under this page and its first view
// where the slash was typed. Nothing goes into the document before the database exists.
import type { BlockNoteEditor } from '@blocknote/core'
import { t } from '../../i18n'
import { openNewDatabase } from '../../lib/newDatabase'
import { insertFromSlash, type SlashEditor } from '../../lib/slashInsert'
import type { SlashItem } from '../../lib/slashLayout'

export function newDatabaseSlashItems(editor: BlockNoteEditor<any, any, any>, place: { wsId?: string; pageId?: string }): SlashItem[] {
  const { wsId, pageId } = place
  if (!wsId || !pageId || !('pageEmbed' in editor.schema.blockSchema)) return []
  return [
    {
      key: 'db_new',
      title: t('palette.newDatabase'),
      // search data, not display text: English and Korean in every locale
      aliases: ['new database', 'database', 'db', 'table', '새 데이터베이스', '데이터베이스', '디비', '표 만들기'],
      onItemClick: () => {
        const { id } = editor.getTextCursorPosition().block
        openNewDatabase({
          wsId,
          parentId: pageId,
          onCreated: (page) => {
            // the line may be gone by now (someone else editing): then where the caret is
            if (editor.getBlock(id)) editor.setTextCursorPosition(id, 'end')
            insertFromSlash(editor as unknown as SlashEditor, { type: 'pageEmbed', props: { pageId: page.id, viewId: '' } }, 'below')
            editor.focus()
          },
          onCancel: () => editor.focus(),
        })
      },
    },
  ]
}
