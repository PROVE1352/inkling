import { createHash } from 'node:crypto'
import type { SectionClaimDTO } from '@inkling/shared'
import type { OutlineSec } from '../context/outlineFirst'
import { call } from './core'
import type { ToolCtx } from './core'

export interface OutlineAnswer {
  page: { id: string; title: string; kind: string; updatedAt?: string }
  sections: OutlineSec[]
  tokens: number
  claims?: SectionClaimDTO[]
}

/** Version of an outline: title, kind and every section's anchor, size and version (docs/adr/1942-*). */
export function outlineVersion(r: Pick<OutlineAnswer, 'page' | 'sections'>): string {
  const h = createHash('sha1').update(`${r.page.kind}\n${r.page.title}\n`)
  for (const s of r.sections) h.update(`${s.anchor} ${s.tokens} ${s.version}\n`)
  return h.digest('hex').slice(0, 12)
}

export const loadOutline = async (ctx: ToolCtx, pageId: string) => (await call(ctx, 'GET', `/api/pages/${pageId}/outline`)).json() as OutlineAnswer

/**
 * A conflict on a section whose `baseVersion` is the outline's own version (its header's `outline v=…`):
 * the section did not change, the wrong version was sent (docs/adr/2882-*). Null for any other version.
 */
export async function outlineVersionNote(ctx: ToolCtx, pageId: string, baseVersion: string | undefined): Promise<string | null> {
  if (!baseVersion || outlineVersion(await loadOutline(ctx, pageId)) !== baseVersion.toLowerCase()) return null
  return `${baseVersion} is the version of the outline, not of a section: use the v=… on the section's own line.`
}
