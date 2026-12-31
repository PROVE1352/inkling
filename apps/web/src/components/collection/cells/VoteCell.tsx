import { useMemo } from 'react'
import type { CollectionField, MemberDTO } from '@inkling/shared'
import { useT } from '../../../i18n'
import { avatarLetter } from '../../../lib/avatarLetter'
import { votesOf } from '../../../lib/votes'
import { CheckIcon } from '../../Icons'
import { useCellTabIndex } from '../gridContext'
import { useVotingHere } from '../votingContext'

const SHOWN = 3

/** Votes on a card, a list line and a table cell have little room; a row's own page shows every name. */
type Place = 'cell' | 'card' | 'line' | 'page'

const BOX: Record<Place, string> = {
  // as tall as its row; a windowed row is one line high whatever the pointer (TableView)
  cell: 'nd-vote flex h-full min-h-[34px] w-full px-2 pointer-coarse:min-h-11',
  card: 'flex min-h-7 w-full rounded-md px-1.5 pointer-coarse:min-h-11',
  line: 'inline-flex h-7 max-w-full shrink-0 rounded-md px-1.5 pointer-coarse:h-11',
  // the first line stands beside the property's name; the box keeps its height (scripts/row-page-head)
  page: 'flex min-h-[34px] w-full flex-wrap content-start rounded-md px-2 py-1 pointer-coarse:min-h-11',
}

/**
 * A votes cell: how many, who, and whether I did. A press puts my own vote in or takes it out
 * (docs/adr/2900-*); where I may not vote, or the vote is closed, the same without a button.
 */
export function VoteCell({
  field,
  rowId,
  rowTitle,
  props,
  members,
  place = 'cell',
}: {
  field: CollectionField
  rowId?: string
  rowTitle?: string
  /** the row's props: the count, my vote and the voters are in it */
  props: Record<string, unknown> | undefined
  members?: MemberDTO[]
  place?: Place
}) {
  const t = useT()
  const tabIndex = useCellTabIndex()
  const voting = useVotingHere()
  const { count, mine, voters } = votesOf(props, field)
  const names = useMemo(() => {
    const byId = new Map((members ?? []).map((m) => [m.id, m.name]))
    return (voters ?? []).map((id) => ({ id, name: byId.get(id) ?? t('cell.unknownPerson') }))
  }, [voters, members, t])
  const shown = place === 'page' ? names : names.slice(0, SHOWN)
  const more = names.length - shown.length
  // votes of people who left, or cast while names were hidden: counted, never named
  const unnamed = voters ? Math.max(0, count - names.length) : 0
  const closed = !!field.votes?.closed
  const open = !!voting?.mayVote && !closed && !!rowId

  const who = [...names.map((n) => n.name), ...(unnamed ? [t('votes.unnamed', { count: unnamed })] : [])].join(', ')
  const said = [t('votes.count', { count }), who, mine ? t('votes.mine') : '', closed ? t('votes.closed') : ''].filter(Boolean).join(', ')

  // letters alone where the names would only be cut off
  const nameFits = place === 'page' ? '' : shown.length > 2 ? 'hidden @[290px]:inline' : 'hidden @[190px]:inline'

  const content = (
    <>
      <span
        className={`inline-flex h-6 min-w-7 shrink-0 items-center justify-center gap-0.5 rounded-full px-1.5 text-xs font-semibold tabular-nums ${
          mine ? 'bg-accent-fill text-white' : `${count ? 'bg-active text-ink' : 'bg-hover text-sub'}`
        }`}
      >
        {mine && <CheckIcon size={12} />}
        {count}
      </span>
      {shown.map((n) => (
        <span key={n.id} className="inline-flex min-w-0 items-center gap-1">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-medium text-accent">{avatarLetter(n.name)}</span>
          {place !== 'line' && <span className={`truncate text-[13px] text-ink ${nameFits}`}>{n.name}</span>}
        </span>
      ))}
      {more > 0 && <span className="shrink-0 whitespace-nowrap text-xs text-sub">{t('votes.more', { n: more })}</span>}
      {unnamed > 0 && place === 'page' && <span className="text-xs text-sub">{t('votes.unnamed', { count: unnamed })}</span>}
    </>
  )
  const cls = `${BOX[place]} items-center gap-1.5 overflow-hidden text-left`
  const cell = open ? (
    <button
      type="button"
      data-cell-edit={place === 'cell' ? '' : undefined}
      tabIndex={place === 'cell' ? tabIndex : undefined}
      aria-pressed={mine}
      aria-label={t('votes.press', { title: rowTitle || t('common.untitled'), votes: said })}
      title={who || t('votes.pressHint')}
      onClick={(e) => {
        e.stopPropagation()
        voting!.vote(rowId!, field)
      }}
      // a card is dragged and opened by the same press
      onMouseDown={place === 'cell' ? undefined : (e) => e.stopPropagation()}
      onTouchStart={place === 'cell' ? undefined : (e) => e.stopPropagation()}
      className={`${cls} hover:bg-hover`}
    >
      {content}
    </button>
  ) : (
    <span role="img" aria-label={said} title={[who, closed ? t('votes.closed') : ''].filter(Boolean).join(' · ') || undefined} className={cls}>
      {content}
    </span>
  )
  // names appear where the cell is wide enough for them
  return place === 'cell' || place === 'card' ? <div className={`@container w-full min-w-0 ${place === 'cell' ? 'h-full' : ''}`}>{cell}</div> : cell
}
