import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { findVisiblePage } from '../pageDto'
import { appliesLine, contextAfterWrite, runAsConnection } from './agentContext'
import { AfterWrite, call, json, ToolError, wrapWrite } from './core'
import type { ToolCtx } from './core'
import { idArg } from './idSchema'

/**
 * set_page (docs/adr/2911-*): the settings of a page's sidebar menu a connection may change for its person.
 * Each is its own route of the web app, so each keeps its own rights: icon, pin and title order need edit
 * rights on the page, a favorite is the person's own. What it does not do on purpose: access, locks, links
 * to the web, the order of the workspace's top level.
 */

const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u

/** One emoji, as the web app's picker gives: the sidebar draws whatever is stored as the icon. */
function isEmoji(s: string): boolean {
  return PICTURE.test(s) && [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length === 1
}

export function registerSetPage(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'set_page',
    {
      title: 'Page settings',
      description: 'Page icon, place in the sidebar, favorites. Only what you pass changes.',
      inputSchema: {
        pageId: idArg('page'),
        icon: z.string().trim().max(16).nullable().optional().describe('One emoji; null = none'),
        pinned: z.boolean().optional().describe('First among its siblings, for everyone'),
        sortByTitle: z.boolean().optional().describe('Its subpages, for everyone'),
        favorite: z.boolean().optional().describe("Your person's own"),
      },
    },
    wrapWrite(ctx, async ({ pageId, icon, pinned, sortByTitle, favorite }) => {
      if (icon && !isEmoji(icon)) throw new ToolError('icon: pass one emoji, or null for none. Nothing was written.')
      const writes: [string, () => ReturnType<typeof call>][] = []
      if (icon !== undefined) writes.push(['icon', () => call(ctx, 'PATCH', `/api/pages/${pageId}`, { json: { icon: icon || null } })])
      if (pinned !== undefined) writes.push(['pinned', () => call(ctx, 'PUT', `/api/pages/${pageId}/pin`, { json: { pinned } })])
      if (sortByTitle !== undefined) writes.push(['sortByTitle', () => call(ctx, 'PUT', `/api/pages/${pageId}/child-sort`, { json: { childSort: sortByTitle ? 'title' : 'manual' } })])
      if (favorite !== undefined) writes.push(['favorite', () => call(ctx, 'POST', `/api/pages/${pageId}/bookmark`, { json: { bookmarked: favorite } })])
      if (!writes.length) throw new ToolError('Nothing to change: pass icon, pinned, sortByTitle or favorite')
      if (sortByTitle !== undefined) {
        const page = await runAsConnection(ctx, () => findVisiblePage(pageId, ctx.user.id))
        if (page?.kind === 'collection') throw new ToolError('The rows of a database are ordered by its views: create_view(view=…, config={sorts: […]}). Nothing was written.')
      }
      const set: string[] = []
      for (const [what, write] of writes) {
        try {
          await write()
          set.push(what)
        } catch (err) {
          // the settings are separate writes: say which ones stand
          if (err instanceof ToolError && set.length) throw new ToolError(`${what}: ${err.message} (already changed: ${set.join(', ')})`)
          throw err
        }
      }
      const done = new AfterWrite()
      const applies = appliesLine(await contextAfterWrite(ctx, [pageId], done))
      return json({ id: pageId, set, ...done.json(), ...(applies ? { applies } : {}) })
    }),
  )
}
