import { CliError, EXIT, usage } from './errors'
import type { Mcp } from './mcp'

/** Page references: a full id, its first 8+ characters, a page address, or the exact title. */

const FULL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** An id written out, or null when `ref` has to be looked up as a title. */
export function idIn(ref: string, server: string): string | null {
  const s = ref.trim()
  if (FULL.test(s)) return s.toLowerCase()
  if (/^[0-9a-f-]+$/i.test(s) && s.length <= 36 && s.replace(/-/g, '').length >= 8) return s.toLowerCase()
  if (/^https?:\/\//i.test(s)) {
    const m = /\/p\/([0-9a-f]{8}-[0-9a-f-]{27})(?:[/?#]|$)/i.exec(s)
    if (!m) throw usage(`no page id in ${s}`)
    if (new URL(s).origin !== new URL(server).origin) throw usage(`that page is on ${new URL(s).origin}, this connection is for ${server}`)
    return m[1].toLowerCase()
  }
  return null
}

interface Hit {
  id: string
  title: string
  kind: string
  workspaceId: string
}

const same = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()

/** The hits with exactly this title; one that also matches in case wins over those that only match without. */
export function titleHits(hits: Hit[], title: string, kind?: string): Hit[] {
  const want = same(title)
  const all = hits.filter((h) => (!kind || h.kind === kind) && same(h.title).toLowerCase() === want.toLowerCase())
  const exact = all.filter((h) => same(h.title) === want)
  return exact.length ? exact : all
}

/** `--from <page>` or `--from "<page>§<anchor>"`, as the tools take them. */
export async function resolveFrom(mcp: Mcp, refs: string[], workspace?: string): Promise<{ from?: string[] }> {
  if (!refs.length) return {}
  const from: string[] = []
  for (const r of refs) {
    const at = r.indexOf('§')
    from.push(`${await resolvePage(mcp, at < 0 ? r : r.slice(0, at), { workspace })}${at < 0 ? '' : r.slice(at)}`)
  }
  return { from }
}

export async function resolvePage(mcp: Mcp, ref: string, opts: { kind?: 'collection'; workspace?: string } = {}): Promise<string> {
  const id = idIn(ref, mcp.server)
  if (id) return id
  const query = same(ref).slice(0, 200)
  const args = { query, ...(opts.workspace ? { workspaceId: opts.workspace } : {}) }
  const found = await mcp.call('search', { ...args, format: 'json', limit: 50 })
  let hits: Hit[] = []
  try {
    hits = (JSON.parse(found.blocks[0]) as { results?: Hit[] }).results ?? []
  } catch {
    // an answer this CLI does not know: treated as nothing found
  }
  const what = opts.kind === 'collection' ? 'database' : 'page'
  const got = titleHits(hits, ref, opts.kind)
  if (got.length === 1) return got[0].id
  if (got.length > 1) {
    throw usage(`${got.length} ${what}s have this title; pass an id:\n${got.slice(0, 10).map((h) => `${h.id} (${h.kind}, workspace ${h.workspaceId.slice(0, 8)})`).join('\n')}`)
  }
  const near = hits.length ? (await mcp.call('search', { ...args, limit: 5 })).text : null
  throw new CliError(EXIT.NOT_FOUND, `no ${what} with exactly this title${near ? `; closest:\n${near}` : ' that this connection can see'}`)
}
