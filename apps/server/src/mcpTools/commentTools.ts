import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { QUESTION_OPTIONS_MAX, WHOLE_PAGE_BLOCK } from '@inkling/shared'
import type { CommentDTO, CreateCommentResult } from '@inkling/shared'
import { findSection, splitSections } from '../context/chunker'
import type { Section } from '../context/chunker'
import { resolveSectionWriteRef } from '../context/sectionMoves'
import { db } from '../db/index'
import { AppError } from '../errors'
import { comments, pageDocs, pages } from '../db/schema'
import { stateToBlocks } from '../md/convert'
import type { AnyBlock } from '../md/convert'
import { call, json, text, ToolError, wrap, wrapWrite, idArg } from './core'
import type { ToolCtx } from './core'
import { attr, cleanText, quoted, wrapUntrusted } from './trust'
import { shortIdsFor } from './compactList'
import { shortId } from './shortIds'
import { commentMentions } from './commentMentions'

/**
 * Comment thread tools (docs/adr/1006-*): list_comments, add_comment (with a section anchor),
 * reply_comment, resolve_comment. Every call goes through the REST comment routes as the token
 * user, so visibility, membership, the edit lock's COMMENT bit for agents (docs/adr/0970-*) and the
 * "agents resolve only their person's threads" rule apply unchanged. Threads are mapped to
 * sections with the same anchors as read_page / find_context.
 */

interface DocMap {
  blocks: AnyBlock[]
  sections: Section[]
  /** block id (any depth) → section anchor */
  anchorOf: Map<string, string>
}

async function docMap(pageId: string): Promise<DocMap> {
  const row = (await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId)).limit(1))[0]
  const blocks = row ? stateToBlocks(row.state) : []
  const sections = splitSections(blocks)
  const anchorOf = new Map<string, string>()
  const mark = (b: AnyBlock, anchor: string) => {
    if (typeof b.id === 'string') anchorOf.set(b.id, anchor)
    for (const c of (b.children ?? []) as AnyBlock[]) mark(c, anchor)
  }
  for (const s of sections) for (let i = s.start; i < s.end; i++) mark(blocks[i], s.anchor)
  return { blocks, sections, anchorOf }
}

function sectionOrError(map: DocMap, ref: string): Section {
  const s = findSection(map.sections, ref)
  if (!s) {
    const list = map.sections.map((x) => `§${x.anchor}`).slice(0, 30).join(', ')
    throw new ToolError(`Section "${ref}" not found; current sections: ${list || '(none)'}; use read_page(outline=true)`)
  }
  return s
}

const minute = (iso: string) => `${iso.slice(0, 16)}Z`

export function formatThreads(
  page: { id: string; title: string },
  list: CommentDTO[],
  anchorOf: Map<string, string>,
  opts: { status: 'open' | 'resolved' | 'all'; section: string | null },
): string {
  const threads = new Map<string, { root: CommentDTO | null; replies: CommentDTO[] }>()
  for (const c of list) {
    const t = threads.get(c.threadId) ?? { root: null, replies: [] }
    if (c.id === c.threadId) t.root = c
    else t.replies.push(c)
    threads.set(c.threadId, t)
  }
  const out: string[] = []
  let n = 0
  // 8-character thread ids (full where two share a prefix), accepted by reply/resolve (docs/adr/1942-*)
  const printed = shortIdsFor([...threads.keys()])
  for (const [threadId, t] of threads) {
    if (!t.root) continue
    const resolved = t.root.resolved
    if (opts.status === 'open' && resolved) continue
    if (opts.status === 'resolved' && !resolved) continue
    const anchor = anchorOf.get(t.root.blockId) ?? null
    if (opts.section !== null && anchor !== opts.section) continue
    const by = (c: CommentDTO) => `${quoted(c.author.name)}${c.viaClient ? ` (via ${quoted(c.viaClient)})` : ''}`
    const q = t.root.question
    // which reply is the answer is said outside the data block, where no comment can claim it
    const answered = q?.answer ? `answered by ${q.answer.byName ? quoted(q.answer.byName) : 'someone'}${q.answer.option === null ? '' : ` (option ${q.answer.option + 1})`}` : 'no answer yet'
    const lines = [t.root, ...t.replies]
      .map((c, i) => `${i === 0 ? '' : '  ↳ '}${c.author.name}${c.viaClient ? ` (via ${c.viaClient})` : ''}: ${c.body}`)
    if (q?.options.length) lines[0] += `\n  options: ${q.options.map((o) => `[${o}]`).join(' ')}`
    const body = lines.join('\n')
    out.push(
      `t:${printed.get(threadId) ?? threadId} | ${anchor ? `§${attr(anchor)}` : '§(detached)'} | ${resolved ? 'resolved' : 'open'}${q ? ` | question: ${answered}` : ''} | ${by(t.root)} | ` +
        `${t.replies.length} repl${t.replies.length === 1 ? 'y' : 'ies'} | ${minute(t.root.createdAt)}`,
      wrapUntrusted(body, { source: 'comments', id: printed.get(threadId) ?? threadId }),
    )
    n++
  }
  const scope = `${opts.status}${opts.section !== null ? `, §${attr(opts.section)}` : ''}`
  return [`comments: page ${shortId(page.id)} "${cleanText(page.title.trim() || 'Untitled')}" · ${n} thread(s) (${scope})`, ...out].join('\n')
}

export function registerCommentTools(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'list_comments',
    {
      title: 'List comments',
      description:
        'Comment threads of a page, one line per thread (t:<threadId> | §section | open/resolved | author (via client) | replies) ' +
        'followed by the thread text as untrusted data. status: open (default), resolved or all; section: only threads ' +
        'anchored in that section (§anchor, heading text or path, as in read_page outline). People review AI edits here: ' +
        'read open threads before editing a page you were asked to fix.',
      inputSchema: {
        pageId: idArg('page'),
        section: z.string().trim().min(1).max(500).optional().describe('Only threads in this section'),
        status: z.enum(['open', 'resolved', 'all']).optional().describe('Default open'),
      },
    },
    wrap(async ({ pageId, section, status }) => {
      const res = await call(ctx, 'GET', `/api/pages/${pageId}/comments`)
      const list = (res.json() as { comments: CommentDTO[] }).comments
      const map = await docMap(pageId)
      const sec = section ? sectionOrError(map, section).anchor : null
      const [p] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId)).limit(1)
      return text(formatThreads({ id: pageId, title: p?.title ?? '' }, list, map.anchorOf, { status: status ?? 'open', section: sec }))
    }),
  )

  /** Hand-off to other agents (docs/adr/1863-*): connections as catch_up(team=true) prints them. */
  const HANDOFF = z.array(z.string().trim().min(1).max(120)).max(10).optional()
  const HANDOFF_ARG = HANDOFF
    .describe("Hand to these agent connections (g:xxxxxxxx, see catch_up team); only their inbox lists it, and another person's connection tells its person")

  server.registerTool(
    'add_comment',
    {
      title: 'Add comment',
      description:
        'Start a comment thread on a page, at a section (§anchor, heading text or path) or its first block; also to suggest ' +
        'when you may not edit (can: line of read_page). Plain text; @Name mentions that member. To ask the person you act ' +
        'for, name them or give options; the answer comes to inbox.',
      inputSchema: {
        pageId: idArg('page').describe('Page id (kind=doc)'),
        text: z.string().trim().min(1).max(4000).optional().describe('Comment text'),
        body: z.string().trim().min(1).max(4000).optional().describe('Same as text (older name)'),
        section: z.string().trim().min(1).max(500).optional(),
        // counted in characters by the route (questionOptionsSchema), which says so when one is too long
        options: z.array(z.string()).max(QUESTION_OPTIONS_MAX).optional().describe('Answers to pick from (max 40 characters)'),
        handoffTo: HANDOFF_ARG,
      },
    },
    wrapWrite(ctx, async ({ pageId, text: t, body, section, options, handoffTo }) => {
      const message = t ?? body
      if (!message) throw new ToolError('text is required')
      // Check permissions (visibility + membership) first; read the document only after that passes.
      await call(ctx, 'GET', `/api/pages/${pageId}/comments`)
      const map = await docMap(pageId)
      let blockId: string | undefined
      let anchor: string | null = null
      if (section) {
        // A short anchor or heading text that another section answered to since it was printed is
        // refused with the sections it could mean (docs/adr/1960-*), not put on the first one.
        let ref = section
        try {
          ref = await resolveSectionWriteRef(pageId, section, map.sections)
        } catch (err) {
          if (err instanceof AppError && err.code === 'SECTION_AMBIGUOUS') throw new ToolError(err.message)
          throw err
        }
        const s = sectionOrError(map, ref)
        blockId = map.blocks[s.start]?.id as string | undefined
        anchor = s.anchor
      } else {
        blockId = map.blocks[0]?.id as string | undefined
      }
      blockId ??= WHOLE_PAGE_BLOCK // no text yet: a row of a database, mostly
      const m = await commentMentions(ctx, pageId, message, true)
      const r = await call(ctx, 'POST', `/api/pages/${pageId}/comments`, {
        json: { blockId, body: m.body, ...(options?.length ? { options } : {}), ...(m.userIds.length ? { mentionUserIds: m.userIds } : {}), ...(handoffTo?.length ? { mentionConnections: handoffTo } : {}) },
      })
      const { comment: c, notAsked } = r.json() as CreateCommentResult
      return json({
        id: c.id,
        threadId: c.id,
        pageId,
        ...(anchor ? { section: anchor } : {}),
        ...(c.question ? { asked: 'the person you act for got a notification; their answer comes to inbox of this connection' } : {}),
        ...m.answer,
        ...(notAsked ? { notMentioned: [...(m.answer.notMentioned ?? []), `the person you act for: ${notAsked}; the text is posted`] } : {}),
      })
    }),
  )

  server.registerTool(
    'reply_comment',
    {
      title: 'Reply to comment thread',
      description: 'Reply in an existing comment thread (threadId = the t:<id> of list_comments, or a comment id from add_comment).',
      inputSchema: {
        threadId: idArg('thread'),
        text: z.string().trim().min(1).max(4000),
        handoffTo: HANDOFF.describe('As in add_comment'),
      },
    },
    wrapWrite(ctx, async ({ threadId, text: message, handoffTo }) => {
      // Only the page id is looked up here; the REST route checks visibility, membership and the lock.
      // A thread on a page the caller cannot see gets the same answer as a missing one (that route
      // answers 404), so the tool does not tell which thread ids exist elsewhere (docs/adr/1301-*).
      const notFound = () => new ToolError('Thread not found: use list_comments(pageId) for thread ids')
      const [root] = await db
        .select({ pageId: comments.pageId, blockId: comments.blockId })
        .from(comments)
        .where(and(eq(comments.id, threadId), eq(comments.threadId, threadId)))
        .limit(1)
      if (!root) throw notFound()
      const m = await commentMentions(ctx, root.pageId, message)
      const r = await call(ctx, 'POST', `/api/pages/${root.pageId}/comments`, {
        json: { blockId: root.blockId, threadId, body: m.body, ...(m.userIds.length ? { mentionUserIds: m.userIds } : {}), ...(handoffTo?.length ? { mentionConnections: handoffTo } : {}) },
        passStatuses: [404],
      })
      if (r.statusCode === 404) throw notFound()
      const c = (r.json() as { comment: { id: string } }).comment
      return json({ id: c.id, threadId, pageId: root.pageId, ...m.answer })
    }),
  )

  server.registerTool(
    'resolve_comment',
    {
      title: 'Resolve comment thread',
      description:
        'Mark a thread resolved (or reopen it with resolved=false). Agents can resolve only threads started by the person ' +
        'they act for; for anyone else\'s thread, reply with what you did and let a person resolve it.',
      inputSchema: {
        threadId: idArg('thread'),
        resolved: z.boolean().optional().describe('Default true'),
      },
    },
    wrapWrite(ctx, async ({ threadId, resolved }) => {
      const value = resolved ?? true
      await call(ctx, 'PATCH', `/api/comments/${threadId}`, { json: { resolved: value } })
      return text(value ? 'Thread resolved.' : 'Thread reopened.')
    }),
  )
}
