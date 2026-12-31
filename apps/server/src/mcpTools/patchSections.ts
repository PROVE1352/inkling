import { z } from 'zod'
import { AfterWrite, call, text, ToolError, wrapWrite } from './core'
import type { McpServer, ToolCtx } from './core'
import { contextAfterWrite, largeLine, loadAgentContext, withApplies } from './agentContext'
import { pageRef, resolvePageRef } from './shortIds'
import { cleanText, wrapUntrusted } from './trust'
import { FIND_HINT, findArgsProblem } from '../context/findReplace'
import { tableLossLine } from '../context/tableLoss'
import type { TableLoss } from '../context/tableLoss'
import type { SectionConflict } from '../routes/sectionBatch'
import type { BasisSourceDTO, SuggestionDTO } from '@inkling/shared'
import { fromArg, notKept, parseFrom, staleLine } from './basisText'
import { suggestionsMadeText } from './collabTools'
import { outlineVersionNote } from './outline'
import { versionArg } from '../versionArg'

/**
 * patch_sections (docs/adr/1542-*): several patch_section edits on one page in one call, all or
 * nothing. Calls POST /api/pages/:id/sections, which runs the same checks as patch_section once
 * and every edit under one write gate. A failure lists every edit that cannot apply (with the
 * current text for version conflicts) and writes nothing.
 */

interface BatchOk {
  ok: true
  results: { index: number; section: { anchor: string; version: string } | null; movedFrom?: string }[]
  tableLoss?: TableLoss
  basisChanged?: BasisSourceDTO[]
  basisLost?: true
}

interface BatchConflict {
  error: { message: string; conflicts: SectionConflict[]; anchors?: string[] }
}

export function renderSectionConflicts(pageId: string, body: BatchConflict): string {
  const lines = [`Conflict: ${body.error.message}`]
  const data: string[] = []
  for (const c of body.error.conflicts) {
    const where = c.reason === 'not_found' || c.reason === 'ambiguous' || c.reason === 'empty' ? `"${cleanText(c.ref)}"` : `§${c.anchor}`
    lines.push(`- edit ${c.index + 1} ${where}: ${cleanText(c.message)}`)
    if (c.reason === 'version' && c.markdown !== undefined) {
      data.push(`edit ${c.index + 1}: current §${c.anchor} (v=${c.version})`, c.markdown, '')
    }
    if (c.near?.length) data.push(`edit ${c.index + 1}: closest in §${c.anchor} (v=${c.version})`, c.near.join('\n---\n'), '')
  }
  if (body.error.conflicts.some((c) => c.reason === 'not_found') && body.error.anchors?.length) {
    lines.push(`Available anchors: ${body.error.anchors.map((a) => cleanText(a)).join(', ')}`)
  }
  if (data.length) lines.push('', wrapUntrusted(data.join('\n').trim(), { source: 'page', id: pageId }))
  if (body.error.conflicts.some((c) => c.near?.length)) lines.push(FIND_HINT)
  return lines.join('\n')
}

export function registerPatchSectionsTool(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'patch_sections',
    {
      title: 'Patch sections',
      description:
        'Several patch_section edits on one document page, applied together or not at all, in order, each like patch_section; each section may appear once, with find several times. ' +
        'If any edit cannot apply (changed since baseVersion, unknown section), nothing is written and every problem is listed with ' +
        'the current text: fix them and send all edits again.',
      inputSchema: {
        pageId: pageRef().describe('Page id (kind=doc)'),
        edits: z
          .array(
            z.object({
              section: z.string().trim().min(1).max(500),
              mode: z.enum(['replace', 'append', 'prepend', 'insert_after', 'delete']),
              markdown: z.string().max(1_000_000).optional(),
              find: z.string().optional(),
              baseVersion: z.string().trim().max(64).optional(),
            }),
          )
          .min(1)
          .max(20),
        suggest: z.boolean().optional().describe('true: leave every edit as a suggestion'),
        from: fromArg(),
      },
    },
    wrapWrite(ctx, async ({ pageId: ref, edits, suggest, from: fromRaw }) => {
      edits.forEach((e, i) => {
        const problem = findArgsProblem(e)
        if (problem) throw new ToolError(`edit ${i + 1}: ${problem}. Nothing was written.`)
        if ((e.mode === 'replace' || e.mode === 'delete') && !e.baseVersion && e.find === undefined) {
          throw new ToolError(
            `edit ${i + 1}: baseVersion is required for mode=${e.mode}; get it from read_page(pageId, outline=true) or find_context (v=…). Nothing was written.`,
          )
        }
        if (e.mode !== 'delete' && !e.markdown?.trim() && e.find === undefined) throw new ToolError(`edit ${i + 1}: markdown is empty; use mode=delete to remove a section. Nothing was written.`)
      })
      const pageId = await resolvePageRef(ctx, ref)
      const from = await parseFrom(ctx, fromRaw)
      const send = () => call(ctx, 'POST', `/api/pages/${pageId}/sections`, {
        json: {
          edits: edits.map((e) => ({ ref: e.section, markdown: e.markdown ?? '', mode: e.mode, ...(e.find !== undefined ? { find: e.find } : {}), ...(e.baseVersion ? { baseVersion: versionArg(e.baseVersion) } : {}) })),
          ...(suggest ? { suggest } : {}),
          ...(from ? { from } : {}),
        },
        passStatuses: [409],
      })
      let res = await send()
      // only texts whose section somebody changed between the look and the write: look again
      for (let i = 0; i < 3 && res.statusCode === 409 && (res.json() as BatchConflict).error.conflicts.every((c) => c.reason === 'version' && edits[c.index].find !== undefined && !edits[c.index].baseVersion); i++) res = await send()
      // Kept as suggestions instead of written (docs/adr/1538-*)
      if (res.statusCode === 202) return text(suggestionsMadeText((res.json() as { suggestions: SuggestionDTO[] }).suggestions) + notKept(from))
      if (res.statusCode === 409) {
        const body = res.json() as BatchConflict
        // the current text of conflicting sections is handed over: recorded as read for those
        // sections only, like read_page(section=…) (C-mcp M4, docs/adr/2040-*)
        const shown = body.error.conflicts.filter((c) => c.anchor && ((c.reason === 'version' && c.markdown !== undefined) || c.near?.length))
        const at = (list: typeof shown) => list.map((c) => ({ pageId, anchor: c.anchor!, version: c.version ?? '' }))
        const gave = [{ sections: at(shown.filter((c) => c.markdown !== undefined)) }, { sections: at(shown.filter((c) => c.markdown === undefined)), part: true }]
        if (shown.length) await loadAgentContext(ctx, [pageId], { read: true, anchors: at(shown), gave })
        for (const c of body.error.conflicts) {
          const wrong = c.reason === 'version' ? await outlineVersionNote(ctx, pageId, c.baseVersion) : null
          if (wrong) c.message = wrong
        }
        return { isError: true, content: [{ type: 'text', text: renderSectionConflicts(pageId, body) }] }
      }
      const r = res.json() as BatchOk
      const done = new AfterWrite()
      const ac = await contextAfterWrite(ctx, [pageId], done)
      const large = largeLine(ac, pageId)
      const parts = r.results.map((x) => (x.section ? `§${x.section.anchor} v=${x.section.version}` : `edit ${x.index + 1}: section removed`))
      const moved = r.results
        .filter((x) => x.movedFrom && x.section)
        .map((x) => `moved_to: §${x.section!.anchor} (edit ${x.index + 1}: the heading was renamed; "${cleanText(x.movedFrom!)}" no longer exists)`)
      const rowsGone = tableLossLine(r.tableLoss) // docs/adr/3122-*
      return text(withApplies(ac, [`Done: ${edits.length} edits. ${parts.join('; ')}.`, ...moved, ...(rowsGone ? [rowsGone] : []), ...staleLine(r), ...(large ? [large] : []), ...(done.note() ? [`Page ${pageId}.`, done.note()!] : [])].join('\n')))
    }),
  )
}
