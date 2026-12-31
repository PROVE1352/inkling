import { useEffect, useMemo, useRef, useState } from 'react'
import type { CollectionField, CollectionViewDTO, MemberDTO, RowDTO } from '@inkling/shared'
import { fileItems, isPictureItem } from '@inkling/shared'
import { applyView } from '../../lib/collection'
import { useCovers } from '../../lib/collectionApi'
import { galleryCardFields } from '../../lib/galleryFields'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { useWindowedRows } from '../../lib/useWindowedRows'
import { FileTextIcon, PlusIcon } from '../Icons'
import { CardProps, cardGroups } from './CardProps'
import { VoteCell } from './cells/VoteCell'
import { useOpenRow } from './embedContext'
import { useCollectionReadOnly } from './readOnlyContext'
import { S } from './strings'
import { RowMarks } from './RowMarks'

const MIN_WIDTH = { sm: 180, md: 240, lg: 320 } as const
const COVER_H = { sm: 96, md: 136, lg: 184 } as const
const GAP = 10
const TITLE_H = 38
const PROP_H = 24
const VOTE_H = 34
const VOTE_H_TOUCH = 48
const MAX_PROPS = 6

/**
 * Gallery (card grid). Cards have a fixed height so rows of cards can be windowed with the
 * same hook as the table — 10k rows render only the visible card rows.
 */
export function GalleryView({
  view,
  fields,
  rows,
  members,
  wsId,
  pageId,
  onCreateRow,
  creatingRow,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  rows: RowDTO[]
  members?: MemberDTO[]
  wsId: string
  pageId: string
  onCreateRow: () => void
  creatingRow?: boolean
}) {
  const openRow = useOpenRow(wsId)
  const readOnly = useCollectionReadOnly()
  const config = view.config
  const size = config.cardSize ?? 'md'
  const coverMode = config.cardCover ?? 'cover'
  const covers = useCovers(pageId, coverMode === 'firstImage')
  const display = useMemo(() => applyView(rows, fields, config), [rows, fields, config])
  const cardAll = useMemo(() => galleryCardFields(fields, config).slice(0, MAX_PROPS), [fields, config])
  // the labels share one line, every other property has its own (CardProps)
  const propLines = useMemo(() => {
    const { labels, others } = cardGroups(cardAll)
    return (labels.length ? 1 : 0) + others.length
  }, [cardAll])
  // votes have their own buttons, under the one that opens the row
  const votes = useMemo(() => cardAll.filter((f) => f.type === 'votes'), [cardAll])
  const voteH = useMediaQuery('(pointer: coarse)') ? VOTE_H_TOUCH : VOTE_H
  const coverOf = (row: RowDTO): string | null => {
    if (coverMode === 'cover') return row.coverUrl
    if (coverMode === 'firstImage') return covers.data?.[row.id] ?? row.coverUrl
    if (coverMode === 'field') return fileItems(row.props[config.coverFieldId ?? '']).find(isPictureItem)?.url ?? row.coverUrl
    return null
  }
  // no card has a picture: no picture area either (looks at every row, not only the filtered ones, so
  // the cards keep their height while someone filters)
  const anyCover = rows.some((r) => coverOf(r))

  const listRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const cols = Math.max(1, Math.floor((width + GAP) / (MIN_WIDTH[size] + GAP)))
  const coverH = anyCover ? COVER_H[size] : 0
  const cardH = coverH + TITLE_H + propLines * PROP_H + (propLines ? 8 : 0) + (votes.length ? votes.length * voteH + 6 : 0)
  const rowH = cardH + GAP
  const lineCount = Math.ceil(display.length / cols)
  const win = useWindowedRows({ count: lineCount, rowHeight: rowH, listRef, threshold: 30 })

  const lines: RowDTO[][] = []
  for (let i = win.start; i < win.end; i++) lines.push(display.slice(i * cols, i * cols + cols))

  return (
    <div className="pt-1.5">
      <div ref={listRef} style={{ paddingTop: win.padTop, paddingBottom: win.padBottom }}>
        {lines.map((line, li) => (
          <div
            key={win.start + li}
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap: GAP,
              height: cardH,
              marginBottom: GAP,
            }}
          >
            {line.map((row) => {
              const cover = coverOf(row)
              return (
                <div
                  key={row.id}
                  className="nd-print-avoid nd-card flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-lg)]!"
                  style={{ height: cardH }}
                >
                <button
                  type="button"
                  onClick={() => openRow(row.id)}
                  className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-lg)] text-left -outline-offset-2"
                >
                  {coverH > 0 && (
                    <div className="w-full shrink-0 overflow-hidden bg-hover" style={{ height: coverH }}>
                      {cover ? (
                        <img src={cover} alt="" loading="lazy" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full items-center justify-center text-3xl text-sub">
                          {row.icon ?? <FileTextIcon size={28} />}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="flex min-w-0 items-center gap-1.5 px-3" style={{ height: TITLE_H }}>
                    {row.icon && <span className="shrink-0">{row.icon}</span>}
                    <span className="truncate text-[length:var(--nd-row-text)] font-medium text-ink" title={row.title}>
                      {row.title || <span className="text-sub">{S.untitled}</span>}
                    </span>
                    <RowMarks row={row} />
                  </div>
                  {propLines > 0 && (
                    <span className="flex min-w-0 flex-col px-3 pb-2">
                      <CardProps fields={cardAll} row={row} members={members} lines />
                    </span>
                  )}
                </button>
                {votes.length > 0 && (
                  <div className="shrink-0 px-2 pb-1.5">
                    {votes.map((f) => (
                      <div key={f.id} className="flex items-center" style={{ height: voteH }}>
                        <VoteCell field={f} rowId={row.id} rowTitle={row.title} props={row.props} members={members} place="card" />
                      </div>
                    ))}
                  </div>
                )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
      {!readOnly && (
        <button
          type="button"
          onClick={onCreateRow}
          disabled={creatingRow}
          data-print-hide
          data-new-row
          className="nd-grid-new"
        >
          <PlusIcon size={15} /> {S.newCard}
        </button>
      )}
    </div>
  )
}
