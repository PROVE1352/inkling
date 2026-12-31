import { useMemo, useState } from 'react'
import type { CollectionField, PageMetaDTO } from '@inkling/shared'
import { isPersonLikeType } from '@inkling/shared'
import { useMembers, usePages, useRowDetail, useUpdateFields, useUpdateProps } from '../../api'
import { useT } from '../../i18n'
import { membersWithPeople } from '../../lib/collection'
import { OPTION_COLORS } from '../../lib/optionColors'
import { rowPropertyFields, splitRowProperties } from '../../lib/rowProperties'
import { toast } from '../../lib/toast'
import { useIsGuest } from '../../lib/useGuest'
import { useVoting } from '../../lib/votesApi'
import { EmptyLabelContext } from './cells/EmptyMark'
import { FieldCell } from './cells/FieldCell'
import { CollectionRefsContext } from './refsContext'
import { VotingContext } from './votingContext'

const EXPANDED_KEY = 'inkling:rowProps:expanded'

function loadExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === '1'
  } catch {
    return false
  }
}

/** A database row's properties under its page title; nothing on any other page. */
export function RowProperties({
  wsId,
  page,
  readOnly = false,
  mayVote = true,
}: {
  wsId: string
  page: PageMetaDTO
  /** the page's edit lock (docs/adr/0970-*): values only */
  readOnly?: boolean
  /** may comment here, and so vote (docs/adr/2901-*) */
  mayVote?: boolean
}) {
  const pages = usePages(wsId)
  const parent = page.parentId ? pages.data?.find((p) => p.id === page.parentId) : undefined
  if (parent?.kind !== 'collection') return null
  return <RowPropertyList wsId={wsId} rowId={page.id} title={page.title} collectionId={parent.id} readOnly={readOnly} mayVote={mayVote} />
}

/**
 * The properties of one database row, edited with the table's own cell editors. It reads and writes
 * the same cached row as the side panel's "Properties", so the two always agree.
 */
function RowPropertyList({
  wsId,
  rowId,
  title,
  collectionId,
  readOnly,
  mayVote,
}: {
  wsId: string
  rowId: string
  title: string
  collectionId: string
  readOnly: boolean
  mayVote: boolean
}) {
  const t = useT()
  const detail = useRowDetail(rowId, collectionId)
  const members = useMembers(wsId)
  const updateProps = useUpdateProps(collectionId)
  const updateFields = useUpdateFields(collectionId)
  // a page guest edits cells, never the property list, and does not vote (docs/adr/2146-*, 2901-*)
  const guest = useIsGuest(wsId)
  const voting = useVoting(collectionId, mayVote && !guest)
  const [expanded, setExpanded] = useState(loadExpanded)

  const data = detail.data
  const people = data?.people
  const memberNames = useMemo(() => membersWithPeople(members.data, people), [members.data, people])
  // no empty editors while the row is not here: a value typed there could overwrite a real one
  if (!data) return null

  const { row, fields: allFields } = data
  const fields = rowPropertyFields(allFields, data.view)
  if (fields.length === 0) return null
  const { shown, more } = splitRowProperties(fields, expanded)

  const commit = (props: Record<string, unknown>) =>
    // a refused edit is reverted by the mutation; say why
    updateProps.mutate({ id: rowId, props }, { onError: (e) => toast({ message: (e as Error).message }) })

  const addOption = (fieldId: string, name: string): string => {
    const id = crypto.randomUUID().slice(0, 8)
    const next: CollectionField[] = allFields.map((f) =>
      f.id === fieldId
        ? {
            ...f,
            options: [...(f.options ?? []), { id, name, color: OPTION_COLORS[(f.options?.length ?? 0) % OPTION_COLORS.length] }],
          }
        : f,
    )
    updateFields.mutate({ fields: next, baseFields: allFields }, { onError: (e) => toast({ message: (e as Error).message }) })
    return id
  }

  const toggle = () => {
    const next = !expanded
    setExpanded(next)
    try {
      localStorage.setItem(EXPANDED_KEY, next ? '1' : '0')
    } catch {
      // ignore
    }
  }

  return (
    <VotingContext.Provider value={voting}>
    <CollectionRefsContext.Provider value={data.refs ?? null}>
      <EmptyLabelContext.Provider value={t('rowProps.empty')}>
        <section aria-label={t('collection.properties')} className="mb-4 border-b border-line pb-3">
          <dl className="grid grid-cols-[minmax(5rem,9rem)_minmax(0,1fr)] gap-x-2 gap-y-0.5">
            {shown.map((f) => (
              <div key={f.id} className="contents">
                <dt
                  className="truncate py-1.5 text-sm leading-[18px] text-sub"
                  // only when the name is cut off: otherwise the tip repeats it on top of the next name
                  onMouseEnter={({ currentTarget: d }) => {
                    d.title = d.scrollWidth > d.clientWidth ? f.name : ''
                  }}
                >
                  {f.name}
                </dt>
                <dd className="min-w-0 overflow-hidden rounded-md">
                  <FieldCell
                    field={f}
                    value={row.props[f.id]}
                    members={memberNames}
                    readOnly={readOnly}
                    onCommit={(v) => commit({ [f.id]: v })}
                    rowId={rowId}
                    rowProps={isPersonLikeType(f.type) || f.type === 'votes' ? row.props : undefined}
                    rowTitle={title}
                    onRowPage
                    onCommitPatch={f.type === 'person' ? commit : undefined}
                    onAddOption={
                      !guest && (f.type === 'select' || f.type === 'multiSelect') ? (name) => addOption(f.id, name) : undefined
                    }
                  />
                </dd>
              </div>
            ))}
          </dl>
          {more > 0 && (
            <button
              type="button"
              onClick={toggle}
              aria-expanded={expanded}
              data-print-hide
              className="-ml-1.5 mt-1 rounded-md px-1.5 py-1 text-xs text-sub hover:bg-hover hover:text-ink"
            >
              {expanded ? t('rowProps.showLess') : t('rowProps.showMore', { count: more })}
            </button>
          )}
        </section>
      </EmptyLabelContext.Provider>
    </CollectionRefsContext.Provider>
    </VotingContext.Provider>
  )
}
