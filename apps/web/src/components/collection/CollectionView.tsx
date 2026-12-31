import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { CollectionField, RowDTO, RowTemplateDTO, ViewConfig, ViewType } from '@inkling/shared'
import {
  qk,
  usePages,
  useCollection,
  useCreateView,
  useDeleteView,
  useMe,
  useMembers,
  useUpdateFields,
  useUpdatePage,
  useUpdateView,
  type CollectionBundle,
} from '../../api'
import { applyView, membersWithPeople, orderedFields } from '../../lib/collection'
import {
  useCreateRowTemplate,
  useDeleteRowTemplate,
  useRowTemplates,
  useUpdateRowTemplate,
} from '../../lib/rowTemplatesApi'
import { useExperimental } from '../../lib/collectionApi'

import { exportCsv, exportXlsx, toHtmlTable, toTsv, viewGrid } from '../../lib/spreadsheet'
import { toast } from '../../lib/toast'
import { tallyVotes } from '../../lib/votes'
import { useVoting } from '../../lib/votesApi'
import { useT } from '../../i18n'
import { Spinner } from '../Spinner'
import { AgentBrief, copyBrief } from './AgentBrief'
import { BoardView } from './BoardView'
import { FlowView } from './lazyFlow'
import { CalendarView } from './CalendarView'
import { CollectionMenu } from './CollectionMenu'
import { EmptyDatabase } from './EmptyDatabase'
import { FieldsModal } from './FieldsModal'
import { AutomationsModal } from './AutomationsModal'
import { ConnectModal } from './ConnectModal'
import { useFeatureOff } from '../quota/features'
import { RowHistoryModal } from './RowHistoryModal'
import { GalleryView } from './GalleryView'
import { ImportModal } from './ImportModal'
import { NewRowButton, RowInputsModal, RowTemplatesModal } from './RowTemplateMenus'
import { RowTemplateEditor } from './RowTemplateEditor'
import { useIsGuest } from '../../lib/useGuest'
import { CollectionReadOnlyContext, CollectionSetupLockedContext } from './readOnlyContext'
import { CollectionRefsContext } from './refsContext'
import { SheetSyncModal } from './SheetSyncModal'
import { PropertiesMenu } from './PropertiesMenu'
import { S } from './strings'
import { TableView } from './TableView'
import { TimelineView } from './TimelineView'
import { ChartView } from './ChartView'
import { FormView } from './FormView'
import { withFormulas } from '../../lib/formulas'
import { defaultFormSettings, parentOf, subItemsField, taskBoardOf, viewConfigChanges } from '@inkling/shared'
import { ListView } from './ListView'
import { ViewSettings } from './ViewSettings'
import { useDatabaseKeys } from './useDatabaseKeys'
import { useRowEditing } from './useRowEditing'
import { ViewTabs } from './ViewTabs'
import { VoteSummary } from './VoteSummary'
import { VotingContext } from './votingContext'

export function CollectionView({
  wsId,
  pageId,
  readOnly = false,
  mayVote = true,
}: {
  wsId: string
  pageId: string
  /** may comment here, and so vote (docs/adr/2901-*): a locked database can still be voted in */
  mayVote?: boolean
  /** Page edit lock denies editing (docs/adr/0970-*): display only, no writes from this view. */
  readOnly?: boolean
}) {
  const t = useT()
  const qc = useQueryClient()
  const collection = useCollection(pageId)
  const members = useMembers(wsId)
  // A page guest edits cells and adds rows at most: properties, views, templates, deleting and moving rows, import,
  // paste and export are for members, and so is voting (docs/adr/2146-*, 2901-*). The server refuses them all the same.
  const guest = useIsGuest(wsId)
  const schemaLocked = readOnly || guest

  const updateFields = useUpdateFields(pageId)
  const saveProperties = useUpdateFields(pageId) // the dialog's own: it shows its error
  const createView = useCreateView(pageId)
  const updateView = useUpdateView(pageId)
  const deleteView = useDeleteView(pageId)
  const voting = useVoting(pageId, mayVote && !guest)
  const updatePage = useUpdatePage(wsId)
  // Row templates (docs/adr/1180-*): every "new row" goes through one create call.
  const me = useMe()
  const navigate = useNavigate()
  const rowTemplates = useRowTemplates(pageId)
  const createTemplate = useCreateRowTemplate(pageId)
  const updateTemplate = useUpdateRowTemplate(pageId)
  const deleteTemplate = useDeleteRowTemplate(pageId)
  const [manageOpen, setManageOpen] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<string | null>(null)
  const [askInputs, setAskInputs] = useState<{
    template: RowTemplateDTO
    props?: Record<string, unknown>
    open?: boolean
  } | null>(null)

  const [fieldsOpen, setFieldsOpen] = useState(false)
  const [activeViewId, setActiveViewId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [syncOpen, setSyncOpen] = useState(false)
  const [automationsOpen, setAutomationsOpen] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const formsOff = useFeatureOff('public-forms')
  const [historyOpen, setHistoryOpen] = useState(false)
  const sheetsSync = useExperimental('sheets-sync')
  const pages = usePages(wsId)
  const pageMeta = useMemo(() => pages.data?.find((p) => p.id === pageId), [pages.data, pageId])

  const raw = collection.data
  const views = raw?.collection.views ?? []
  const fields = raw?.collection.fields ?? []
  // A guest's response names the people in its rows (`people`: user id → name), because guests
  // cannot read the member list. Display only: pickers and paste keep the real member list.
  const people = (raw as (CollectionBundle & { people?: Record<string, string> }) | undefined)?.people
  const memberNames = useMemo(() => membersWithPeople(members.data, people), [members.data, people])
  const parentField = subItemsField(fields, pageId)
  const taskBoard = taskBoardOf(fields, pageId)
  // Formulas recomputed from the rows' current props (after optimistic edits too), with the same
  // engine as the server (docs/adr/1825-*).
  const rowsWithFormulas = useMemo(() => (raw ? withFormulas(raw.rows, raw.collection.fields) : []), [raw])
  const data = raw ? { ...raw, rows: rowsWithFormulas } : raw
  const view = views.find((v) => v.id === activeViewId) ?? views[0]

  // Cells, titles, new and deleted rows, and their undo (docs/adr/2954-*): the same as for a database inside a page.
  const boxRef = useRef<HTMLDivElement>(null)
  const edit = useRowEditing({ wsId, collectionId: pageId, view, fields, rows: rowsWithFormulas, members: members.data, guest, openRow: (rowId) => navigate(`/w/${wsId}/p/${rowId}`) })
  useDatabaseKeys(boxRef, readOnly ? null : edit.stepUndo)

  // Keep the active view valid: fall back to the first view when missing or deleted
  useEffect(() => {
    if (!views.length) return
    if (!activeViewId || !views.some((v) => v.id === activeViewId)) {
      setActiveViewId(views[0].id)
    }
  }, [views, activeViewId])

  if (!data) {
    // only when there is nothing to show: one failed refresh leaves the database, and what is open over it, where it is
    return collection.isError ? (
      <div className="px-2 py-10 text-center text-sm text-sub">
        {t('collection.loadFailed')}
      </div>
    ) : (
      <div className="flex justify-center py-16">
        <Spinner size={22} />
      </div>
    )
  }

  const refs = data.refs ?? null

  // ---- spreadsheet: export / copy (current view: filters, sorts, visible columns) ----
  const exportCtx = () => {
    const cfg = view?.config ?? {}
    return {
      fields: orderedFields(fields, cfg),
      rows: applyView(data.rows, fields, cfg),
      members: memberNames,
      refs,
    }
  }
  const title = pageMeta?.title ?? t('collection.exportFileName')
  const onExportCsv = () => exportCsv(exportCtx(), title)
  const onExportXlsx = () =>
    void exportXlsx(exportCtx(), title).catch((e: Error) => toast({ message: e.message }))
  const onCopyTsv = async () => {
    const grid = viewGrid(exportCtx())
    try {
      const tsv = toTsv(grid)
      if ('ClipboardItem' in window && navigator.clipboard.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([tsv], { type: 'text/plain' }),
            'text/html': new Blob([toHtmlTable(grid)], { type: 'text/html' }),
          }),
        ])
      } else await navigator.clipboard.writeText(tsv)
      toast({ message: S.copied })
    } catch (e) {
      toast({ message: (e as Error).message })
    }
  }

  // ---- handlers ----
  // Sub-items on/off (docs/adr/2144-*): on adds a "Parent item" relation to this collection itself;
  // off keeps that field as a plain relation.
  const onToggleSubItems = () => {
    const next: CollectionField[] = parentField
      ? fields.map((f) => {
          if (f.id !== parentField.id || !f.relation) return f
          const { subItems: _drop, ...relation } = f.relation
          void _drop
          return { ...f, relation }
        })
      : [
          ...fields,
          {
            id: crypto.randomUUID().slice(0, 8),
            name: t('subItems.parentFieldName'),
            type: 'relation',
            relation: { targetPageId: pageId, subItems: true },
          },
        ]
    updateFields.mutate({ fields: next, baseFields: fields }, {
      onError: (e) => toast({ message: (e as Error).message }),
    })
  }


  const templates = rowTemplates.data?.templates ?? []
  const runCreate = (
    template: RowTemplateDTO | null,
    props?: Record<string, unknown>,
    open?: boolean,
    inputs?: Record<string, string>,
  ) =>
    edit.createOne(
      { template: template ? template.id : null, ...(props ? { props } : {}), ...(inputs ? { inputs } : {}) },
      (rowId) => {
        setAskInputs(null)
        if (open) navigate(`/w/${wsId}/p/${rowId}`)
        else if (view?.type === 'table') edit.showCreated(rowId)
      },
    )
  /** undefined = the default template (none → empty row), null = empty row. Prompts for inputs first. */
  const requestCreate = (templateId: string | null | undefined, props?: Record<string, unknown>, open?: boolean) => {
    const tpl =
      templateId === null
        ? null
        : templateId === undefined
          ? (templates.find((x) => x.isDefault) ?? null)
          : (templates.find((x) => x.id === templateId) ?? null)
    if (tpl && tpl.inputs.length > 0) setAskInputs({ template: tpl, props, open })
    else runCreate(tpl, props, open)
  }

  const onCreateRow = () => requestCreate(undefined)

  // "Add sub-item": a new row (through the default template like any new row) with this parent
  const onCreateSubItem = (parentRowId: string) => {
    if (parentField) requestCreate(undefined, { [parentField.id]: [parentRowId] })
  }

  // Board column "+": the column's option over the template's values, in the same request.
  const onCreateRowInColumn = (optionId: string | null) => {
    if (!view || view.type !== 'board') return
    const groupId = view.config.groupByFieldId
    requestCreate(undefined, optionId && groupId ? { [groupId]: optionId } : undefined)
  }

  // Calendar: [＋] on a date cell creates a row with that date (over the template's values).
  const onCreateRowOnDate = (dateFieldId: string, date: string) =>
    requestCreate(undefined, { [dateFieldId]: date })

  const onNewTemplate = () =>
    createTemplate.mutate({ name: t('rowTpl.newTemplateName') }, { onSuccess: (tpl) => setEditingTemplate(tpl.id) })

  const onReorderRow = async (rowId: string, sortOrder: number) => {
    // Optimistically update sortOrder in the cached collection rows (so board reordering doesn't jump).
    // Cancel an in-flight poll first: it started before this write and would land after it,
    // snapping the card back until the next poll (docs/adr/0853-*).
    await qc.cancelQueries({ queryKey: qk.collection(pageId) })
    qc.setQueryData<CollectionBundle>(qk.collection(pageId), (old) =>
      old
        ? {
            ...old,
            rows: old.rows.map((r) => (r.id === rowId ? { ...r, sortOrder } : r)),
          }
        : old,
    )
    updatePage.mutate(
      { id: rowId, input: { sortOrder } },
      { onSettled: () => qc.invalidateQueries({ queryKey: qk.collection(pageId) }) },
    )
  }

  const onUpdateConfig = (config: ViewConfig) => {
    // only what changed: someone else may be changing another setting of this view (docs/adr/2722-*)
    if (view) updateView.mutate({ viewId: view.id, input: { configPatch: viewConfigChanges(view.config, config) } })
  }

  const onCreateView = (name: string, type: ViewType) =>
    createView.mutate(
      // a new form asks for the title and the first properties (docs/adr/1820-*)
      { name, type, ...(type === 'form' ? { config: { form: defaultFormSettings(fields) } } : {}) },
      { onSuccess: (v) => setActiveViewId(v.id) },
    )
  const onRenameView = (id: string, name: string) =>
    updateView.mutate({ viewId: id, input: { name } })
  const onDeleteView = (id: string) => {
    deleteView.mutate(id)
    if (activeViewId === id) {
      const rest = views.filter((v) => v.id !== id)
      setActiveViewId(rest[0]?.id ?? null)
    }
  }

  // no row at all (not: none that the filter keeps): the ways to the first one, instead of "No rows"
  const empty = !readOnly && data.rows.length === 0 && (
    <EmptyDatabase
      onCreateRow={onCreateRow}
      creating={edit.creating}
      onOpenFields={schemaLocked ? undefined : () => setFieldsOpen(true)}
      onImport={
        schemaLocked
          ? undefined
          : (file) => {
              setImportFile(file)
              setImportOpen(true)
            }
      }
    />
  )

  return (
    <CollectionRefsContext.Provider value={refs}>
    <CollectionReadOnlyContext.Provider value={readOnly}>
    <CollectionSetupLockedContext.Provider value={schemaLocked}>
    <VotingContext.Provider value={voting}>
    <div
      ref={boxRef}
      className="mt-1 sm:mt-3"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        const f = e.dataTransfer.files?.[0]
        if (!f || !/\.(csv|tsv|xlsx)$/i.test(f.name)) return
        e.preventDefault()
        e.stopPropagation()
        if (schemaLocked) return
        setImportFile(f)
        setImportOpen(true)
      }}
    >
      {/* One line, a phone included: there the views are one switcher and the tools are icons (panel.tsx, collection.css) */}
      <div className="nd-db-bar" data-print-hide>
        <ViewTabs
          views={views}
          activeViewId={view?.id ?? ''}
          onSelect={setActiveViewId}
          onCreate={onCreateView}
          onRename={onRenameView}
          onDelete={onDeleteView}
          creating={createView.isPending}
        />
        {view && (
          <div className="flex shrink-0 items-center gap-0.5 @2xl:gap-1">
            {/* Read-only: filters/sorts/fields are saved on the server (writes the lock denies).
                Guests edit cells and rows only, never properties or views (docs/adr/2146-*). */}
            {!schemaLocked && (
              <>
                <ViewSettings
                  view={view}
                  fields={fields}
                  members={memberNames}
                  onUpdateConfig={onUpdateConfig}
                />
                {view.type !== 'flow' && (
                  <PropertiesMenu
                    view={view}
                    fields={fields}
                    onUpdateConfig={onUpdateConfig}
                    onManage={() => setFieldsOpen(true)}
                  />
                )}
              </>
            )}
            {!readOnly && (
              <NewRowButton
                templates={templates}
                busy={edit.creating}
                onCreate={(id, o) => requestCreate(id, undefined, o?.open)}
                onNewTemplate={guest ? undefined : onNewTemplate}
                onManage={guest ? undefined : () => setManageOpen(true)}
              />
            )}
            {!guest && <CollectionMenu
              onRowTemplates={() => setManageOpen(true)}
              onAutomations={() => setAutomationsOpen(true)}
              onConnect={schemaLocked || formsOff ? undefined : () => setConnectOpen(true)}
              onHistory={() => setHistoryOpen(true)}
              onAgentBrief={taskBoard && !readOnly ? () => void copyBrief({ wsId, pageId, board: taskBoard, fields, goal: '' }).then((ok) => !ok && toast({ message: t('agentBrief.copyFailed') })) : undefined}
              onImport={
                schemaLocked
                  ? undefined
                  : () => {
                      setImportFile(null)
                      setImportOpen(true)
                    }
              }
              onExportCsv={onExportCsv}
              onExportXlsx={onExportXlsx}
              onCopyTsv={() => void onCopyTsv()}
              onSheetSync={sheetsSync && !schemaLocked ? () => setSyncOpen(true) : undefined}
              subItems={!!parentField}
              onToggleSubItems={schemaLocked ? undefined : onToggleSubItems}
            />}
          </div>
        )}
      </div>

      {/* a board of the template (it has a place for decisions) on which nothing has been split into tasks yet */}
      {taskBoard?.decision && !schemaLocked && !data.rows.some((r) => parentOf(r.props, taskBoard.parent)) && <AgentBrief wsId={wsId} pageId={pageId} board={taskBoard} fields={fields} />}

      {/* who voted and what is left to me: nothing in it for a guest, who sees the counts in the cells */}
      {view?.type !== 'form' && !guest && (
        <VoteSummary
          fields={fields}
          rows={data.rows}
          members={members.data}
          onChange={
            schemaLocked
              ? undefined
              : (field, votes) =>
                  updateFields.mutate({ fields: fields.map((f) => (f.id === field.id ? { ...f, votes } : f)), baseFields: fields }, { onError: (e) => toast({ message: (e as Error).message }) })
          }
        />
      )}

      {view?.type === 'form' ? (
        <FormView
          view={view}
          fields={fields}
          members={members.data}
          wsId={wsId}
          pageId={pageId}
          onUpdateConfig={onUpdateConfig}
        />
      ) : view?.type === 'chart' ? (
        <ChartView view={view} wsId={wsId} collectionId={pageId} onUpdateConfig={onUpdateConfig} />
      ) : empty && (view?.type === 'list' || view?.type === 'gallery') ? (
        empty
      ) : view?.type === 'list' ? (
        <ListView
          view={view}
          fields={fields}
          rows={data.rows}
          members={memberNames}
          wsId={wsId}
          onCreateRow={onCreateRow}
          creatingRow={edit.creating}
          collectionId={pageId}
        />
      ) : view?.type === 'gallery' ? (
        <GalleryView
          view={view}
          fields={fields}
          rows={data.rows}
          members={memberNames}
          wsId={wsId}
          pageId={pageId}
          onCreateRow={onCreateRow}
          creatingRow={edit.creating}
        />
      ) : view?.type === 'timeline' ? (
        <TimelineView
          view={view}
          fields={fields}
          rows={data.rows}
          wsId={wsId}
          onCommitProps={edit.onCommitProps}
          onUpdateConfig={onUpdateConfig}
        />
      ) : view?.type === 'board' ? (
        <BoardView
          view={view}
          fields={fields}
          rows={data.rows}
          members={memberNames}
          wsId={wsId}
          onCommitProps={edit.onCommitProps}
          onUpdateConfig={onUpdateConfig}
          onCreateRowInColumn={onCreateRowInColumn}
          onReorderRow={guest ? undefined : onReorderRow}
        />
      ) : view?.type === 'flow' ? (
        <FlowView
          view={view}
          fields={fields}
          rows={data.rows}
          members={memberNames}
          wsId={wsId}
          collectionId={pageId}
          onCommitProps={edit.onCommitProps}
          onAddFields={schemaLocked ? undefined : (next) => updateFields.mutate({ fields: next, baseFields: fields }, { onError: (e) => toast({ message: (e as Error).message }) })}
          adding={updateFields.isPending}
        />
      ) : view?.type === 'calendar' ? (
        <CalendarView
          view={view}
          fields={fields}
          rows={data.rows}
          members={memberNames}
          wsId={wsId}
          onCommitProps={edit.onCommitProps}
          onUpdateConfig={onUpdateConfig}
          onCreateRowOnDate={onCreateRowOnDate}
        />
      ) : view ? (
        <TableView
          view={view}
          fields={fields}
          rows={data.rows}
          handlers={{
            wsId,
            members: memberNames,
            onCommitProps: edit.onCommitProps,
            onCommitMany: edit.onCommitMany,
            onAddOption: edit.onAddOption,
            onUpdateTitle: edit.onUpdateTitle,
            onDeleteRow: edit.onDeleteRow,
            onPasteGrid: schemaLocked ? undefined : edit.onPasteGrid,
            refs,
          }}
          onUpdateConfig={onUpdateConfig}
          onOpenFields={() => setFieldsOpen(true)}
          onCreateRow={onCreateRow}
          creatingRow={edit.creating}
          collectionId={pageId}
          onCreateSubItem={parentField && !readOnly ? onCreateSubItem : undefined}
          createdRow={edit.createdRow}
          onCreatedRowShown={edit.onCreatedRowShown}
          empty={empty}
        />
      ) : null}

      <FieldsModal
        open={fieldsOpen}
        onClose={() => {
          saveProperties.reset()
          setFieldsOpen(false)
        }}
        fields={fields}
        votedIn={fields.filter((f) => f.type === 'votes' && tallyVotes(data.rows, f).total > 0).map((f) => f.id)}
        saving={saveProperties.isPending}
        wsId={wsId}
        pageId={pageId}
        error={saveProperties.error}
        onSave={(next, base) =>
          saveProperties.mutate({ fields: next, baseFields: base }, {
            onSuccess: () => {
              setFieldsOpen(false)
              // two-way relations add a property to the target collection too
              qc.invalidateQueries({ queryKey: ['collection'] })
              qc.invalidateQueries({ queryKey: ['collectionDef'] })
            },
          })
        }
      />

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        wsId={wsId}
        page={pageMeta}
        fields={fields}
        initialFile={importFile}
        intoThis={data.rows.length === 0}
      />
      {sheetsSync && (
        <SheetSyncModal open={syncOpen} onClose={() => setSyncOpen(false)} pageId={pageId} />
      )}
      <RowTemplatesModal
        open={manageOpen}
        onClose={() => setManageOpen(false)}
        templates={templates}
        readOnly={schemaLocked}
        onEdit={(id) => {
          setManageOpen(false)
          setEditingTemplate(id)
        }}
        onNew={() => {
          setManageOpen(false)
          onNewTemplate()
        }}
        onSetDefault={(id, isDefault) => updateTemplate.mutate({ id, input: { isDefault } })}
        onDelete={(id) => deleteTemplate.mutate(id)}
      />
      <AutomationsModal
        open={automationsOpen}
        onClose={() => setAutomationsOpen(false)}
        wsId={wsId}
        collectionId={pageId}
        fields={fields}
        members={members.data}
      />
      <ConnectModal open={connectOpen} onClose={() => setConnectOpen(false)} wsId={wsId} page={pageMeta} pageId={pageId} fields={fields} views={views} />
      <RowHistoryModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        pageId={pageId}
        collectionId={pageId}
        fields={fields}
        members={members.data}
        readOnly={schemaLocked}
      />
      <RowInputsModal
        template={askInputs?.template ?? null}
        busy={edit.creating}
        onCancel={() => setAskInputs(null)}
        onCreate={(inputs) => askInputs && runCreate(askInputs.template, askInputs.props, askInputs.open, inputs)}
      />
      {editingTemplate && me.data && (
        <RowTemplateEditor
          templateId={editingTemplate}
          collectionId={pageId}
          collectionTitle={pageMeta?.title ?? ''}
          wsId={wsId}
          fields={fields}
          members={members.data}
          me={me.data}
          readOnly={readOnly}
          onClose={() => setEditingTemplate(null)}
        />
      )}
    </div>
    </VotingContext.Provider>
    </CollectionSetupLockedContext.Provider>
    </CollectionReadOnlyContext.Provider>
    </CollectionRefsContext.Provider>
  )
}
