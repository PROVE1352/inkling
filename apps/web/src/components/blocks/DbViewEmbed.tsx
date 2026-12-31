// Inline database view (docs/adr/2120-*): a page embed whose page is a collection shows one of the
// collection's views inside the document, like Notion's linked database view.
//
// Stored: the page embed's `pageId` (the collection) and `viewId` ('' = the first view). Never rows:
// each reader's rows come from GET /pages/:id/collection as for the database page itself (the same
// React Query key, so edits there and the 15 s poll refresh the block too).
//
// Tables, boards and lists are edited here by whoever may edit the database (docs/adr/2830-*): cells and new
// rows, written by collection/useRowEditing.tsx. The view's own settings stay with the database page, and the
// other view types show their rows. Keys and the clipboard: lib/databaseKeys.ts.
import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useNavigate } from 'react-router'
import type { BlockNoteEditor } from '@blocknote/core'
import type { SlashItem } from '../../lib/slashLayout'
import { subItemsField, type CollectionViewDTO, type PageMetaDTO } from '@inkling/shared'
import { useCollection, useMembers, usePages, type CollectionBundle } from '../../api'
import { membersWithPeople } from '../../lib/collection'
import { withFormulas } from '../../lib/formulas'
import { bindDatabaseUndo, workedIn } from '../../lib/databasePlace'
import { isUndoKey } from '../../lib/pdfFile'
import { closeRowPeek, openRowPeek } from '../../lib/rowPeek'
import { targetKind } from '../../lib/shortcuts/keys'
import { useCanEditPage } from '../../lib/useCanEditPage'
import { useIsGuest } from '../../lib/useGuest'
import { useIsPhone } from '../../lib/useMediaQuery'
import { useVoting } from '../../lib/votesApi'
import { insertFromSlash, type SlashEditor } from '../../lib/slashInsert'
import { t, useT } from '../../i18n'
import { DatabaseIcon, ExternalLinkIcon, LockIcon, PlusIcon } from '../Icons'
import { Spinner } from '../Spinner'
import { BoardView } from '../collection/BoardView'
import { FlowView } from '../collection/lazyFlow'
import { CalendarView } from '../collection/CalendarView'
import { ChartView } from '../collection/ChartView'
import { GalleryView } from '../collection/GalleryView'
import { ListView } from '../collection/ListView'
import { TableView } from '../collection/TableView'
import { TimelineView } from '../collection/TimelineView'
import { CollectionEmbedContext, InRowPeekContext, LiveDatabasesContext, type CollectionEmbed } from '../collection/embedContext'
import { CollectionReadOnlyContext, CollectionSetupLockedContext } from '../collection/readOnlyContext'
import { CollectionRefsContext } from '../collection/refsContext'
import { useRowEditing } from '../collection/useRowEditing'
import { VotingContext, type Voting } from '../collection/votingContext'

type AnyEditor = BlockNoteEditor<any, any, any>

const noop = () => {}

/** "Not available": the same words for a private, trashed or unknown database (no existence oracle). */
export function DbViewUnavailable() {
  const tr = useT()
  return (
    <div contentEditable={false} className="flex items-start gap-2 px-3 py-2 text-xs text-sub" data-dbview-unavailable>
      <LockIcon size={13} className="mt-0.5 shrink-0" />
      <div>
        <div className="font-medium text-ink">{tr('dbView.unavailable')}</div>
        <div>{tr('dbView.unavailableHint')}</div>
      </div>
    </div>
  )
}

/** Views whose cells or rows are edited in the block; the others show their rows (docs/adr/2830-*). */
const EDITED_VIEWS = new Set(['table', 'form', 'board', 'list', 'flow'])

function ViewBody({ wsId, collection: raw, collectionId, view, readOnly, voting, embed, onLeave, newRowRef }: {
  wsId: string
  collection: CollectionBundle
  collectionId: string
  view: CollectionViewDTO
  readOnly: boolean
  /** voting is not editing: the block may stand where people are asked to choose */
  voting: Voting
  /** null where databases are not live (a row template's body, pen mode): rows open their page */
  embed: CollectionEmbed | null
  onLeave: () => void
  /** what "New row" beside the title does; null while there is nothing to add to */
  newRowRef: RefObject<(() => void) | null>
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const members = useMembers(wsId)
  const guest = useIsGuest(wsId)
  const fields = raw.collection.fields
  const rows = useMemo(() => withFormulas(raw.rows, fields), [raw.rows, fields])
  // a page guest gets no member list; its response names the people in its rows (docs/adr/2146-*)
  const people = raw.people
  const memberNames = useMemo(() => membersWithPeople(members.data, people), [members.data, people])
  const edit = useRowEditing({ wsId, collectionId, view, fields, rows, members: members.data, guest, openRow: embed?.openRow ?? noop, onWrite: () => workedIn(boxRef.current) })
  const stepUndo = readOnly ? noop : edit.stepUndo
  useEffect(() => bindDatabaseUndo(boxRef.current, stepUndo))
  const inTable = view.type === 'table' || view.type === 'form'
  // a new row of a table is named in place; a card or a line opens, there is nowhere to type
  const newRow = () => void edit.create({}, !inTable)
  useEffect(() => {
    newRowRef.current = readOnly ? null : newRow
  })

  // The table's own keys (docs/adr/2831-*): undo is for the cells edited here, never for the page around them.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (targetKind(target) === 'field' || e.nativeEvent.isComposing) return
    if (isUndoKey(e)) {
      e.preventDefault()
      stepUndo(e.shiftKey || e.key.toLowerCase() === 'y' ? 'redo' : 'undo')
      return
    }
    if (!e.currentTarget.contains(target)) return // a cell's list is a portal
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') e.preventDefault() // would select the whole page
    // Esc on a cell (not in its editor, which it only closes) goes back to the page
    if (e.key === 'Escape' && !e.defaultPrevented && (target.matches('[data-cell]') || !target.closest('[data-cell]'))) {
      e.preventDefault()
      onLeave()
    }
  }

  const common = { view, fields, rows, wsId }
  const body = () => {
    switch (view.type) {
      case 'chart':
        return <ChartView view={view} wsId={wsId} collectionId={collectionId} onUpdateConfig={noop} />
      case 'board':
        return (
          <BoardView
            {...common}
            members={memberNames}
            // a card moved to another column changes its cell; the order of cards stays the database's
            onCommitProps={edit.onCommitProps}
            onUpdateConfig={noop}
            onCreateRowInColumn={(option) => void edit.create(option && view.config.groupByFieldId ? { [view.config.groupByFieldId]: option } : {}, true)}
          />
        )
      case 'gallery':
        return <GalleryView {...common} members={memberNames} pageId={collectionId} onCreateRow={noop} />
      case 'calendar':
        return <CalendarView {...common} members={memberNames} onCommitProps={noop} onUpdateConfig={noop} onCreateRowOnDate={noop} />
      case 'flow':
        return <FlowView {...common} members={memberNames} collectionId={collectionId} onCommitProps={edit.onCommitProps} />
      case 'timeline':
        return <TimelineView {...common} onCommitProps={noop} onUpdateConfig={noop} />
      case 'list':
        return <ListView {...common} members={memberNames} collectionId={collectionId} onCreateRow={newRow} creatingRow={edit.creating} />
      default: {
        // table, and a form view (its rows; the form builder belongs to the database page)
        const parent = subItemsField(fields, collectionId)
        return (
          <TableView
            {...common}
            view={view.type === 'table' ? view : { ...view, type: 'table' }}
            handlers={{
              wsId,
              members: memberNames,
              onCommitProps: edit.onCommitProps,
              onCommitMany: edit.onCommitMany,
              onAddOption: edit.onAddOption,
              onUpdateTitle: edit.onUpdateTitle,
              onDeleteRow: edit.onDeleteRow,
              onPasteGrid: readOnly ? undefined : edit.onPasteGrid,
              refs: raw.refs ?? null,
            }}
            onUpdateConfig={noop}
            onOpenFields={noop}
            onCreateRow={newRow}
            creatingRow={edit.creating}
            collectionId={collectionId}
            onCreateSubItem={parent && !readOnly ? (rowId) => void edit.create({ [parent.id]: [rowId] }) : undefined}
            createdRow={edit.createdRow}
            onCreatedRowShown={edit.onCreatedRowShown}
          />
        )
      }
    }
  }

  return (
    <CollectionRefsContext.Provider value={raw.refs ?? null}>
      <CollectionReadOnlyContext.Provider value={readOnly}>
        <CollectionSetupLockedContext.Provider value>
          <VotingContext.Provider value={voting}>
            <CollectionEmbedContext.Provider value={embed}>
              <div ref={boxRef} data-own-keys onKeyDown={onKeyDown}>
                {body()}
              </div>
              {edit.dialogs}
            </CollectionEmbedContext.Provider>
          </VotingContext.Provider>
        </CollectionSetupLockedContext.Provider>
      </CollectionReadOnlyContext.Provider>
    </CollectionRefsContext.Provider>
  )
}

const TOOL = 'nd-tap flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-sub hover:bg-hover hover:text-ink'

/** The block's render for a collection target (PageEmbed.tsx decides). */
export function DbViewEmbed({
  wsId,
  target,
  viewId,
  editable,
  onSetView,
  onLeave = noop,
}: {
  wsId: string
  target: PageMetaDTO
  viewId: string
  /** the page around the block may be edited: another view may be chosen (the rows have their own rights) */
  editable: boolean
  onSetView: (viewId: string) => void
  onLeave?: () => void
}) {
  const tr = useT()
  const navigate = useNavigate()
  const collection = useCollection(target.id)
  const raw = collection.data
  const views = raw?.collection.views ?? []
  const view = views.find((v) => v.id === viewId) ?? views[0]
  const missing = !!raw && !!viewId && !views.some((v) => v.id === viewId)
  // a database outside a guest's share (404, docs/adr/2146-*) or another 403/404: the same "not available" as an unknown id
  const blocked = collection.isError || (!raw && collection.fetchStatus === 'idle' && !collection.isLoading)

  // Who may edit is the database's own question, not the page's. It is asked when someone comes near, so
  // a page full of databases opens with the requests it had.
  const live = useContext(LiveDatabasesContext)
  const [near, setNear] = useState(false)
  const may = useCanEditPage(wsId, target.id, live && near)
  const guest = useIsGuest(wsId)
  const voting = useVoting(target.id, may.comment && !guest)
  const readOnly = !live || !may.edit || !view || !EDITED_VIEWS.has(view.type)

  const phone = useIsPhone()
  const inPeek = useContext(InRowPeekContext)
  const embed = useMemo<CollectionEmbed | null>(
    () =>
      live
        ? {
            openRow: (rowId) => {
              if (!phone && !inPeek) return openRowPeek({ wsId, rowId })
              closeRowPeek()
              navigate(`/w/${wsId}/p/${rowId}`)
            },
          }
        : null,
    [live, phone, inPeek, wsId, navigate],
  )
  const newRowRef = useRef<(() => void) | null>(null)

  return (
    <div
      contentEditable={false}
      className="nd-dbview my-1.5 w-full min-w-0"
      data-dbview-block
      onPointerEnter={() => setNear(true)}
      onFocus={() => setNear(true)}
    >
      {blocked ? (
        <div className="rounded-lg border border-line">
          <DbViewUnavailable />
        </div>
      ) : (
        <>
          <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 py-1">
            <DatabaseIcon size={15} className="shrink-0 text-sub" />
            <span className="min-w-0 truncate text-sm font-medium text-ink">{target.title || tr('common.untitled')}</span>
            {view &&
              (editable && views.length > 1 ? (
                <select
                  aria-label={tr('dbView.changeView')}
                  value={view.id}
                  onChange={(e) => onSetView(e.target.value)}
                  className="nd-dbview-pick rounded border bg-app px-1.5 py-0.5 text-xs text-sub"
                  data-print-hide
                >
                  {views.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="truncate text-xs text-sub">{view.name}</span>
              ))}
            <div className="nd-dbview-tools ml-auto flex items-center gap-1" data-print-hide>
              {!readOnly && (
                <button type="button" onClick={() => newRowRef.current?.()} className={TOOL}>
                  <PlusIcon size={13} /> {tr('table.newRow')}
                </button>
              )}
              <button type="button" onClick={() => navigate(`/w/${wsId}/p/${target.id}`)} className={TOOL}>
                {tr('dbView.openFull')} <ExternalLinkIcon size={12} />
              </button>
            </div>
          </div>
          {missing && view && <p className="pb-1 text-xs text-sub">{tr('dbView.viewDeleted', { name: view.name })}</p>}
          <div className="nd-dbview-body max-h-[480px] overflow-auto">
            {!raw ? (
              <div className="flex justify-center py-6">
                <Spinner size={18} />
              </div>
            ) : !view ? (
              <p className="px-1 py-4 text-sm text-sub">{tr('dbView.noViews')}</p>
            ) : (
              <ViewBody
                // another view starts over: its own selection, its own undo
                key={view.id}
                wsId={wsId}
                collection={raw}
                collectionId={target.id}
                view={view}
                readOnly={readOnly}
                voting={voting}
                embed={embed}
                onLeave={onLeave}
                newRowRef={newRowRef}
              />
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** An empty database-view block (from the slash menu): pick a database of this workspace and a view. */
export function DbViewSetup({ wsId, onPick }: { wsId: string; onPick: (collectionId: string, viewId: string) => void }) {
  const tr = useT()
  const pages = usePages(wsId)
  const databases = useMemo(
    () => (pages.data ?? []).filter((p) => p.kind === 'collection').sort((a, b) => (a.title || '').localeCompare(b.title || '')),
    [pages.data],
  )
  const [collectionId, setCollectionId] = useState('')
  const collection = useCollection(collectionId || undefined)
  const views = collection.data?.collection.views ?? []
  const [viewId, setViewId] = useState('')
  const chosenView = views.some((v) => v.id === viewId) ? viewId : ''

  return (
    <div contentEditable={false} className="my-1.5 w-full rounded-lg border border-dashed border-line px-3 py-3" data-dbview-setup>
      <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-ink">
        <DatabaseIcon size={15} /> {tr('dbView.setupTitle')} <span className="font-normal text-sub">— {tr('dbView.setupHint')}</span>
      </p>
      {pages.data && databases.length === 0 ? (
        <p className="text-xs text-sub">{tr('dbView.noDatabases')}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-sub">
            {tr('dbView.database')}
            <select
              value={collectionId}
              onChange={(e) => {
                setCollectionId(e.target.value)
                setViewId('')
              }}
              className="rounded border border-line bg-app px-1.5 py-1 text-sm text-ink"
            >
              <option value="">{tr('dbView.choose')}</option>
              {databases.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title || tr('common.untitled')}
                </option>
              ))}
            </select>
          </label>
          {collectionId && (
            <label className="flex items-center gap-1 text-xs text-sub">
              {tr('dbView.view')}
              <select value={chosenView} onChange={(e) => setViewId(e.target.value)} className="rounded border border-line bg-app px-1.5 py-1 text-sm text-ink">
                <option value="">{views[0] ? `${views[0].name} (${tr('dbView.firstView')})` : tr('dbView.firstView')}</option>
                {views.slice(1).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            disabled={!collectionId}
            onClick={() => onPick(collectionId, chosenView)}
            className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
          >
            {tr('dbView.insert')}
          </button>
        </div>
      )}
    </div>
  )
}

/** Slash-menu entry: an empty page embed that asks for a database and a view. */
export function dbViewSlashItems(editor: AnyEditor): SlashItem[] {
  if (!('pageEmbed' in editor.schema.blockSchema)) return []
  return [
    {
      key: 'db_view',
      title: t('dbView.slashTitle'),
      // search data, not display text: English and Korean in every locale
      aliases: ['database', 'db', 'linked database', 'view', 'table view', 'board view', '데이터베이스', '디비', '보기', '표 보기', '보드', '링크된 데이터베이스'],
      onItemClick: () => {
        insertFromSlash(editor as unknown as SlashEditor, { type: 'pageEmbed', props: { pageId: '', viewId: '' } } as never, 'own')
      },
    },
  ]
}
