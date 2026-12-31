import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/index'
import { pages } from '../db/schema'
import { demotionFor } from '../agentTaint'
import { connectionKey } from '../leases'
import { countForPerson } from '../requestLimit'
import { call } from './core'
import type { ToolCtx } from './core'
import { isLimited, isPrivate } from '../sight'
import { whoCannotSee } from '../pageLimits'

/**
 * `@Name` in a comment written through MCP (docs/adr/2912-*). The web app sends the ids of the people picked
 * from its @ list; an agent writes the name, and the ids are found here among the members the connection's
 * person may list (GET /workspaces/:id/members: a guest gets none, so nothing is said about members either).
 * Who is told is decided as for any comment: the notification engine looks at membership and the page again,
 * and keeps an agent's mention quiet (docs/adr/1000-*).
 *
 * `@[Name](user:<id>)`, the form read_page prints, names one person where two share a name; it is stored as
 * `@Name`, what the web app stores.
 */
export interface CommentMentions {
  body: string
  userIds: string[]
  /** For the answer: who was named, and who was not told and why. {} when there is nothing to say. */
  answer: { mentioned?: string[]; notMentioned?: string[] }
}

interface Person {
  id: string
  name: string
}

/** createCommentSchema's limit */
const MAX = 20
/** An @ past this many in one comment is plain text: reading a comment costs the same in every workspace. */
const LOOKED_AT = 100
/** Lines of `notMentioned`, and ids listed for a name several members have. */
const SAID = 20
/** The comment route's own limit (routes/comments.ts). */
const PER_MINUTE = 30
const TOKEN = /@\[([^[\]\n]{1,100})\]\(user:([0-9a-fA-F-]{36})\)/g
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g
/** What may follow a Korean name directly: 님, 씨 and particles. Another syllable makes it a longer name. */
const PARTICLE = /^(?:님|씨|선생|교수|에게|한테|께|은|는|이|가|을|를|의|와|과|도|만|랑|하고|부터|까지|로|으로|아|야|요|,)/

const fold = (s: string) => s.normalize('NFC').toLowerCase()

/** A name that ends in `name` may end before `next`. */
function endsHere(name: string, next: string): boolean {
  if (!/^[\p{L}\p{N}_]/u.test(next)) return true
  if (/[가-힣]$/.test(name)) return PARTICLE.test(next)
  return /^[가-힣]/.test(next) // "@Bob에게"
}

/** Every person `text` names after an @, the longest name that fits first, and what stayed unclear. */
export function namesIn(text: string, members: readonly Person[]): { named: Map<string, string>; missed: Map<string, string>; body: string } {
  const named = new Map<string, string>()
  const missed = new Map<string, string>()
  const byId = new Map(members.map((m) => [m.id, m]))
  const body = text.normalize('NFC').replace(TOKEN, (whole, label: string, id: string) => {
    const m = byId.get(id.toLowerCase())
    if (!m) {
      missed.set(`@${label}`, 'no member has this id')
      return whole
    }
    named.set(m.id, `@${m.name}`)
    return `@${m.name}`
  })
  const chosen = new Set([...named.values()].map(fold))
  const byName = new Map<string, Person[]>()
  for (const m of members) {
    const key = fold(m.name)
    if (key) byName.set(key, [...(byName.get(key) ?? []), m])
  }
  const lengths = [...new Set([...byName.keys()].map((n) => n.length))].sort((a, b) => b - a)
  const scan = body.replace(CODE, (c) => ' '.repeat(c.length))
  // small letters may take more room (İ): then the places are those of the folded text
  const low = scan.toLowerCase()
  const shown = low.length === scan.length ? scan : low
  let seen = 0
  // an @ inside a word is an address
  for (const at of shown.matchAll(/(?<![\p{L}\p{N}_.@/-])@(?=[\p{L}\p{N}])/gu)) {
    if (++seen > LOOKED_AT) {
      missed.set(`after the first ${LOOKED_AT} @`, 'not looked at')
      break
    }
    const from = at.index + 1
    let best: Person[] | undefined
    let label = ''
    for (const n of lengths) {
      if (from + n > low.length) continue
      const name = low.slice(from, from + n)
      const hit = byName.get(name)
      if (!hit || !endsHere(name, low.slice(from + n, from + n + 4))) continue
      best = hit
      label = `@${shown.slice(from, from + n)}`
      break
    }
    if (best?.length === 1) named.set(best[0].id, label)
    else if (best) {
      const more = best.length > SAID ? `, … (${best.length - SAID} more)` : ''
      if (!chosen.has(fold(label))) missed.set(label, `${best.length} members have this name; write @[${best[0].name}](user:<id>) with one of ${best.slice(0, SAID).map((m) => m.id).join(', ')}${more}`)
    } else {
      const word = /^[\p{L}\p{N}]{1,60}(?=$|[\s.,!?:;)])/u.exec(shown.slice(from, from + 61))?.[0]
      if (word) missed.set(`@${word}`, 'no member has this name')
    }
  }
  return { named, missed, body }
}

/** `asks`: a new thread, where naming the person the agent acts for asks them (docs/adr/3071-*). */
export async function commentMentions(ctx: ToolCtx, pageId: string, text: string, asks = false): Promise<CommentMentions> {
  const none: CommentMentions = { body: text, userIds: [], answer: {} }
  if (!text.includes('@')) return none
  // Names cost a member list and a search, before the comment route counts the comment: counted alike here.
  const key = connectionKey(ctx.user)
  countForPerson(ctx.user.id, `names in comments ${key}`, PER_MINUTE)
  // the comment route decides about the page; a row that is gone here is a 404 there
  const [page] = await db.select({ workspaceId: pages.workspaceId, scope: pages.scope }).from(pages).where(and(eq(pages.id, pageId), isNull(pages.deletedAt))).limit(1)
  if (!page) return none
  const res = await call(ctx, 'GET', `/api/workspaces/${page.workspaceId}/members`, { passStatuses: [403, 404] })
  if (res.statusCode !== 200) return none
  const members = (res.json() as { members: Person[] }).members.map((m) => ({ id: m.id, name: m.name.trim().normalize('NFC') }))

  const { named, missed, body } = namesIn(text, members)
  // the comment route tells nobody for such a connection either (docs/adr/2912-*)
  if (named.size && (await demotionFor(key, page.workspaceId))) {
    return { body, userIds: [], answer: { notMentioned: [`${[...named.values()].slice(0, MAX).join(', ')}: this connection is suggest-only for now, so its comments notify nobody they name; the text is posted`] } }
  }
  const blind = isLimited(page) && named.size ? await whoCannotSee(pageId, [...named.keys()]) : new Set<string>()
  for (const [id, label] of [...named]) {
    if (id === ctx.user.id && asks) continue // the comment route decides, and says so
    const why = id === ctx.user.id ? 'you act for them, they get no notification of a reply; to ask them, start a thread with add_comment' : isPrivate(page) ? 'cannot see this private page' : blind.has(id) ? 'cannot see this page' : null
    if (!why) continue
    named.delete(id)
    missed.set(label, why)
  }
  for (const [id, label] of [...named].slice(MAX)) {
    named.delete(id)
    missed.set(label, `a comment names at most ${MAX} people`)
  }
  const others = [...named].filter(([id]) => id !== ctx.user.id).map(([, label]) => label)
  const said = [...missed].map(([label, why]) => `${label}: ${why}`)
  return {
    body,
    userIds: [...named.keys()],
    answer: {
      ...(others.length ? { mentioned: others } : {}),
      ...(said.length ? { notMentioned: said.length > SAID ? [...said.slice(0, SAID), `… ${said.length - SAID} more`] : said } : {}),
    },
  }
}
