// The toolbar over selected text: BlockNote's, with inline code and a comment button beside the styles. The
// alignments and the indents, used less, are behind ⋯ — BlockNote's own buttons, so tables keep working.
import { useState } from 'react'
import {
  BasicTextStyleButton,
  BlockTypeSelect,
  ColorStyleButton,
  CreateLinkButton,
  FileCaptionButton,
  FileDeleteButton,
  FileDownloadButton,
  FilePreviewButton,
  FileRenameButton,
  FileReplaceButton,
  FormattingToolbar,
  FormattingToolbarController,
  NestBlockButton,
  TableCellMergeButton,
  TextAlignButton,
  UnnestBlockButton,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
} from '@blocknote/react'
import { useT } from '../i18n'
import { commentTarget, type TargetEditor } from '../lib/blockTargets'
import { requestBlockComment } from '../lib/commentRequest'
import { useEditorComments } from './editorComments'
import { MessageIcon, MoreHorizontalIcon } from './Icons'

function CommentButton() {
  const editor = useBlockNoteEditor<any, any, any>()
  const Components = useComponentsContext()!
  const t = useT()
  const label = t('formatBar.comment')
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      data-test="comment"
      label={label}
      mainTooltip={label}
      icon={<MessageIcon size={16} />}
      onClick={() => requestBlockComment(commentTarget(editor as unknown as TargetEditor))}
    />
  )
}

function MoreButton() {
  const Components = useComponentsContext()!
  const t = useT()
  const [open, setOpen] = useState(false)
  const label = t('formatBar.more')
  return (
    <Components.Generic.Popover.Root open={open} onOpenChange={setOpen} position="bottom-end">
      <Components.Generic.Popover.Trigger>
        <Components.FormattingToolbar.Button
          className="bn-button"
          data-test="more"
          label={label}
          mainTooltip={label}
          icon={<MoreHorizontalIcon size={16} />}
          onClick={() => setOpen((v) => !v)}
        />
      </Components.Generic.Popover.Trigger>
      <Components.Generic.Popover.Content className="bn-popover-content bn-form-popover" variant="form-popover">
        <div className="flex gap-0.5">
          <TextAlignButton textAlignment="left" />
          <TextAlignButton textAlignment="center" />
          <TextAlignButton textAlignment="right" />
          <NestBlockButton />
          <UnnestBlockButton />
        </div>
      </Components.Generic.Popover.Content>
    </Components.Generic.Popover.Root>
  )
}

function FormatBarButtons() {
  const editor = useBlockNoteEditor<any, any, any>()
  const comments = useEditorComments()
  // like BlockNote's own buttons: nothing in a body that cannot be edited
  const { editable, text } = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      editable: e.isEditable,
      text: (e.getSelection()?.blocks ?? [e.getTextCursorPosition().block]).some((b) => b.content !== undefined),
    }),
  })
  return (
    <FormattingToolbar>
      <BlockTypeSelect />
      <TableCellMergeButton />
      <FileCaptionButton />
      <FileReplaceButton />
      <FileRenameButton />
      <FileDeleteButton />
      <FileDownloadButton />
      <FilePreviewButton />
      <BasicTextStyleButton basicTextStyle="bold" />
      <BasicTextStyleButton basicTextStyle="italic" />
      <BasicTextStyleButton basicTextStyle="underline" />
      <BasicTextStyleButton basicTextStyle="strike" />
      <BasicTextStyleButton basicTextStyle="code" />
      <ColorStyleButton />
      <CreateLinkButton />
      {editable && comments && <CommentButton />}
      {editable && text && <MoreButton />}
    </FormattingToolbar>
  )
}

/** Goes inside BlockNoteView with formattingToolbar={false}. */
export function FormatBar() {
  return <FormattingToolbarController formattingToolbar={FormatBarButtons} />
}
