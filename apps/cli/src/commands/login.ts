import { fstatSync } from 'node:fs'
import { boolFlag, strFlag } from '../args'
import { DEFAULT_SERVER, loadConfig, saveConfig } from '../config'
import { API_TOKEN_PREFIX, login, signsInWithId, whoLabel } from '../http'
import { me } from '../api'
import { promptLine, promptPassword, stdinHasInput } from '../prompt'
import { CliError, EXIT, usage } from '../ai/errors'
import { Mcp } from '../ai/mcp'
import { browserLogin } from '../ai/oauth'
import { AGENT_TOKEN_PREFIX, isLoopback, normalizeServer, pickServer, saveConnection } from '../ai/store'

const say = (line: string) => void process.stderr.write(`${line}\n`)

/**
 * inklingctl login [--server <url>]            an AI connection, allowed in the browser (docs/adr/2621-*)
 * inklingctl login --token                     an agent connection token (ink_agt_…) or, for the people's
 *                                              commands, a personal API token (ink_pat_…)
 * inklingctl login --password [--email <e>]    a person's session, for pull and sync
 *
 * The person's login is also chosen by what scripts from before 0.29 pass: --email, INKLING_EMAIL or
 * INKLING_PASSWORD, or email and password on a pipe. Secrets are never taken from argv — they would
 * end up in ps output and shell history.
 */
export async function cmdLogin(flags: Record<string, string | boolean>, positionals: string[]): Promise<void> {
  if (typeof flags.token === 'string' || typeof flags.password === 'string' || positionals.length) {
    throw usage('login takes no token or password on the command line: it would stay in the shell history. If you just typed one, revoke it in Settings › Connections. Use `inklingctl login --token` and paste it, pipe it, or set INKLING_TOKEN')
  }
  if (boolFlag(flags, 'token')) return tokenLogin(flags)
  const person =
    boolFlag(flags, 'password') || strFlag(flags, 'email') !== undefined || !!process.env.INKLING_EMAIL?.trim() || !!process.env.INKLING_PASSWORD
  if (person) return passwordLogin(flags)
  if (await pipedPassword()) {
    say('Email and password on stdin: logging in as a person. (Say so with --password; without it a later version may not look at stdin.)')
    return passwordLogin(flags)
  }
  return browser(flags)
}

/** `printf 'email\npassword\n' | inklingctl login`, as before 0.29. An agent shell's empty stdin is not that. */
async function pipedPassword(): Promise<boolean> {
  if (process.stdin.isTTY) return false
  try {
    const st = fstatSync(0)
    if (st.isFile()) return st.size > 0
    if (!st.isFIFO() && !st.isSocket()) return false
  } catch {
    return false
  }
  return stdinHasInput(500)
}

async function serverFor(flags: Record<string, string | boolean>): Promise<string> {
  const server = await pickServer(strFlag(flags, 'server'))
  if (!server) throw usage('which server? inklingctl login --server https://notes.example.com')
  if (server.startsWith('http://') && !isLoopback(server)) say(`Warning: ${server} is not encrypted; anyone on the network between can read the connection's token.`)
  return server
}

async function browser(flags: Record<string, string | boolean>): Promise<void> {
  const server = await serverFor(flags)
  const conn = await browserLogin(server, {
    name: strFlag(flags, 'name')?.trim() || 'inklingctl',
    readOnly: boolFlag(flags, 'read-only'),
    open: !boolFlag(flags, 'no-browser'),
    say,
  })
  saveConnection(server, conn, true)
  await connected(server, conn.name)
}

async function connected(server: string, name: string | undefined): Promise<void> {
  const { readOnly } = await (await Mcp.open(server)).hello()
  process.stdout.write(`Connected to ${server} as an AI connection${name ? ` ("via ${name}")` : ''}, ${readOnly ? 'read only' : 'read and write'}.\n`)
  process.stdout.write('Next: inklingctl guide. Disconnect in Settings › Connections.\n')
  if (process.env.INKLING_TOKEN?.trim()) say('Note: INKLING_TOKEN is set and is used instead of this connection.')
}

async function tokenLogin(flags: Record<string, string | boolean>): Promise<void> {
  const token = (process.env.INKLING_TOKEN?.trim() || (await promptPassword('Token: '))).trim()
  if (token.startsWith(AGENT_TOKEN_PREFIX)) {
    const server = await serverFor(flags)
    const conn = { kind: 'token' as const, access: token }
    await Mcp.with(server, conn).hello() // refused → nothing is saved
    saveConnection(server, conn, true)
    process.stdout.write(`Saved the agent connection token for ${server}; its edits show the name it was made with.\nNext: inklingctl guide\n`)
    return
  }
  const config = await loadConfig()
  const server = strFlag(flags, 'server') ?? config.server ?? DEFAULT_SERVER
  if (!token.startsWith(API_TOKEN_PREFIX)) {
    throw new CliError(EXIT.AUTH, `that is not a token of this server's (agent connection tokens start with ${AGENT_TOKEN_PREFIX}, personal API tokens with ${API_TOKEN_PREFIX}); make one in Settings › Connections`)
  }
  const user = await me(server, token)
  if (!user) throw new CliError(EXIT.AUTH, 'the server did not accept this token (expired, revoked or for another server)')
  await saveConfig({ ...config, server, token, cookie: undefined })
  process.stdout.write(`Logged in with an API token: ${whoLabel(user)}\n`)
  process.stdout.write(`Config saved (~/.inkling.json, mode 0600)\n`)
  say('A personal API token is for ls, push, pull and sync. AI commands need an AI connection: inklingctl login')
}

/**
 * The person's own session. Delegated-login accounts (<id>@<DELEGATED_EMAIL_DOMAIN>) use the external
 * account's id and its password; they have no separate Inkling password.
 */
async function passwordLogin(flags: Record<string, string | boolean>): Promise<void> {
  const config = await loadConfig()
  const server = strFlag(flags, 'server') ?? config.server ?? DEFAULT_SERVER
  process.stderr.write(`Server: ${server}\n`)
  const email = strFlag(flags, 'email')?.trim() || process.env.INKLING_EMAIL?.trim() || (await promptLine((await signsInWithId(server)) ? 'ID: ' : 'Email: '))
  const password = process.env.INKLING_PASSWORD ?? (await promptPassword('Password: '))

  if (!email || !password) {
    throw new Error(
      'Both email and password are required.\n' +
        'If you cannot type input here, pass them as environment variables: ' +
        'INKLING_EMAIL=<id> INKLING_PASSWORD=<password> inklingctl login\n' +
        '(delegated-login accounts use the external account id + its password)',
    )
  }

  const { cookie, user } = await login(server, email, password)
  // a password login replaces a saved API token (one credential on disk)
  await saveConfig({ ...config, server, cookie, token: undefined })

  process.stdout.write(`Logged in: ${whoLabel(user)}\n`)
  process.stdout.write(`Config saved (~/.inkling.json, mode 0600)\n`)
}
