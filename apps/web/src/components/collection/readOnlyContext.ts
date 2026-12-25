import { createContext, useContext } from 'react'

/**
 * The collection page's edit lock denies editing (docs/adr/0970-*): cells render as display only
 * and no add/delete/drag/config UI is shown. Viewing, switching views and opening rows stay.
 */
export const CollectionReadOnlyContext = createContext(false)

export function useCollectionReadOnly(): boolean {
  return useContext(CollectionReadOnlyContext)
}

/**
 * Cells and rows may be edited, properties and views not: a page guest (docs/adr/2146-*). Whatever writes a
 * view or a property asks this; the server refuses both for guests. A read-only collection is always set up too.
 */
export const CollectionSetupLockedContext = createContext(false)

export function useCollectionSetupLocked(): boolean {
  const locked = useContext(CollectionSetupLockedContext)
  return useCollectionReadOnly() || locked
}
