// What a row or a section was written from (docs/adr/3160-*).

/** A page an agent named as its source. Only of pages the reader may open. */
export interface BasisSourceDTO {
  id: string
  title: string
  /** The section it was written from; absent = the whole page. */
  anchor?: string
  /** It says something else now than when it was named. */
  changed: boolean
  /** When it last changed, if the log still knows. */
  changedAt: string | null
  /** Sections that changed, at most three; empty for a source that is one section. */
  changedIn: string[]
}

export interface BasisDTO {
  /** `workspaceId`: of the source, which may be another one than the page's. `section`: anchor of the section that was written from it; null = the row or page itself. */
  sources: (BasisSourceDTO & { workspaceId: string; section: string | null })[]
}
