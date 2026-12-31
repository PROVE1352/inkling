import type { CollectionField, MemberDTO, RowDTO } from '@inkling/shared'
import { isPersonLikeType, isTimestampType } from '@inkling/shared'
import { FieldValue } from './cells/FieldValue'

// What a card says under its title (board, gallery), in the order the eye needs it: the labels, then who and when,
// then everything else with its name, since a bare "9900" or a tick says nothing without one.

const isLabel = (f: CollectionField) => f.type === 'select' || f.type === 'multiSelect'
const speaksForItself = (f: CollectionField) => isPersonLikeType(f.type) || f.type === 'date' || isTimestampType(f.type) || f.type === 'uniqueId' || f.type === 'url' || f.type === 'email' || f.type === 'phone' || f.type === 'files'
const rank = (f: CollectionField) => (isPersonLikeType(f.type) ? 0 : f.type === 'date' ? 1 : speaksForItself(f) ? 2 : 3)

export function hasCardValue(row: RowDTO, f: CollectionField): boolean {
  const v = row.props[f.id]
  return v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && !v.length)
}

/** labels first, then the others: people, dates, the rest */
export function cardGroups(fields: CollectionField[]): { labels: CollectionField[]; others: CollectionField[] } {
  return { labels: fields.filter(isLabel), others: fields.filter((f) => !isLabel(f) && f.type !== 'votes').sort((a, b) => rank(a) - rank(b)) }
}

function Detail({ field, row, members }: { field: CollectionField; row: RowDTO; members?: MemberDTO[] }) {
  return (
    <span className="nd-card-detail">
      {!speaksForItself(field) && <span className="shrink-0">{field.name}</span>}
      <FieldValue field={field} value={row.props[field.id]} members={members} rowProps={row.props} />
    </span>
  )
}

/**
 * `lines`: every property keeps a line of its own height, filled or not, so all cards are equally tall (gallery).
 * Otherwise what is empty takes no room, and `max` details share one line (board).
 */
export function CardProps({ fields, row, members, lines = false, max = 3 }: { fields: CollectionField[]; row: RowDTO; members?: MemberDTO[]; lines?: boolean; max?: number }) {
  const { labels, others } = cardGroups(fields)
  const shownLabels = labels.filter((f) => hasCardValue(row, f))
  const shown = others.filter((f) => hasCardValue(row, f))
  return (
    <>
      {(lines ? labels.length > 0 : shownLabels.length > 0) && (
        <span className="nd-card-labels">
          {shownLabels.map((f) => (
            <FieldValue key={f.id} field={f} value={row.props[f.id]} members={members} />
          ))}
        </span>
      )}
      {lines
        ? others.map((f) => (
            <span key={f.id} className="nd-card-details">
              {hasCardValue(row, f) && <Detail field={f} row={row} members={members} />}
            </span>
          ))
        : shown.length > 0 && (
            <span className="nd-card-details">
              {shown.slice(0, max).map((f) => (
                <Detail key={f.id} field={f} row={row} members={members} />
              ))}
            </span>
          )}
    </>
  )
}
