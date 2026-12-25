import { listWorkspaces } from '../api'
import { actingAs } from '../credential'
import { ApiError } from '../http'

/** inklingctl ls — list workspaces (id, name, role), as the AI connection when there is one. */
export async function cmdLs(flags: Record<string, string | boolean>): Promise<void> {
  const who = await actingAs(flags)
  let workspaces: { id: string; name: string; role: string }[]
  let mark: string | undefined
  if (who.as === 'ai') {
    const r = await who.mcp.call('list_workspaces', {})
    workspaces = JSON.parse(r.blocks[0]) as typeof workspaces
    mark = r.blocks[1] // "untrusted: …": names are member-written
  } else {
    try {
      workspaces = await listWorkspaces(who.server, who.auth)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        throw new Error('Session expired or token revoked. Run `inklingctl login` again (or check INKLING_TOKEN)')
      }
      throw err
    }
  }

  if (workspaces.length === 0) {
    process.stdout.write('You are not a member of any workspace\n')
    return
  }

  // simple table alignment
  const rows = workspaces.map((w) => ({ name: w.name, role: w.role, id: w.id }))
  const nameWidth = Math.max(4, ...rows.map((r) => stringWidth(r.name)))
  const roleWidth = Math.max(4, ...rows.map((r) => r.role.length))

  process.stdout.write(
    `${pad('NAME', nameWidth)}  ${pad('ROLE', roleWidth)}  ID\n`,
  )
  for (const r of rows) {
    process.stdout.write(`${pad(r.name, nameWidth)}  ${pad(r.role, roleWidth)}  ${r.id}\n`)
  }
  if (mark) process.stdout.write(`${mark}\n`)
}

/** Display width, counting wide characters (Hangul, CJK, etc.) as 2. */
function stringWidth(s: string): number {
  let w = 0
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    w += code > 0x1100 && isWide(code) ? 2 : 1
  }
  return w
}

function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0x20000 && code <= 0x3fffd)
  )
}

function pad(s: string, width: number): string {
  const diff = width - stringWidth(s)
  return diff > 0 ? s + ' '.repeat(diff) : s
}
