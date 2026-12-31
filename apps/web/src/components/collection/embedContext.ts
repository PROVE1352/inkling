import { createContext, useContext } from 'react'
import { useNavigate } from 'react-router'

/**
 * A collection view shown inside a page (docs/adr/2830-*). Its cells and rows are edited like on the
 * database page (CollectionReadOnlyContext still says whether at all), the view's own settings are not
 * (CollectionSetupLockedContext). A row opens beside the page.
 */
export type CollectionEmbed = { openRow: (rowId: string) => void }
export const CollectionEmbedContext = createContext<CollectionEmbed | null>(null)

/** Set by the page editor: databases in this body may be edited (not in a copy, a template or pen mode). */
export const LiveDatabasesContext = createContext(false)

/** Inside the row beside the page (RowPeek.tsx): a row opened from there replaces it instead of piling up. */
export const InRowPeekContext = createContext(false)

/**
 * Rows drawn at once: the block shows about a dozen in a box of its own, and a page may hold many blocks.
 * Above this many only the rows in sight are drawn, one line each, as the database page does above 150.
 */
const EMBED_WINDOW_THRESHOLD = 40

export function useWindowThreshold(page: number): number {
  const embedded = useContext(CollectionEmbedContext)
  return useContext(CopiedBlockContext) ? COPY_THRESHOLD : embedded ? EMBED_WINDOW_THRESHOLD : page
}

/** Set while a block is drawn for the clipboard: rows out of sight belong in it too. */
export const CopiedBlockContext = createContext(false)
/** A copy of the page takes this many rows of a table; more would hold up the key press. */
const COPY_THRESHOLD = 1000

/** What opening a row does: its page, or beside the page the view is in. */
export function useOpenRow(wsId: string): (rowId: string) => void {
  const navigate = useNavigate()
  const embed = useContext(CollectionEmbedContext)
  return embed ? embed.openRow : (rowId) => navigate(`/w/${wsId}/p/${rowId}`)
}
