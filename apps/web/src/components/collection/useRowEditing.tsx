import { useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { BATCH_MAX_ROWS } from '@inkling/shared'
import { isReadOnlyFieldType } from '@inkling/shared'
import type { BatchUpdateRowsInput, CollectionField, CollectionViewDTO, CreateRowInput, MemberDTO, RowDTO, RowTemplateDTO, RowTemplateListDTO } from '@inkling/shared'
import { ApiError, api, isPageLockedError, qk, useDeletePage, useRestorePage, useUpdateFields, useUpdateProps, useUpdateRowTitle, type CollectionBundle } from '../../api'
import { useT } from '../../i18n'
import { TITLE_KEY, changeOf, createCellUndo, sameRow, stillRight, type CellChange, type CellPatch } from '../../lib/cellUndo'
import { batchUpdateRows } from '../../lib/collectionApi'
import { applyGridPaste } from '../../lib/collectionPaste'
import { newRowPropsFor } from '../../lib/newRowProps'
import { OPTION_COLORS } from '../../lib/optionColors'
import { holdRows } from '../../lib/rowsNotices'
import { qkRowTemplates, useCreateRow } from '../../lib/rowTemplatesApi'
import { toast } from '../../lib/toast'
import { RowInputsModal } from './RowTemplateMenus'
import { S } from './strings'

/** `version`: of the stored cells; a guest gets none (it would say something about cells they do not see). */
type FreshRow = Pick<RowDTO, 'id' | 'title' | 'props'> & { version?: string }
/** Where the rows can only be written one by one, a step of more than this is refused as a whole. */
const ROWS_ONE_BY_ONE = 20
const goneRow = (e: unknown): null => {
  if (e instanceof ApiError && (e.status === 404 || e.code === 'NOT_A_ROW')) return null
  throw e
}

/**
 * Editing the rows of one collection view: cells, titles, options, paste, new rows and undo, as the view
 * components ask for them. Used by the database inside a page (blocks/DbViewEmbed.tsx, docs/adr/2830-*) and by
 * the database's own page (CollectionView.tsx, docs/adr/2954-*), which has its own menu of row templates.
 */
export function useRowEditing(o: {
  wsId: string
  collectionId: string
  view: CollectionViewDTO | undefined
  fields: CollectionField[]
  rows: RowDTO[]
  /** the real member list (paste looks names up in it) */
  members: MemberDTO[] | undefined
  /** guests edit cells and rows, never properties: no new options, no paste, no people; and they delete nothing */
  guest: boolean
  openRow: (rowId: string) => void
  /** something was written from this view */
  onWrite?: () => void
}) {
  const { wsId, collectionId, view, fields, rows, guest } = o
  const t = useT()
  const qc = useQueryClient()
  const updateProps = useUpdateProps(collectionId)
  const updateTitle = useUpdateRowTitle(wsId, collectionId)
  const updateFields = useUpdateFields(collectionId)
  const deletePage = useDeletePage(wsId)
  const restorePage = useRestorePage(wsId)
  const createRow = useCreateRow(wsId, collectionId)
  const [createdRow, setCreatedRow] = useState<{ id: string; until: number } | null>(null)
  const [askInputs, setAskInputs] = useState<{ template: RowTemplateDTO; props: Record<string, unknown>; open: boolean } | null>(null)
  // the steps are of one database: another one shown in the same place starts with none
  const history = useRef<{ of: string; undo: ReturnType<typeof createCellUndo> } | null>(null)
  if (history.current?.of !== collectionId) history.current = { of: collectionId, undo: createCellUndo() }
  const undo = history.current.undo
  const rowsRef = useRef(rows)
  rowsRef.current = rows

  // A refused edit is put back by the mutation; say why, and look again at whether editing is allowed at all.
  const onError = (e: Error) => {
    if (isPageLockedError(e) || (e instanceof ApiError && e.status === 403)) qc.invalidateQueries({ queryKey: ['pageLock'] })
    toast({ message: e.message || (e instanceof ApiError && e.code === 'SUBITEM_CYCLE' ? t('errors.SUBITEM_CYCLE') : t('common.failed')), wrap: true })
  }

  // Not `mutate`: its callbacks are lost when this view goes away, and a field saved on the way out would fail in silence.
  const writes = useRef(new Set<Promise<unknown>>())
  const track = <T,>(p: Promise<T>): Promise<T> => {
    writes.current.add(p)
    const free = holdRows()
    const end = () => {
      writes.current.delete(p)
      free()
    }
    p.then(end, end)
    return p
  }
  const write = (rowId: string, patch: Record<string, unknown>) => {
    const { [TITLE_KEY]: title, ...props } = patch
    if (title !== undefined) track(updateTitle.mutateAsync({ id: rowId, title: String(title ?? '') })).catch(onError)
    if (Object.keys(props).length) track(updateProps.mutateAsync({ id: rowId, props })).catch(onError)
    o.onWrite?.()
  }
  const edit = (rowId: string, patch: Record<string, unknown>) => {
    const row = rowsRef.current.find((r) => r.id === rowId)
    if (row) undo.add(changeOf(row, patch))
    write(rowId, patch)
  }
  /** Several rows at once (a cleared range): one request and one step, however many there are. */
  const editMany = (list: { rowId: string; patch: Record<string, unknown> }[]) => {
    // relations are checked row by row, and a guest has no way to write several
    const relations = new Set(fields.filter((f) => f.type === 'relation').map((f) => f.id))
    const alone = guest || list.length < 2 ? list : list.filter((x) => Object.keys(x.patch).some((k) => relations.has(k)))
    const together = list.filter((x) => !alone.includes(x))
    for (const x of alone) edit(x.rowId, x.patch)
    if (!together.length) return
    const byId = new Map(rowsRef.current.map((r) => [r.id, r]))
    const send: BatchUpdateRowsInput['rows'] = []
    for (const { rowId, patch } of together) {
      const row = byId.get(rowId)
      if (row) undo.add(changeOf(row, patch))
      const { [TITLE_KEY]: title, ...props } = patch
      send.push({ id: rowId, ...(title !== undefined ? { title: String(title ?? '') } : {}), ...(Object.keys(props).length ? { props } : {}) })
    }
    const wrote = new Map(together.map((x) => [x.rowId, x.patch]))
    const run = async () => {
      await qc.cancelQueries({ queryKey: qk.collection(collectionId) })
      qc.setQueryData<CollectionBundle>(qk.collection(collectionId), (old) =>
        old && {
          ...old,
          rows: old.rows.map((r) => {
            const patch = wrote.get(r.id)
            if (!patch) return r
            const { [TITLE_KEY]: title = r.title, ...props } = patch
            return { ...r, title: String(title ?? ''), props: { ...r.props, ...props } }
          }),
        },
      )
      try {
        await batchUpdateRows(collectionId, send)
      } finally {
        qc.invalidateQueries({ queryKey: qk.collection(collectionId) }) // what was refused is shown as it is
        if (send.some((r) => r.title !== undefined)) qc.invalidateQueries({ queryKey: ['pages'] })
      }
    }
    track(run()).catch(onError)
    o.onWrite?.()
  }

  // What is on the screen may be 15 seconds old, and someone else's newer value must stay (docs/adr/2831-*): the server
  // compares and writes in one step, all rows of the step at once, and says what it found.
  const putBackAll = async (step: CellPatch[]): Promise<FreshRow[]> => {
    const rowsToSend = step.map(({ rowId, patch, was }) => {
      const split = ({ [TITLE_KEY]: title, ...props }: Record<string, unknown>) => ({
        ...(title !== undefined ? { title: String(title ?? '') } : {}),
        ...(Object.keys(props).length ? { props } : {}),
      })
      return { id: rowId, ...split(patch), was: split(was) }
    })
    const found: FreshRow[] = []
    for (let i = 0; i < rowsToSend.length; i += BATCH_MAX_ROWS) {
      const body = { rows: rowsToSend.slice(i, i + BATCH_MAX_ROWS) }
      found.push(...(await track(api<{ rows: FreshRow[] }>(`/api/pages/${collectionId}/collection/rows/batch`, { method: 'PATCH', body: JSON.stringify(body) }))).rows)
    }
    return found
  }
  // Relations are checked row by row, a guest has no way to write several, and one locked row refuses the lot.
  const readRow = (id: string) => api<{ row: FreshRow }>(`/api/pages/${id}/row?raw=1`).then((r) => r.row, goneRow)
  const putBack = async (p: CellPatch): Promise<FreshRow | null> => {
    for (let tries = 0; ; tries++) {
      const at = await readRow(p.rowId)
      const patch = at && stillRight(at, p)
      if (!patch) return at
      const { [TITLE_KEY]: title, ...props } = patch
      try {
        if (Object.keys(props).length) await track(updateProps.mutateAsync({ id: p.rowId, props, baseVersion: at.version }))
        if (title !== undefined) await track(updateTitle.mutateAsync({ id: p.rowId, title: String(title ?? '') }))
        return at
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'ROW_VERSION_CONFLICT') || tries > 1) throw e
      }
    }
  }
  // A whole row (docs/adr/2954-*): one that was added goes to the trash, one that went there comes back. A row that
  // someone filled in since it was added stays; its text cannot be compared here, so the message has the way back.
  const stepRow = async (dir: 'undo' | 'redo', row: NonNullable<ReturnType<typeof undo.nextRow>>) => {
    try {
      if (row.away) {
        if (row.made && dir === 'undo') {
          const now = await readRow(row.rowId)
          if (!now) return undo.passRow(dir, false)
          const typed = fields.filter((f) => !isReadOnlyFieldType(f.type)).map((f) => f.id)
          if (!sameRow(now, row.made, typed)) {
            undo.passRow(dir, false)
            toast({ message: t('dbView.undoRowKept'), wrap: true })
            return
          }
        }
        await track(deletePage.mutateAsync(row.rowId))
      } else await track(restorePage.mutateAsync(row.rowId))
      undo.passRow(dir, true)
      toast({
        message: t(row.away ? 'dbView.rowTrashed' : 'dbView.rowBack'),
        ...(row.away ? { actionLabel: t('toast.undo'), onAction: () => stepUndo(dir === 'undo' ? 'redo' : 'undo') } : {}),
      })
    } catch (e) {
      // gone for good, or already where it should be: the steps before it are still there to take
      if (e instanceof ApiError && (e.status === 404 || e.status === 400)) undo.passRow(dir, false)
      throw e
    } finally {
      qc.invalidateQueries({ queryKey: qk.collection(collectionId) })
    }
  }
  const steps = useRef<Promise<unknown>>(Promise.resolve())
  const stepUndo = (dir: 'undo' | 'redo') => {
    const step = async () => {
      await Promise.allSettled(writes.current)
      const row = undo.nextRow(dir)
      if (row) return stepRow(dir, row)
      const next = undo.next(dir)
      if (!next.length) return
      const relations = new Set(fields.filter((f) => f.type === 'relation').map((f) => f.id))
      const part = (keep: (key: string) => boolean): CellPatch[] =>
        next.flatMap(({ rowId, patch, was }) => {
          const keys = Object.keys(patch).filter(keep)
          const pick = (o: Record<string, unknown>) => Object.fromEntries(keys.map((k) => [k, o[k]]))
          return keys.length ? [{ rowId, patch: pick(patch), was: pick(was) }] : []
        })
      const oneByOne = async (list: CellPatch[]) => {
        const got: FreshRow[] = []
        for (const p of list) {
          const row = await putBack(p)
          if (row) got.push(row)
        }
        return got
      }
      let found: FreshRow[]
      await qc.cancelQueries({ queryKey: qk.collection(collectionId) }) // an answer from before this step
      try {
        const plain = guest ? [] : part((k) => !relations.has(k))
        const written = await putBackAll(plain).catch((e) => {
          if (isPageLockedError(e) && plain.length <= ROWS_ONE_BY_ONE) return oneByOne(plain)
          throw e
        })
        found = written
        for (const r of await oneByOne(guest ? next : part((k) => relations.has(k)))) {
          const same = found.find((x) => x.id === r.id)
          if (!same) found.push(r)
          else same.props = { ...r.props, ...same.props }
        }
        const done = undo[dir](found)
        const put = new Map(done?.patches.map((p) => [p.rowId, p.patch]))
        const seen = new Map(found.map((r) => [r.id, r]))
        qc.setQueryData<CollectionBundle>(qk.collection(collectionId), (old) =>
          old && {
            ...old,
            rows: old.rows.map((r) => {
              const now = seen.get(r.id)
              if (!now) return r
              const { [TITLE_KEY]: title = now.title, ...props } = put.get(r.id) ?? {}
              return { ...r, title: String(title ?? ''), props: { ...r.props, ...now.props, ...props } }
            }),
          },
        )
        if (done?.skipped) toast({ message: t('dbView.undoKept') })
      } finally {
        qc.invalidateQueries({ queryKey: qk.collection(collectionId) }) // and show what is there now
      }
      if (next.some((p) => TITLE_KEY in p.patch)) qc.invalidateQueries({ queryKey: ['pages'] })
    }
    steps.current = steps.current.then(() => {
      const free = holdRows()
      return step().finally(free)
    }).catch(onError)
  }

  const onAddOption = (fieldId: string, name: string): string => {
    const id = crypto.randomUUID().slice(0, 8)
    const next = fields.map((f) =>
      f.id === fieldId
        ? { ...f, options: [...(f.options ?? []), { id, name, color: OPTION_COLORS[(f.options?.length ?? 0) % OPTION_COLORS.length] }] }
        : f,
    )
    updateFields.mutate({ fields: next, baseFields: fields }, { onError })
    return id
  }

  const onPasteGrid = (grid: string[][], shown: RowDTO[], cols: CollectionField[], anchorRow: number, anchorCol: number) =>
    void applyGridPaste({ pageId: collectionId, fields, cols, rows: shown, grid, anchorRow, anchorCol, members: o.members })
      .then((r) => toast({ message: S.pasteRows(r.updated + r.created) }))
      .catch((e: Error) => toast({ message: `${S.pasteFailed}: ${e.message}` }))
      .finally(async () => {
        qc.invalidateQueries({ queryKey: ['pages'] })
        await qc.invalidateQueries({ queryKey: qk.collection(collectionId) })
        // what the paste wrote is known only now (dates, numbers and option names were read from text);
        // the rows it added stay when it is undone
        const now = new Map(qc.getQueryData<CollectionBundle>(qk.collection(collectionId))?.rows.map((r) => [r.id, r]))
        const width = Math.max(...grid.map((l) => l.length))
        const keys = [TITLE_KEY, ...cols.map((c) => c.id)].slice(anchorCol, anchorCol + width)
        const changes: CellChange[] = []
        for (const was of shown.slice(anchorRow, anchorRow + grid.length)) {
          const row = now.get(was.id)
          const change = row && changeOf(was, Object.fromEntries(keys.map((k) => [k, k === TITLE_KEY ? row.title : (row.props[k] ?? null)])))
          if (change) changes.push(change)
        }
        undo.addStep(changes)
      })

  /** One new row, as a step that can be undone (not by a guest, who may delete nothing). */
  const createOne = (input: Omit<CreateRowInput, 'tz'>, onMade: (rowId: string) => void) =>
    void track(
      new Promise<void>((settled) =>
        createRow.mutate(input, {
          onSuccess: (r) => {
            if (!guest) undo.addRow({ rowId: r.row.id, made: { id: r.row.id, title: r.row.title, props: r.row.props ?? {} } })
            onMade(r.row.id)
          },
          onError,
          onSettled: () => settled(),
        }),
      ),
    )
  const showCreated = (rowId: string) => setCreatedRow({ id: rowId, until: Date.now() + 15000 })

  const runCreate = (template: RowTemplateDTO | null, props: Record<string, unknown>, open: boolean, inputs?: Record<string, string>) =>
    createOne(
      { ...(template ? { template: template.id } : {}), ...(Object.keys(props).length ? { props } : {}), ...(inputs ? { inputs } : {}) },
      (rowId) => {
        setAskInputs(null)
        if (open) o.openRow(rowId)
        else showCreated(rowId)
      },
    )

  /**
   * A new row through the database's default template, with the values the view's filters ask for and
   * `props` (a board column) over them. The templates are asked for now, not when the page opens.
   */
  const create = async (props: Record<string, unknown> = {}, open = false) => {
    if (createRow.isPending) return
    const wanted = { ...(view ? newRowPropsFor(view.config, fields, { people: !guest }) : {}), ...props }
    const list = await qc
      .fetchQuery({
        queryKey: qkRowTemplates(collectionId),
        queryFn: () => api<RowTemplateListDTO>(`/api/pages/${collectionId}/collection/row-templates`),
        staleTime: 30_000,
      })
      .catch(() => null) // the server still applies its default template
    const template = list?.templates.find((x) => x.isDefault)
    if (template?.inputs.length) setAskInputs({ template, props: wanted, open })
    else runCreate(null, wanted, open)
  }

  const dialogs: ReactNode = askInputs && (
    <RowInputsModal
      template={askInputs.template}
      busy={createRow.isPending}
      onCancel={() => setAskInputs(null)}
      onCreate={(inputs) => runCreate(askInputs.template, askInputs.props, askInputs.open, inputs)}
    />
  )

  return {
    onCommitProps: edit,
    onCommitMany: editMany,
    onUpdateTitle: (rowId: string, title: string) => edit(rowId, { [TITLE_KEY]: title }),
    onAddOption: guest ? undefined : onAddOption,
    onPasteGrid: guest ? undefined : onPasteGrid,
    onDeleteRow: guest
      ? undefined
      : (rowId: string) =>
          {
            track(
              deletePage.mutateAsync(rowId).then(() => {
                undo.addRow({ rowId })
                qc.invalidateQueries({ queryKey: qk.collection(collectionId) })
              }),
            ).catch(onError)
            o.onWrite?.()
          },
    create,
    createOne,
    showCreated,
    creating: createRow.isPending,
    createdRow,
    onCreatedRowShown: () => setCreatedRow(null),
    stepUndo,
    dialogs,
  }
}
