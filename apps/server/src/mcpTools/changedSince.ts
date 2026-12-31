import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { sql } from 'drizzle-orm'
import { BOARD_EVIDENCE_FIELD, taskBoardOf, taskStateOf } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { isAutomationVia, PUBLIC_FORM_VIA } from '../agentVia'
import type { AuthUser } from '../auth'
import { changesOf, closed, hold, isHeld, newFor, takeChanges, tracks, wroteFor } from '../changeRing'
import type { Look } from '../changeRing'
import { estimateTokens } from '../context/tokens'
import { db } from '../db/index'
import { connectionKey } from '../leases'
import { currentWorker } from '../rowHistory/call'
import { anyOpen, MAX_FIELDS, noteTold, unseenOf } from '../unseen'
import type { Unseen } from '../unseen'
import { runAsConnectionNow } from './agentContext'
import { minute, sect, titled } from './basisText'
import { ToolError } from './core'
import type { ToolCtx } from './core'
import { shortId } from './shortIds'
import { cleanText, quoted, wrapUntrusted } from './trust'

/**
 * At the end of an answer: what others changed of the things this connection was given, since its last answer (docs/adr/3180-*); and once before an
 * agent closes a task, what it has not seen of what the task rests on (docs/adr/3181-*). A block of its own after the answer, whose text stays as it is.
 */

const MAX_TOLD = 3
const MAX_TOKENS = 200
const MAX_TOLD_CLOSING = 5
const MAX_TOKENS_CLOSING = 350
/** Beyond the first five: by their ids alone. */
const MAX_IDS_CLOSING = 40

const GAP = 'This server may not know of every change since your last call (it keeps the newest only, and none over a restart). Before you rely on something you read earlier, read it again, or ask changes_since with your cursor.'

function byWhom({ last: { by }, who }: Unseen): string {
  if (by.via === PUBLIC_FORM_VIA) return 'somebody unknown, through a public form'
  if (isAutomationVia(by.via)) return 'an automation'
  const app = by.via ? ` via ${quoted(by.via)}` : ''
  const worker = by.agent && (who.mine || who.name) ? ` (worker ${quoted(by.agent)})` : ''
  return `${who.mine ? 'your person' : who.name ? quoted(who.name) : 'somebody'}${app}${worker}`
}

const cut = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, Math.max(0, max - 1)).join('')}…` : s)

/** `max`: characters of new text in a line; 0 = none. */
function lineOf(x: Unseen, max: number): string {
  const where = `${titled(x.title)} (${shortId(x.pageId)}${x.section ? sect(x.section.anchor) : ''})`
  const head = `${x.isRow ? 'row ' : ''}${where} by ${byWhom(x)}, ${minute(new Date(x.last.at).toISOString())}: `
  if (x.section) {
    const { kind, was, anchor } = x.section
    if (kind === 'removed') return `${head}removed`
    const renamed = kind === 'changed' && was !== null && was !== anchor ? `was ${sect(was)}; ` : ''
    const verb = `${renamed}${kind === 'added' ? 'new section' : 'changed'}`
    if (!x.words || !max) return `${head}${verb}`
    const text = cleanText(x.words.text).trim()
    if (x.words.whole) return `${head}${verb}, now ${text ? `all of it: ${text}` : 'empty'}`
    return `${head}${verb}${text ? `, new in it: ${cut(text, max)}` : ', something was taken out'}`
  }
  const fields = x.fields ?? []
  const list = fields.slice(0, MAX_FIELDS).map((f) => (f.now === undefined || !max ? cleanText(f.name) : f.old === undefined ? `${cleanText(f.name)} is ${cleanText(f.now)} again` : `${cleanText(f.name)} ${cleanText(f.old)} → ${cleanText(f.now)}`))
  return `${head}${list.length ? `${list.join(', ')}${fields.length > list.length ? ` and ${fields.length - list.length} more` : ''}${max && fields[0].now !== undefined ? '' : ' changed'}` : 'properties changed'}`
}

/** As much new text as fits. `also`: places that are named by their ids; `rest`: rows that were not looked into. */
function render(list: readonly Unseen[], tokens: number, also: readonly Unseen[] = [], rest: readonly string[] = []): string {
  const ids = also.length ? `\nalso changed: ${also.map((x) => `${shortId(x.pageId)}${x.section ? sect(x.section.anchor) : ''}`).join(', ')}` : ''
  const at = (max: number) => list.map((x) => lineOf(x, max)).join('\n')
  const max = [160, 60].find((n) => estimateTokens(wrapUntrusted(at(n), { source: 'changes' })) <= tokens) ?? 0
  const others = rest.length ? `${list.length ? '\n' : ''}rows with changes, too many to compare here: ${rest.map(shortId).join(', ')}` : ''
  return wrapUntrusted(at(max) + ids + others, { source: 'changes' })
}

/**
 * Adds it to the answer of a tool. Nothing happened: no question to the database, and the answer is what it was. Something the answer itself holds is no news: the
 * tool has noted by now that it was given (basis.ts, noteAgentRead).
 */
export async function withChanges(ctx: ToolCtx, tool: unknown, r: CallToolResult): Promise<CallToolResult> {
  let look: Look | null = null
  // the tool is done, a write perhaps: whatever goes wrong from here on, its answer goes out
  try {
    const conn = connectionKey(ctx.user)
    if (!conn || r.isError) return r
    const agent = currentWorker().agent ?? null
    look = takeChanges(conn, agent)
    if (!look) return r
    const { cells: news, gap, lost } = look
    // these list the changes themselves, by page
    const own = tool === 'changes_since' || tool === 'catch_up' ? r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n') : ''
    const told = await runAsConnectionNow(ctx, async (user) => {
      const cells = own ? news.filter((x) => !own.includes(shortId(x.pageId))) : news
      const all = await unseenOf(user, agent, cells, MAX_TOLD, true)
      const list = all.list.slice(0, MAX_TOLD)
      const more = all.list.length - list.length + all.rest.length
      const out: string[] = []
      if (list.length) {
        out.push(`Others changed this since you read it:\n${render(list, MAX_TOKENS)}\n${more ? `${more} more like these. ` : ''}Read again what you rely on.`)
        noteTold(user, agent, list)
      }
      // rows it was not looked into, and nothing else to say of
      if (gap || (!list.length && more) || (await anyOpen(user, lost))) out.push(GAP)
      return out.join('\n')
    })
    return told ? { ...r, content: [...r.content, { type: 'text', text: told }] } : r
  } catch (err) {
    look?.undo()
    console.error('[inkling] what changed since is not told', err)
    return r
  }
}

/**
 * An agent sets the status of a task to done. When something that has to do with the task was changed by others and the agent has not seen it, it is told
 * once and nothing is written; the same call goes through the next time. Only what the ring knows for certain holds a task: after a restart, or for a
 * connection that read nothing here, it closes as ever. Returns what to do once it is closed.
 */
export async function beforeClosing(ctx: ToolCtx, row: Closing, next: Record<string, unknown>, from: readonly { id: string }[] = []): Promise<() => void> {
  const conn = connectionKey(ctx.user)
  const nothing = () => undefined
  const board = conn && tracks(conn) ? taskBoardOf(row.fields, row.collectionId) : null
  if (!board || !(board.status.id in next)) return nothing
  const isDone = (v: unknown) => taskStateOf(board.status.options?.find((o) => o.id === v)) === 'done'
  if (!isDone(next[board.status.id])) return nothing
  const done = () => closed(conn, row.id)
  const agent = currentWorker().agent ?? null
  if (isHeld(conn, agent, row.id)) return done
  let text: string | null = null
  try {
    text = await runAsConnectionNow(ctx, async (user) => {
      const cells = newFor(conn, agent, row.id, changesOf(conn, agent, await restsOn(user, conn, agent, row, { ...next, status: board.status.id }, from, isDone)))
      const all = await unseenOf(user, agent, cells, MAX_TOLD_CLOSING, false)
      const { list, rest } = all
      if (!list.length && !rest.length) return null
      const [shown, also, left] = [list.slice(0, MAX_TOLD_CLOSING), list.slice(MAX_TOLD_CLOSING, MAX_TOLD_CLOSING + MAX_IDS_CLOSING), list.slice(MAX_TOLD_CLOSING + MAX_IDS_CLOSING)]
      const ids = rest.slice(0, MAX_IDS_CLOSING - also.length)
      const lines = render(shown, MAX_TOKENS_CLOSING, also, ids)
      // what is not named, or was not looked into, comes at the end of a later answer
      const unsaid = new Set(left.flatMap((x) => x.by))
      hold(conn, agent, row.id, [...shown, ...also].flatMap((x) => x.by).filter((x) => !unsaid.has(x)))
      noteTold(user, agent, shown)
      const n = left.length + rest.length - ids.length
      const more = n ? `${n} more like these. ` : ''
      return `Not closed yet, nothing was written: others changed this after you read it, and it has to do with this task.\n${lines}\n${more}Look at it, put right what no longer holds, then send the same call again: it closes then.`
    })
  } catch (err) {
    console.error('[inkling] a task is closed without a look at what changed', err)
  }
  if (text) throw new ToolError(text)
  return done
}

interface Closing {
  id: string
  workspaceId: string
  collectionId: string
  fields: CollectionField[]
}

/** The row, the pages it names as what it was written from or as its evidence, and the pages this worker wrote for it. Of a task that is closed already, none. */
async function restsOn(user: AuthUser, conn: string, agent: string | null, row: Closing, next: Record<string, unknown> & { status: string }, from: readonly { id: string }[], isDone: (v: unknown) => boolean): Promise<(pageId: string) => boolean> {
  const [r] = (await db.execute(sql`
    SELECT p.created_at AS at, p.props ->> ${next.status}::text AS status, p.props ->> ${BOARD_EVIDENCE_FIELD}::text AS evidence,
           p.created_by = ${user.id}::uuid AND EXISTS (SELECT 1 FROM row_changes h WHERE h.page_id = p.id AND h.kind = 'added' AND h.conn = ${conn}) AS own,
           ARRAY(SELECT DISTINCT w.source_id::text FROM write_basis w WHERE w.page_id = p.id) AS sources
      FROM pages p WHERE p.id = ${row.id}::uuid`)) as unknown as { at: Date | string; status: string | null; evidence: string | null; own: boolean | null; sources: string[] }[]
  if (!r || isDone(r.status)) return () => false
  const ids = new Set([row.id, ...from.map((x) => x.id), ...r.sources, ...wroteFor(conn, agent, `${row.workspaceId}/${row.id}`, row.id, r.own ? new Date(r.at).getTime() : null)])
  // it is text, and names pages by a link or by the short id the tools print
  const evidence = `${r.evidence ?? ''} ${String(next[BOARD_EVIDENCE_FIELD] ?? '')}`.toLowerCase()
  return (id) => ids.has(id) || evidence.includes(shortId(id))
}
