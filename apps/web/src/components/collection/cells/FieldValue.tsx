import type { CollectionField, MemberDTO } from '@inkling/shared'
import { formatUniqueId, phoneHref, viaPropKey } from '@inkling/shared'
import { t } from '../../../i18n'
import { formatTimestamp } from '../../../lib/collection'
import { OPTION_BADGE_CLASS } from '../../../lib/optionColors'
import { CheckIcon } from '../../Icons'
import { RelationChips, RollupValue } from './RelationCell'
import { VoteCell } from './VoteCell'
import { FilesValue } from './FilesCell'
import { formulaErrorOf, formulaText } from '../../../lib/formulas'
import type { MessageKey } from '../../../i18n/en'

/** A formula cell: its value, or a short error in place (docs/adr/1825-*). */
export function FormulaValue({ value }: { value: unknown }) {
  const err = formulaErrorOf(value)
  if (err) {
    return (
      <span className="truncate text-xs text-red-600" title={t(`formula.err.${err}` as MessageKey)}>
        #{t(`formula.err.${err}` as MessageKey)}
      </span>
    )
  }
  if (typeof value === 'boolean') {
    return value ? (
      <span className="inline-flex h-4 w-4 items-center justify-center rounded-[4px] bg-accent text-white">
        <CheckIcon size={12} />
      </span>
    ) : (
      <span className="inline-flex h-4 w-4 rounded-[4px] border border-line" />
    )
  }
  const text = formulaText(value)
  return text ? <span className="truncate text-sm text-ink">{text}</span> : null
}

export function OptionBadge({
  field,
  optionId,
}: {
  field: CollectionField
  optionId: string
}) {
  const opt = field.options?.find((o) => o.id === optionId)
  if (!opt) return null
  return (
    <span
      className={`inline-flex max-w-full items-center truncate rounded px-1.5 py-0.5 text-xs ${
        OPTION_BADGE_CLASS[opt.color]
      }`}
    >
      {opt.name}
    </span>
  )
}

function PersonChip({ id, members, via }: { id: string; members?: MemberDTO[]; via?: string }) {
  const m = members?.find((x) => x.id === id)
  const name = m?.name ?? t('cell.unknownPerson')
  const initial = name.slice(0, 1).toUpperCase()
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm text-ink">
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-medium text-accent">
        {initial}
      </span>
      <span className="truncate">{via ? t('history.byVia', { name, client: via }) : name}</span>
    </span>
  )
}

// Read-only render per field type. Reused by board cards, idle table cells and the RightPanel.
export function FieldValue({
  field,
  value,
  members,
  rowProps,
}: {
  field: CollectionField
  value: unknown
  members?: MemberDTO[]
  /** The row's props: created by / last edited by read the agent client next to them (`via:<fieldId>`). */
  rowProps?: Record<string, unknown>
}) {
  switch (field.type) {
    case 'checkbox':
      return value ? (
        <span className="inline-flex h-4 w-4 items-center justify-center rounded-[4px] bg-accent text-white">
          <CheckIcon size={12} />
        </span>
      ) : (
        <span className="inline-block h-4 w-4 rounded-[4px] border border-line" />
      )

    case 'select': {
      if (!value) return null
      return <OptionBadge field={field} optionId={String(value)} />
    }

    case 'multiSelect': {
      if (!Array.isArray(value) || value.length === 0) return null
      return (
        <span className="flex flex-wrap gap-1">
          {value.map((id) => (
            <OptionBadge key={String(id)} field={field} optionId={String(id)} />
          ))}
        </span>
      )
    }

    case 'person': {
      if (!value) return null
      return <PersonChip id={String(value)} members={members} />
    }

    case 'createdBy':
    case 'editedBy': {
      if (!value) return null
      const via = rowProps?.[viaPropKey(field.id)]
      return <PersonChip id={String(value)} members={members} via={typeof via === 'string' && via ? via : undefined} />
    }

    case 'createdTime':
    case 'editedTime': {
      const text = formatTimestamp(value)
      return text ? (
        <span className="truncate text-sm text-ink" title={typeof value === 'string' ? value : undefined}>
          {text}
        </span>
      ) : null
    }

    case 'votes':
      return <VoteCell field={field} props={rowProps ?? { [field.id]: value }} members={members} place="line" />

    case 'files':
      return <FilesValue value={value} />

    case 'uniqueId': {
      const text = formatUniqueId(field, value)
      return text ? <span className="truncate text-sm tabular-nums text-sub">{text}</span> : null
    }

    case 'email': {
      if (!value) return null
      const text = String(value)
      return (
        <a
          href={`mailto:${text.trim()}`}
          onClick={(e) => e.stopPropagation()}
          className="truncate text-sm text-accent hover:underline"
        >
          {text}
        </a>
      )
    }

    case 'phone': {
      if (!value) return null
      const text = String(value)
      return (
        <a href={phoneHref(text)} onClick={(e) => e.stopPropagation()} className="truncate text-sm text-accent hover:underline">
          {text}
        </a>
      )
    }

    case 'url': {
      if (!value) return null
      const href = String(value)
      return (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(e) => e.stopPropagation()}
          className="truncate text-sm text-accent hover:underline"
        >
          {href}
        </a>
      )
    }

    case 'number':
      return typeof value === 'number' ? (
        <span className="text-sm text-ink">{value}</span>
      ) : null

    case 'date':
      return value ? <span className="text-sm text-ink">{String(value)}</span> : null

    case 'relation':
      return <RelationChips field={field} value={value} />

    case 'rollup':
      return <RollupValue value={value} />

    case 'formula':
      return <FormulaValue value={value} />

    default:
      return value ? (
        <span className="truncate text-sm text-ink">{String(value)}</span>
      ) : null
  }
}
