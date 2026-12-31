import { useEffect, useMemo, useReducer, useRef } from 'react'
import { fileItem, fileItems, FILES_MAX, type FileItem } from '@inkling/shared'
import { uploadFileRecord } from '../../../api'
import { useT } from '../../../i18n'
import { filterUploadable } from '../../../lib/fileDrop'
import { cellValue, changeCell, changedCell, withFileAt, withFiles } from '../../../lib/filesCell'
import { toast } from '../../../lib/toast'

/**
 * Adding and removing the files of one cell (docs/adr/2952-*). Files go up one after another, to the row's page, and into
 * the cell together: one step for the table's undo. The upload goes on when the cell is scrolled out of sight, and ends in
 * what the cell has by then.
 */
export function useFilesCell(o: { fieldId: string; value: unknown; wsId?: string; rowId?: string; onCommit: (value: unknown) => void }) {
  const t = useT()
  const items = useMemo(() => fileItems(o.value), [o.value])
  const key = `${o.rowId}:${o.fieldId}`
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const known = changedCell(key)
  known?.latest.show(items)
  useEffect(() => {
    known?.watchers.add(redraw)
    return () => void known?.watchers.delete(redraw)
  }, [known])
  const commitRef = useRef(o.onCommit)
  commitRef.current = o.onCommit

  const start = () => {
    const cell = changeCell(key, items)
    cell.watchers.add(redraw)
    const commit = (next: FileItem[]) => {
      commitRef.current(cellValue(next))
      cell.latest.send(next)
    }
    const count = (d: number) => {
      cell.waiting += d
      for (const w of cell.watchers) w()
    }
    return { cell, latest: cell.latest, commit, count }
  }

  const add = (files: File[]) => {
    const { wsId, rowId } = o
    if (!wsId || !rowId) return
    const { cell, latest, commit, count } = start()
    const fit = filterUploadable(files)
    const list = fit.slice(0, Math.max(0, FILES_MAX - latest.now().length - cell.waiting))
    if (list.length < fit.length) toast({ message: t('files.full', { max: FILES_MAX }) })
    if (!list.length) return
    count(list.length)
    cell.queue = cell.queue.then(async () => {
      const done: FileItem[] = []
      for (const f of list) {
        try {
          done.push(fileItem(await uploadFileRecord(wsId, f, rowId)))
        } catch (e) {
          toast({ message: `${t('fileDrop.uploadFailed', { name: f.name })} ${(e as Error).message}`, wrap: true })
        } finally {
          count(-1)
        }
      }
      if (done.length) commit(withFiles(latest.now(), done))
    })
  }

  const remove = (file: FileItem) => {
    const { latest, commit } = start()
    const now = latest.now()
    const at = now.findIndex((f) => f.url === file.url)
    if (at < 0) return
    commit(now.filter((f) => f.url !== file.url))
    // the file itself stays with the row, so it can come back
    toast({ message: t('files.removed', { name: file.name }), actionLabel: t('toast.undo'), onAction: () => commit(withFileAt(latest.now(), file, at)) })
  }

  return { items, uploading: known?.waiting ?? 0, add, remove }
}
