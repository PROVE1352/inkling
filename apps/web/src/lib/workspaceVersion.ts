import type { PageMetaDTO } from '@inkling/shared'

/**
 * Change marker of the page list that is already polled: how many pages, the latest edit, and where each
 * page is. A move leaves the edit time alone (docs/adr/2782-*) but changes what a folder query finds.
 */
export function pagesVersion(pages: readonly Pick<PageMetaDTO, 'id' | 'parentId' | 'updatedAt'>[]): string {
  let max = ''
  let places = 0
  for (const p of pages) {
    if (p.updatedAt > max) max = p.updatedAt
    if (!p.parentId) continue
    let h = 0
    const s = p.id + p.parentId
    for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0
    places = (places + h) | 0 // the order of the list does not matter
  }
  return `${pages.length}:${max}:${places}`
}
