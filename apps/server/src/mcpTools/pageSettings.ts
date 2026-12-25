import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { PageAiMark, PageMetaDTO, SetAiAccessResult } from '@inkling/shared'
import { aiMarksShown } from '@inkling/shared'
import { appliesLine, contextAfterWrite } from './agentContext'
import { AfterWrite, call, jsonUntrusted, ToolError, wrapWrite } from './core'
import type { ToolCtx } from './core'
import { idArg } from './idSchema'
import { cleanText } from './trust'

/**
 * rename_page: the title, the sidebar divider above the page and what AI connections may do on it
 * (docs/adr/2764-*), as arguments of one tool; list_pages shows both back.
 */

/** Levels as one word each: 'append' with its form, and null spelled 'inherit'. */
const AI_WORDS = ['none', 'read', 'append', 'append-dated', 'append-list', 'suggest', 'edit', 'inherit'] as const

function wish(word: (typeof AI_WORDS)[number], section: boolean): Record<string, unknown> {
  const target = section ? 'section' : 'page'
  if (word === 'inherit') return { target, level: null }
  const [level, format] = word.split('-')
  return { target, level, ...(format ? { format } : {}) }
}

/** `append-dated`: how list_pages and the answers say a stored level. */
export const aiWord = (r: PageAiMark): string => (r.format === 'free' ? r.level : `${r.level}-${r.format}`)

/** What list_pages prints around a page: the divider line above it, and its level where the divider does not say it already. */
export interface PageNotes {
  above: Map<string, string>
  after: Map<string, string>
}

export function pageNotes(all: Pick<PageMetaDTO, 'id' | 'parentId' | 'scope' | 'dividerBefore' | 'dividerLabel' | 'ai' | 'aiSection'>[]): PageNotes {
  const above = new Map<string, string>()
  const after = new Map<string, string>()
  const lists = new Map<string, (typeof all)[number][]>()
  for (const p of all) {
    if (p.dividerBefore) {
      const name = p.dividerLabel ? ` ${p.dividerLabel.replace(/\s+/g, ' ')}` : ''
      above.set(p.id, `---${name}${p.aiSection ? ` [AI: ${aiWord(p.aiSection)}]` : ''}`)
    }
    const key = p.parentId ?? p.scope
    const list = lists.get(key)
    if (list) list.push(p)
    else lists.set(key, [p])
  }
  for (const list of lists.values()) for (const [id, mark] of aiMarksShown(list)) after.set(id, ` [AI: ${aiWord(mark)}]`)
  return { above, after }
}

/** Said once under a tree that has dividers or limits, instead of in the tool list of every session. */
export function pageNotesLegend(out: string): string {
  const said = [
    ...(/^ *---( |$)/m.test(out) ? ['--- = a divider in the sidebar'] : []),
    ...(out.includes(' [AI: ') ? ['[AI: …] = what AI connections may do there and below'] : []),
  ]
  return said.length ? `\n${said.join('; ')}` : ''
}

export function registerRenamePage(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'rename_page',
    {
      title: 'Rename page',
      // that allowing more waits for a person, and how many pages changed, is said in the answer (docs/adr/2764-*)
      description: "Change a page's title, the divider above it or its AI access.",
      inputSchema: {
        pageId: idArg('page'),
        title: z.string().trim().min(1).max(300).optional(),
        divider: z.string().nullable().optional().describe('null removes it'),
        ai: z.enum(AI_WORDS).optional().describe('none = hidden'),
        section: z.boolean().optional().describe('ai for the pages under its divider'),
      },
    },
    wrapWrite(ctx, async ({ pageId, title, divider, ai, section }) => {
      if (title === undefined && divider === undefined && ai === undefined) throw new ToolError('Nothing to change: pass title, divider or ai')
      if (section && !ai) throw new ToolError('section goes with ai')
      const did: string[] = []
      const step = async <T>(what: string, go: () => Promise<T>): Promise<T> => {
        try {
          const r = await go()
          did.push(what)
          return r
        } catch (err) {
          // the steps are separate writes: say which ones stand
          if (err instanceof Error && did.length) err.message = `${err.message} (${did.join(' and ')} already changed)`
          throw err
        }
      }
      let page: PageMetaDTO | null = null
      if (title !== undefined) page = ((await step('title', () => call(ctx, 'PATCH', `/api/pages/${pageId}`, { json: { title } }))).json() as { page: PageMetaDTO }).page
      if (divider !== undefined) {
        const body = divider === null ? { on: false } : { on: true, label: divider }
        page = ((await step('divider', () => call(ctx, 'PUT', `/api/pages/${pageId}/divider`, { json: body }))).json() as { page: PageMetaDTO }).page
      }
      const access = ai ? ((await step('ai', () => call(ctx, 'PUT', `/api/pages/${pageId}/ai-access`, { json: wish(ai, !!section) }))).json() as SetAiAccessResult) : null
      const out = {
        id: pageId,
        ...(page ? { title: page.title } : {}),
        ...(divider !== undefined ? { divider: page?.dividerBefore ? cleanText(page.dividerLabel ?? '') : null } : {}),
        ...(access?.status === 'applied' ? { ai, pagesChanged: access.changed.length } : {}),
        ...(access?.status === 'requested' ? { ai: 'not changed: this allows AI connections more, so it waits for a person (AI access in the web app)' } : {}),
      }
      // the page may be hidden from this connection now: nothing more is read about it
      if (access?.status === 'applied' && access.access.effective.level === 'none') return jsonUntrusted(out)
      const done = new AfterWrite()
      const applies = appliesLine(await contextAfterWrite(ctx, [pageId], done))
      return jsonUntrusted({ ...out, ...done.json() }, applies)
    }),
  )
}
