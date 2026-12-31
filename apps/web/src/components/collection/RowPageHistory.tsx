import { useMemo } from 'react'
import { useMembers, useRowDetail } from '../../api'
import { membersWithPeople } from '../../lib/collection'
import { RowHistoryModal } from './RowHistoryModal'
import { RowSources } from './RowSources'

/**
 * The change history of the open row, from the page's ⋯ menu (docs/adr/2820-*). Not from a line under its properties:
 * handwriting is stored by its distance from the top of the column, so nothing new may stand over the text.
 */
export function RowPageHistory({
  open,
  onClose,
  wsId,
  rowId,
  collectionId,
  readOnly,
}: {
  open: boolean
  onClose: () => void
  wsId: string
  rowId: string
  collectionId: string
  readOnly: boolean
}) {
  const { data } = useRowDetail(rowId, collectionId)
  const members = useMembers(wsId)
  const people = data?.people
  const names = useMemo(() => membersWithPeople(members.data, people), [members.data, people])
  return (
    <RowHistoryModal
      open={open && !!data}
      onClose={onClose}
      pageId={rowId}
      collectionId={collectionId}
      fields={data?.fields ?? []}
      members={names}
      readOnly={readOnly}
      lead={<RowSources rowId={rowId} onOpen={onClose} />}
    />
  )
}
