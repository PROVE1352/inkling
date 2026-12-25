import { health, me } from '../api'
import { whoLabel } from '../http'
import { CliError } from '../ai/errors'
import { Mcp } from '../ai/mcp'
import { envToken, pickServer, readAgentFile } from '../ai/store'
import { credentialOf, credentialSource, loadConfig } from '../config'
import { strFlag } from '../args'

const line = (s: string) => void process.stdout.write(`${s}\n`)

/** inklingctl status — server health, and which login each group of commands acts with. */
export async function cmdStatus(flags: Record<string, string | boolean>): Promise<void> {
  const config = await loadConfig()
  const env = envToken()
  const aiServer = await pickServer(strFlag(flags, 'server'))
  const conn = aiServer ? readAgentFile()?.connections[aiServer] : undefined
  const hasAi = env?.kind === 'agent' || (!!conn && !env)

  let failed: unknown
  if (hasAi && aiServer) {
    line(`Server: ${aiServer}`)
    const what =
      env?.kind === 'agent' ? 'agent connection token from INKLING_TOKEN' : conn?.kind === 'token' ? 'saved agent connection token' : `AI connection "${conn?.name ?? 'inklingctl'}" (allowed in the browser)`
    try {
      const { readOnly, version } = await (await Mcp.open(aiServer)).hello()
      line(`Server status: OK (version ${version})`)
      line(`AI commands, ls and push act as: ${what}, ${readOnly ? 'read only' : 'read and write'}`)
    } catch (err) {
      failed = err
      line(`AI commands: ${what} — ${err instanceof CliError ? err.message : String(err)}`)
    }
  }

  const auth = env?.kind === 'agent' ? undefined : credentialOf(config)
  if (!hasAi || auth) {
    line(`Server${hasAi ? " (person's login)" : ''}: ${config.server}`)
    const ok = await health(config.server)
    if (!hasAi) line(`Server status: ${ok ? 'OK (health ok)' : 'not responding'}`)
    const source = credentialSource(config)
    const how = source === 'env' ? 'API token from INKLING_TOKEN' : source === 'token' ? 'saved API token' : 'saved session'
    const user = ok ? await me(config.server, auth) : null
    if (user) line(`Logged in: ${whoLabel(user)} (${how})${hasAi ? '; used by pull, sync and --person' : ''}`)
    else if (auth) line(`Logged in: ${how} expired, revoked or invalid — run \`inklingctl login --password\` or \`--token\``)
    else line('Logged in: no — run `inklingctl login`')
    if (!hasAi && auth) line('AI commands: no AI connection — run `inklingctl login`')
  }

  if (config.vault) line(`Vault: ${config.vault}`)
  if (!hasAi || config.vault) line(`Subfolder (subdir): ${config.subdir ?? 'Inkling'}`)
  if (failed) throw failed
}
