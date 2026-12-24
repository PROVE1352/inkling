// The right panel's sections (components/RightPanel.tsx): which are open, remembered per device, and the
// request that opens one from elsewhere. Kept out of RightPanel.tsx so that the app shell and the page can
// ask for a section without pulling the panel (local graph, comments, …) into the entry chunk (docs/adr/0704-*).

export const PANEL_SECTIONS = [
  'outline',
  'comments',
  'props',
  /** "Links and history": the fold that holds the sections of GROUPED */
  'more',
  'backlinks',
  'review',
  'unlinked',
  'outgoing',
  'tags',
  'localGraph',
  'aliases',
  'history',
] as const
export type PanelSection = (typeof PANEL_SECTIONS)[number]
export type PanelSections = Record<PanelSection, boolean>

const GROUPED: ReadonlySet<PanelSection> = new Set<PanelSection>([
  'backlinks',
  'review',
  'unlinked',
  'outgoing',
  'tags',
  'localGraph',
  'aliases',
  'history',
])

const DEFAULTS: PanelSections = {
  outline: true,
  comments: true,
  props: true,
  more: false,
  backlinks: true,
  review: true,
  // Unlinked mentions / local graph start collapsed — fetch and the heavy graph mount only happen when opened.
  unlinked: false,
  outgoing: true,
  tags: true,
  localGraph: false,
  aliases: true,
  history: true,
}

/** The saved state over the defaults. Older versions saved the same keys without `more`. */
export function parsePanelSections(raw: string | null): PanelSections {
  const out = { ...DEFAULTS }
  try {
    const saved: unknown = raw ? JSON.parse(raw) : null
    if (saved && typeof saved === 'object')
      for (const k of PANEL_SECTIONS) {
        const v = (saved as Record<string, unknown>)[k]
        if (typeof v === 'boolean') out[k] = v
      }
  } catch {
    // not JSON: the defaults
  }
  return out
}

/** Is it one of the sections behind "Links and history"? */
export const inPanelFold = (section: PanelSection): boolean => GROUPED.has(section)

/** `section` open, and the fold it is in. The same object when nothing changes. */
export function openPanelSection(state: PanelSections, section: PanelSection): PanelSections {
  const inFold = inPanelFold(section)
  if (state[section] && (!inFold || state.more)) return state
  return { ...state, [section]: true, ...(inFold ? { more: true } : {}) }
}

/**
 * A section of the fold with nothing in it stays closed, whatever is remembered, unless it was opened on
 * this page (`pressed`): to add the first alias, or to see that there is nothing.
 */
export function panelSectionShown(
  state: PanelSections,
  section: PanelSection,
  empty: boolean,
  pressed: ReadonlySet<PanelSection>,
): boolean {
  return state[section] && (!empty || pressed.has(section))
}

const KEY = 'inkling:rightPanel:sections'

export function loadPanelSections(): PanelSections {
  try {
    return parsePanelSections(localStorage.getItem(KEY))
  } catch {
    return parsePanelSections(null)
  }
}

export function savePanelSections(state: PanelSections): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // ignore
  }
}

// Opening a section from elsewhere (⌘;, a comment badge, `?thread=`). When the panel is closed, RightPanel
// only mounts after PageView opens it, so an event alone would be missed: the request waits here and is
// consumed on mount or by the event.
export const OPEN_PANEL_EVENT = 'inkling:open-panel'
let pending: PanelSection | null = null

/** Opens the right panel of the page at `section`. */
export function requestPanelSection(section: PanelSection): void {
  pending = section
  window.dispatchEvent(new Event(OPEN_PANEL_EVENT))
}

/** The waiting request, once. */
export function consumePanelSection(): PanelSection | null {
  const section = pending
  pending = null
  return section
}
