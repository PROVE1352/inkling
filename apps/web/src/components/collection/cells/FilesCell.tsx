import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { fileItems, isPictureItem, type FileItem } from '@inkling/shared'
import { useT } from '../../../i18n'
import { UPLOAD_ACCEPT, useFileDropZone } from '../../../lib/fileDrop'
import { listenForPaste, pickFiles } from '../../../lib/filesCell'
import { useIsGuest } from '../../../lib/useGuest'
import { FileTextIcon, PlusIcon, UploadIcon, XIcon } from '../../Icons'
import { openImageViewer } from '../../imageViewer/openImageViewer'
import { useCellTabIndex, useInGrid } from '../gridContext'
import { CellPopup } from './CellPopup'
import { EmptyMark } from './EmptyMark'
import { useFilesCell } from './useFilesCell'

/** Files drawn in a table cell, a card or a list line; the rest is a number. */
const SHOWN = 3

/** The picture, or a sheet of paper for another file and for one that cannot be loaded. */
function Thumb({ file, className }: { file: FileItem; className: string }) {
  const [failed, setFailed] = useState(false)
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded bg-hover text-sub ${className}`
  return isPictureItem(file) && !failed ? (
    <img src={file.url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} className={`${box} object-cover`} />
  ) : (
    <span className={box}>
      <FileTextIcon size={14} />
    </span>
  )
}

/** On cards and list lines, which are pressed as a whole: small pictures, and the names of other files. */
export function FilesValue({ value }: { value: unknown }) {
  const t = useT()
  const items = fileItems(value)
  if (!items.length) return null
  return (
    <span role="img" aria-label={items.map((f) => f.name).join(', ')} className="inline-flex min-w-0 max-w-full items-center gap-1">
      {items.slice(0, SHOWN).map((f) =>
        isPictureItem(f) ? (
          <Thumb key={f.url} file={f} className="h-5 w-5" />
        ) : (
          <span key={f.url} className="inline-flex min-w-0 items-center gap-1">
            <FileTextIcon size={12} className="shrink-0 text-sub" />
            <span className="truncate text-sm text-ink">{f.name}</span>
          </span>
        ),
      )}
      {items.length > SHOWN && <span className="shrink-0 text-xs text-sub">{t('files.more', { n: items.length - SHOWN })}</span>}
    </span>
  )
}

/** One file of a cell: a press shows the picture large, or downloads the file. */
function FileButton({ file, items, size, named, tabIndex, first }: { file: FileItem; items: FileItem[]; size: string; named: boolean; tabIndex?: number; first?: boolean }) {
  const t = useT()
  const picture = isPictureItem(file)
  const cls = `inline-flex items-center gap-1.5 rounded text-left text-sm text-ink ${picture && !named ? 'shrink-0' : 'min-w-0'} hover:opacity-85`
  const inside = (
    <>
      <Thumb file={file} className={size} />
      {(named || !picture) && <span className="truncate">{file.name}</span>}
    </>
  )
  // in a table that may not be changed, Enter on the cell shows the first file
  const opener = first ? { 'data-cell-edit': '' } : {}
  if (!picture) {
    return (
      <a href={file.url} target="_blank" rel="noreferrer noopener" {...opener} tabIndex={tabIndex} title={file.name} aria-label={t('files.download', { name: file.name })} className={cls}>
        {inside}
      </a>
    )
  }
  return (
    <button
      type="button"
      {...opener}
      tabIndex={tabIndex}
      title={file.name}
      aria-label={t('files.open', { name: file.name })}
      onClick={() => {
        const pictures = items.filter(isPictureItem)
        openImageViewer(pictures.map((f) => ({ src: f.url, title: f.name })), pictures.indexOf(file))
      }}
      className={cls}
    >
      {inside}
    </button>
  )
}

/**
 * A files cell (docs/adr/2952-*): the files, and a list to choose, look at and take out. Files also come by dropping them on
 * the cell, or by a paste while the cell is chosen. Guests and whoever may not edit the row see them.
 */
export function FilesCell({
  fieldId,
  value,
  onCommit,
  rowId,
  readOnly,
  onRowPage,
}: {
  fieldId: string
  value: unknown
  onCommit: (value: unknown) => void
  rowId?: string
  readOnly?: boolean
  /** the row's own page: larger, and all of them */
  onRowPage?: boolean
}) {
  const t = useT()
  const { wsId } = useParams()
  const guest = useIsGuest()
  const inGrid = useInGrid()
  const tabIndex = useCellTabIndex()
  const canEdit = !readOnly && !guest && !!rowId && !!wsId
  const { items, uploading, add, remove } = useFilesCell({ fieldId, value, wsId, rowId, onCommit })
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const over = useFileDropZone(ref, add, canEdit)

  const addRef = useRef(add)
  addRef.current = add
  useEffect(() => {
    if (!canEdit || !ref.current) return
    return listenForPaste({ root: ref.current, popup: () => listRef.current, take: (files) => addRef.current(files) })
  }, [canEdit])

  const large = !!onRowPage && !inGrid
  const shown = large ? items : items.slice(0, SHOWN)
  const label = items.length ? t('files.edit', { count: items.length }) : t('files.editNone')

  return (
    <div
      ref={ref}
      className={`group/files flex w-full min-w-0 items-center ${large ? 'min-h-[34px] flex-wrap gap-1.5 px-2 py-1' : 'h-full min-h-[30px] gap-1 overflow-hidden px-2'} ${
        over ? 'rounded bg-accent-soft ring-1 ring-inset ring-accent' : ''
      }`}
    >
      {shown.map((f, i) => (
        <FileButton key={f.url} file={f} items={items} size={large && isPictureItem(f) ? 'h-16 w-16' : 'h-[26px] w-[26px]'} named={false} tabIndex={tabIndex} first={inGrid && !canEdit && i === 0} />
      ))}
      {items.length > shown.length && <span className="shrink-0 text-xs text-sub">{t('files.more', { n: items.length - shown.length })}</span>}
      {uploading > 0 && (
        <span role="status" className="shrink-0 whitespace-nowrap text-xs text-sub">
          {t('files.uploading', { count: uploading })}
        </span>
      )}
      {canEdit ? (
        <button
          type="button"
          data-cell-edit
          tabIndex={tabIndex}
          aria-expanded={open}
          aria-label={label}
          title={label}
          onClick={() => setOpen((v) => !v)}
          className={`flex min-w-6 flex-1 items-center rounded text-left text-sub hover:bg-hover ${large ? 'min-h-[26px]' : 'h-full'}`}
        >
          {items.length || uploading ? (
            <PlusIcon size={14} className="mx-0.5 opacity-0 group-focus-within/files:opacity-100 group-hover/files:opacity-100 pointer-coarse:opacity-100" />
          ) : (
            <EmptyMark />
          )}
        </button>
      ) : (
        !items.length && <EmptyMark />
      )}
      {open && canEdit && (
        <CellPopup anchorRef={ref} onClose={close} className="w-72">
          <div ref={listRef}>
            {items.length > 0 && (
              <ul className="nd-scroll max-h-72 pb-1">
                {items.map((f) => (
                  <li key={f.url} className="flex min-w-0 items-center gap-1 px-1 py-0.5">
                    <span className="flex min-w-0 flex-1">
                      <FileButton file={f} items={items} size="h-9 w-9" named />
                    </span>
                    <button
                      type="button"
                      aria-label={t('files.remove', { name: f.name })}
                      title={t('files.remove', { name: f.name })}
                      onClick={(e) => {
                        // the button goes with its line: the list keeps the focus, so it stays open for the next one
                        e.currentTarget.closest('[data-cell-popup]')?.querySelector<HTMLElement>('[data-files-pick]')?.focus()
                        remove(f)
                      }}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-sub hover:bg-hover hover:text-ink pointer-coarse:h-11 pointer-coarse:w-11"
                    >
                      <XIcon size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button"
              data-files-pick
              onClick={() => pickFiles(UPLOAD_ACCEPT, (files) => addRef.current(files))}
              className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
            >
              <UploadIcon size={14} className="shrink-0 text-sub" />
              {t('files.pick')}
            </button>
            <p className="break-keep px-2 pb-1 pt-0.5 text-xs leading-relaxed text-sub">{t('files.hint')}</p>
          </div>
        </CellPopup>
      )}
    </div>
  )
}
