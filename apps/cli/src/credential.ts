import { boolFlag, strFlag } from './args'
import { credentialOf, loadConfig } from './config'
import type { InklingConfig } from './config'
import { CliError, EXIT } from './ai/errors'
import { Mcp } from './ai/mcp'
import { envToken, LOGIN_HINT, normalizeServer, readAgentFile } from './ai/store'

export type Acting = { as: 'ai'; mcp: Mcp } | { as: 'person'; config: InklingConfig; auth: string; server: string }

const NOT_LOGGED_IN = 'Not logged in. Run `inklingctl login` first, or set INKLING_TOKEN'

/** The person's credential, for the commands that only work with one (pull, sync). */
export function assertPersonEnv(command: string): void {
  if (envToken()?.kind === 'agent') {
    throw new CliError(EXIT.AUTH, `${command} copies a whole workspace and works with a person's login only; INKLING_TOKEN holds an agent connection token. Use find, read and rows, or let the person run ${command}`)
  }
}

/**
 * Who `ls` and `push` act as (docs/adr/2621-*): INKLING_TOKEN decides by its kind; then the AI
 * connection, so an agent does not act with the person's rights by accident; then the person's saved
 * login. `--person` asks for the last. When both are saved for different servers, the person's stays
 * the one used, so scripts from before 0.29 keep writing to the server they always wrote to.
 */
export async function actingAs(flags: Record<string, string | boolean>): Promise<Acting> {
  const config = await loadConfig()
  const auth = credentialOf(config)
  const env = envToken()
  const said = strFlag(flags, 'server') ?? process.env.INKLING_SERVER?.trim()
  const person = (): Acting => {
    if (!auth) throw new CliError(EXIT.AUTH, NOT_LOGGED_IN)
    return { as: 'person', config, auth, server: strFlag(flags, 'server') ?? config.server }
  }
  if (env?.kind === 'agent') {
    if (boolFlag(flags, 'person')) throw new CliError(EXIT.AUTH, 'INKLING_TOKEN holds an agent connection token; unset it to act as the person')
    return { as: 'ai', mcp: await Mcp.open(said) }
  }
  if (env || boolFlag(flags, 'person')) return person()
  const f = readAgentFile()
  const target = f && (said ? normalizeServer(said) : f.server)
  const conn = target ? f.connections[target] : undefined
  if (!conn) return person()
  if (auth && !said && normalizeServer(config.server) !== target) {
    process.stderr.write(`Using the person's login for ${config.server}; the AI connection is for ${target} (choose with --server).\n`)
    return person()
  }
  if (conn.ended) throw new CliError(EXIT.AUTH, `the AI connection has ended (${conn.ended}): ${LOGIN_HINT}`)
  return { as: 'ai', mcp: await Mcp.open(target ?? undefined) }
}
