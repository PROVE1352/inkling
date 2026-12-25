import { useMemo, useRef, useState } from 'react'
import type { CollectionField, MemberDTO, RowDTO, VotesConfig } from '@inkling/shared'
import { votesAllowed } from '@inkling/shared'
import { useT } from '../../i18n'
import { tallyVotes } from '../../lib/votes'
import { ChevronDownIcon } from '../Icons'
import { Popover } from '../Popover'

/**
 * Above the rows, one line per votes property (docs/adr/2900-*): how many votes I have used, and on request how
 * many each member has, who has not voted, and the switch that closes the vote. All rows count, filtered or not.
 */
export function VoteSummary({
  fields,
  rows,
  members,
  onChange,
}: {
  fields: CollectionField[]
  rows: RowDTO[]
  /** the workspace's members */
  members?: MemberDTO[]
  /** undefined: the person may not change the properties */
  onChange?: (field: CollectionField, votes: VotesConfig) => void
}) {
  const list = fields.filter((f) => f.type === 'votes')
  if (!list.length) return null
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1" data-print-hide>
      {list.map((f) => (
        <OneVote key={f.id} field={f} rows={rows} members={members} onChange={onChange} />
      ))}
    </div>
  )
}

function OneVote({ field, rows, members, onChange }: { field: CollectionField; rows: RowDTO[]; members?: MemberDTO[]; onChange?: (field: CollectionField, votes: VotesConfig) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const tally = useMemo(() => tallyVotes(rows, field), [rows, field])
  const max = votesAllowed(field)
  const hidden = !!field.votes?.anonymous
  const closed = !!field.votes?.closed
  const people = useMemo(() => {
    const all = (members ?? []).map((m) => ({ id: m.id, name: m.name, n: tally.people.get(m.id) ?? 0 }))
    return all.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
  }, [members, tally])
  const voted = people.filter((p) => p.n > 0)
  const waiting = people.filter((p) => p.n === 0)
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="-ml-2 inline-flex min-h-8 min-w-0 items-center gap-2 rounded-md px-2 text-[13px] text-sub hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
      >
        <span className="truncate font-medium text-ink">{field.name}</span>
        <span className="whitespace-nowrap tabular-nums">{max === null ? t('votes.mineUsed', { n: tally.mine }) : t('votes.mineOf', { n: tally.mine, max })}</span>
        {closed && <span className="shrink-0 rounded border border-line px-1.5 py-0.5 text-xs text-ink">{t('votes.closed')}</span>}
        <ChevronDownIcon size={13} className="shrink-0" />
      </button>
      {open && (
        <Popover anchorRef={ref} onClose={() => setOpen(false)} autoFocus className="w-64" aria-label={field.name}>
          <div className="flex flex-col gap-2 p-1.5 text-[13px] text-ink">
            <p className="text-sub">{hidden ? t('votes.hiddenTotal', { count: tally.total }) : t('votes.total', { count: tally.total, people: voted.length })}</p>
            {!hidden && voted.length > 0 && (
              <ul className="nd-scroll flex max-h-56 flex-col">
                {voted.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-1">
                    <span className="truncate">{p.name}</span>
                    <span className="shrink-0 tabular-nums text-sub">{max === null ? t('votes.count', { count: p.n }) : `${p.n}/${max}`}</span>
                  </li>
                ))}
              </ul>
            )}
            {!hidden && waiting.length > 0 && (
              <p className="border-t border-line pt-2 leading-relaxed break-keep text-sub [overflow-wrap:anywhere]">
                {t('votes.waiting', { count: waiting.length, names: waiting.slice(0, 12).map((p) => p.name).join(', ') + (waiting.length > 12 ? ' …' : '') })}
              </p>
            )}
            {onChange && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onChange(field, { ...field.votes, closed: !closed })
                }}
                className="min-h-8 rounded-md border border-line px-2.5 py-1 text-[13px] text-ink hover:bg-hover pointer-coarse:min-h-11"
              >
                {closed ? t('votes.reopen') : t('votes.close')}
              </button>
            )}
          </div>
        </Popover>
      )}
    </>
  )
}
