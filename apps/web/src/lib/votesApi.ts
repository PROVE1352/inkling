// My own vote on a row (docs/adr/2900-*, 2904-*): shown at once, taken back with a message when the server refuses.
import { useCallback, useMemo } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CollectionField, VoteDTO } from '@inkling/shared'
import { api, qk, useMe, type CollectionBundle } from '../api'
import type { Voting } from '../components/collection/votingContext'
import { t } from '../i18n'
import { patchRowDetail, type RowDetail } from './rowDetail'
import { toast } from './toast'
import { outOfVotes, tallyVotes, votePatches, votesOf } from './votes'
import { patchRowProps } from './optimistic'

const voteKey = (collectionId: string) => ['vote', collectionId] as const
/** Databases somebody voted in while a vote of this person was on its way: read when that is done. */
const heard = new Set<string>()

/** Somebody voted in a database this person has open: read it again, unless their own vote is on its way (it does that). */
export function useVoteNotice() {
  const qc = useQueryClient()
  return useCallback(
    (collectionId: string) => {
      if (qc.isMutating({ mutationKey: voteKey(collectionId) })) heard.add(collectionId)
      else void qc.invalidateQueries({ queryKey: qk.collection(collectionId) })
    },
    [qc],
  )
}

/** `mayVote`: the person may comment here (docs/adr/2901-*). The server decides; this only draws the cells. */
export function useVoting(collectionId: string, mayVote: boolean): Voting {
  const qc = useQueryClient()
  const me = useMe().data?.id
  const { mutate } = useMutation({
    mutationKey: voteKey(collectionId),
    // one after the other: two quick presses arrive in the order they were made
    scope: { id: `vote:${collectionId}` },
    mutationFn: (v: { rowId: string; field: CollectionField; voted: boolean }) =>
      api<VoteDTO>(`/api/pages/${v.rowId}/votes/${encodeURIComponent(v.field.id)}`, { method: 'PUT', body: JSON.stringify({ voted: v.voted, anonymous: !!v.field.votes?.anonymous }) }),
    onMutate: async ({ rowId, field, voted }) => {
      // a refetch on its way would show the count without this vote
      await qc.cancelQueries({ queryKey: qk.collection(collectionId) })
      if (!me) return
      qc.setQueryData<CollectionBundle>(qk.collection(collectionId), (old) => {
        if (!old) return old
        let rows = old.rows
        for (const [id, props] of votePatches(rows, field, rowId, voted, me)) rows = patchRowProps(rows, id, props).rows
        return { ...old, rows }
      })
      qc.setQueryData<RowDetail>(qk.collectionRow(collectionId, rowId), (old) => {
        const props = old && votePatches([old.row], field, rowId, voted, me).get(rowId)
        return old && props ? patchRowDetail(old, props).detail : old
      })
    },
    onError: (e: Error) => toast({ message: e.message, wrap: true }),
    // Refused: what was shown was wrong, so read again. Accepted: it is right for this person, and the server's notice
    // (within a second or so, for all votes since) brings everybody else's; reading after each press as well would
    // load a long database twice.
    onSettled: (_d, e) => {
      if (e) heard.add(collectionId)
      if (qc.isMutating({ mutationKey: voteKey(collectionId) }) <= 1 && heard.delete(collectionId)) void qc.invalidateQueries({ queryKey: qk.collection(collectionId) })
    },
  })
  return useMemo<Voting>(
    () => ({
      mayVote: mayVote && !!me,
      vote: (rowId, field) => {
        const rows = qc.getQueryData<CollectionBundle>(qk.collection(collectionId))?.rows
        const row = rows?.find((r) => r.id === rowId) ?? qc.getQueryData<RowDetail>(qk.collectionRow(collectionId, rowId))?.row
        const voted = !votesOf(row?.props, field).mine
        if (voted && rows && outOfVotes(field, tallyVotes(rows, field).mine)) {
          toast({ message: t('votes.limit', { count: field.votes?.max ?? 0 }), wrap: true })
          return
        }
        mutate({ rowId, field, voted })
      },
    }),
    [collectionId, mayVote, me, mutate, qc],
  )
}
