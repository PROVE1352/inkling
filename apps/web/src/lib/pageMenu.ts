import type { PageMetaDTO } from '@inkling/shared'

// What a page's menu offers and in which order (docs/adr/2690-*). One list for its three places: the ⋯ of a
// sidebar row, the right click on that row and the ⋯ over the page. Everyday items come first, the rest is
// in submenus. Labels, icons and actions are in components/usePageMenu.tsx.

export type PageMenuId =
  | 'subpage'
  | 'rename'
  | 'duplicate'
  | 'copyLink'
  | 'move'
  | 'share'
  | 'aiAccess'
  | 'exportMd'
  | 'exportCanvas'
  | 'exportZip'
  | 'exportPdf'
  | 'notion'
  | 'favorite'
  | 'pin'
  | 'subfolder'
  | 'subdatabase'
  | 'dividerAdd'
  | 'dividerRename'
  | 'dividerRemove'
  | 'dividerAi'
  | 'sortByTitle'
  | 'template'
  | 'addTo'
  | 'canvas'
  | 'fullWidth'
  | 'lock'
  | 'agentDefault'
  | 'delete'

export type PageMenuSub = { sub: 'export' | 'more'; groups: PageMenuId[][] }
export type PageMenuEntry = PageMenuId | PageMenuSub

export type PageMenuInput = {
  page: Pick<PageMetaDTO, 'kind' | 'scope' | 'dividerBefore'>
  /** the sidebar row, or the bar over the open page */
  place: 'row' | 'head'
  /** A guest renames, adds pages and sets the width; the server refuses the rest (docs/adr/1252-*). */
  guest?: boolean
  /** The open page cannot be edited by this person. Only the bar knows it; a row leaves the answer to the server. */
  readOnly?: boolean
  /** a quick note (docs/adr/3043-*): it can be added to the end of another page */
  note?: boolean
  /** The open page can be printed */
  canPrint?: boolean
}

const filled = <T>(groups: T[][]): T[][] => groups.filter((g) => g.length > 0)

export function pageMenuEntries({
  page,
  place,
  guest = false,
  readOnly = false,
  note = false,
  canPrint = false,
}: PageMenuInput): PageMenuEntry[][] {
  const { kind } = page
  const isDoc = kind === 'doc'
  const shared = page.scope !== 'private'
  const write = <T extends PageMenuId>(...ids: T[]): T[] => (readOnly ? [] : ids)
  const width: PageMenuId[] = isDoc || kind === 'collection' ? write('fullWidth') : []

  if (guest) {
    return filled<PageMenuEntry>([
      [...write('subpage', 'rename'), 'copyLink'],
      [...write('subfolder'), ...width, ...(canPrint ? (['exportPdf'] as const) : [])],
    ])
  }

  const canShare = shared && (isDoc || kind === 'collection' || kind === 'folder')
  const file: PageMenuId[] = kind === 'folder' ? [] : [kind === 'canvas' ? 'exportCanvas' : 'exportMd']
  // the divider is typed in the tree itself
  const divider: PageMenuId[] =
    place === 'head' ? [] : page.dividerBefore ? ['dividerRename', 'dividerAi', 'dividerRemove'] : ['dividerAdd']

  return filled<PageMenuEntry>([
    [...write('subpage', 'rename'), 'duplicate', 'copyLink', ...write('move'), ...(note ? write('addTo') : []), ...(canShare ? (['share'] as const) : []), 'aiAccess'],
    [
      {
        sub: 'export',
        groups: filled<PageMenuId>([
          [...file, 'exportZip', ...(canPrint ? (['exportPdf'] as const) : [])],
          isDoc || kind === 'collection' ? ['notion'] : [],
        ]),
      },
      {
        sub: 'more',
        groups: filled<PageMenuId>([
          ['favorite', 'pin', ...divider, ...(kind !== 'collection' ? write('sortByTitle') : [])],
          [...write('subfolder', 'subdatabase'), ...(isDoc ? (['template'] as const) : [])],
          // about the page one is looking at
          place === 'head' ? [...width, ...(shared ? (['lock'] as const) : [])] : [],
        ]),
      },
    ],
    write('delete'),
  ])
}

/**
 * What is done to a page once, if ever, is not in its menu: the open page has it in ⌘K and ⌘P. `canManage`: owners and
 * admins say where the agents' new pages go (docs/adr/2592-*).
 */
export function canRunOnPage(
  id: 'fullWidth' | 'canvas' | 'agentDefault' | 'lock',
  p: { page: PageMenuInput['page']; guest: boolean; readOnly: boolean; canManage: boolean },
): boolean {
  const { kind, scope } = p.page
  if (p.guest) return false
  if (id === 'fullWidth') return !p.readOnly && (kind === 'doc' || kind === 'collection')
  if (id === 'canvas') return kind === 'doc'
  if (id === 'lock') return scope !== 'private'
  return p.canManage && scope !== 'private' && kind !== 'collection'
}

export type FlyoutPlace = { left: number; top: number; maxHeight: number }

/**
 * Where a submenu opens: beside its menu, on the right if it fits there, else on the left, its first item level with the
 * item that opened it. null: no room on either side (a phone), so it takes the place of the menu's own list.
 */
export function flyoutPlace(p: {
  menu: { left: number; right: number }
  itemTop: number
  width: number
  height: number
  view: { width: number; height: number }
}): FlyoutPlace | null {
  const AIR = 8
  const GAP = 4
  const right = p.menu.right + GAP
  const left = p.menu.left - GAP - p.width
  const x = right + p.width <= p.view.width - AIR ? right : left >= AIR ? left : null
  if (x === null) return null
  const maxHeight = p.view.height - 2 * AIR
  const height = Math.min(p.height, maxHeight)
  return { left: x, top: Math.max(AIR, Math.min(p.itemTop, p.view.height - AIR - height)), maxHeight }
}
