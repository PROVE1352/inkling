import { createContext, useContext } from 'react'
import type { CollectionField } from '@inkling/shared'

/** Voting where the votes of a database are shown (docs/adr/2901-*). Apart from editing: a locked database can be voted in. */
export interface Voting {
  mayVote: boolean
  /** puts my vote on the row, or takes it back */
  vote: (rowId: string, field: CollectionField) => void
}

/** null: the cells only show the votes. */
export const VotingContext = createContext<Voting | null>(null)

export function useVotingHere(): Voting | null {
  return useContext(VotingContext)
}
