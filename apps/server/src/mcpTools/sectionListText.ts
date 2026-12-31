import type { SectionClaimDTO } from '@inkling/shared'
import { suspiciousNote } from '../context/injectionScan'
import { claimLine } from '../leases'
import { countReads } from '../pageReads'
import { findVisiblePage } from '../pageDto'
import { flaggedRules, largeLine, loadAgentContext, pageFacts, withApplies } from './agentContext'
import { annotateCharts } from './chartTools'
import { text } from './core'
import type { CallToolResult, ToolCtx } from './core'
import { annotateDbViews } from './dbViewTools'
import { sectionEditedLine } from './editDates'
import { sectionDatesFor } from './sectionDates'
import { shortId } from './shortIds'
import { cleanText, wrapUntrusted } from './trust'

/** GET /api/pages/:id/section for a list reference ("§a §b", "§a/*", docs/adr/2641-*). */
export interface SectionListAnswer {
  page: { id: string; title: string }
  sections: {
    section: { anchor: string; headingPath: string; version: string }
    claim?: SectionClaimDTO
    markdown: string
    truncated: boolean
    totalChars: number
  }[]
  missing: string[]
  moved?: { from: string; to: string }[]
}

/** Several sections of one page: one header, then `§anchor v=… › path` and the text of each. */
export async function renderSectionList(ctx: ToolCtx, r: SectionListAnswer, maxChars: number | undefined): Promise<CallToolResult> {
  const id = r.page.id
  const at = (list: typeof r.sections) => list.map((s) => ({ pageId: id, anchor: s.section.anchor, version: s.section.version }))
  const gave = [{ sections: at(r.sections.filter((s) => !s.truncated)) }, { sections: at(r.sections.filter((s) => s.truncated)), part: true }]
  const ac = await loadAgentContext(ctx, [id], { read: true, anchors: at(r.sections), gave })
  countReads([id])
  const f = pageFacts(ac, id)
  const large = largeLine(ac, id)
  // each section's own day, not the page's (docs/adr/2871-*)
  const dates = await sectionDatesFor(r.sections.map((s) => ({ pageId: id, anchor: s.section.anchor })))
  const edited = sectionEditedLine(f.editedOn, dates, id, r.sections.map((s) => s.section.anchor))
  const head = [
    `# ${cleanText(r.page.title || 'Untitled')}`,
    `(page ${shortId(id)}; ${r.sections.length} section${r.sections.length === 1 ? '' : 's'})`,
    `can: ${f.can}`,
    ...(edited ? [cleanText(edited)] : []),
    ...(large ? [large] : []),
    ...(r.moved ?? []).map((m) => `moved_to: §${cleanText(m.to)} (the heading was renamed; "${cleanText(m.from)}" no longer exists)`),
    ...(r.missing.length ? [`no such section: ${r.missing.map((m) => cleanText(m)).join(', ')} (outline=true lists them)`] : []),
  ]
  const withChart = r.sections.some((s) => s.markdown.includes('inkling:chart'))
  const ws = withChart ? ((await findVisiblePage(id, ctx.user.id))?.workspaceId ?? '') : ''
  const data: string[] = []
  for (const s of r.sections) {
    const flag = suspiciousNote(flaggedRules(ac, id, [s.section.anchor]))
    const md = await annotateDbViews(ctx, s.markdown.includes('inkling:chart') ? await annotateCharts(ctx, ws, s.markdown) : s.markdown)
    if (data.length) data.push('')
    data.push(
      `§${s.section.anchor} v=${s.section.version}${flag ? `  ${flag}` : ''}`,
      md + (s.truncated ? `\n[truncated: ${maxChars} of ${s.totalChars} chars]` : ''),
    )
  }
  const claims = r.sections.flatMap((s) => (s.claim ? [`§${s.section.anchor} ${claimLine(s.claim)}`] : []))
  return text(
    withApplies(
      ac,
      `${head.join('\n')}\n\n${wrapUntrusted(data.join('\n'), { source: 'page', id: shortId(id), createdBy: f.createdBy, lastEdit: f.lastEdit })}` +
        (claims.length ? `\n\nclaims: ${claims.join('; ')}` : ''),
    ),
  )
}
