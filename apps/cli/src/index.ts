import { parseArgs } from './args'
import { AI_COMMANDS, runAi } from './ai/commands'
import { CliError, EXIT } from './ai/errors'
import { VERSION } from './ai/net'
import { cmdLogin } from './commands/login'
import { cmdLs } from './commands/ls'
import { cmdPull } from './commands/pull'
import { cmdPush } from './commands/push'
import { cmdStatus } from './commands/status'
import { cmdSync } from './commands/sync'
import { assertPersonEnv } from './credential'

const VALUE_FLAGS = new Set([
  'server',
  'workspace',
  'vault',
  'subdir',
  'parent',
  'title',
  'email',
  'name',
])

const USAGE = `inklingctl ${VERSION} — Inkling notes from the command line, for AI agents and people

For agents (an AI connection: the same rules and "via" label as MCP). Start with: inklingctl guide
  find, read, edit, append, new        search, read and write pages
  rows, add-rows                       query a database, add rows from a CSV or JSON file
  upload, inbox, changes               attach a file, requests to the person, what changed
  tools, call                          every other server tool
  guide, install-skill                 how to use this, for the agent's context
  help <command>                       options of one command
  All take --json, --out <file> and --server <url>.

Login
  login [--server <url>] [--read-only] [--name <name>] [--no-browser]
                                       allow an AI connection in the browser
  login --token                        paste, pipe or set INKLING_TOKEN: an agent connection token (ink_agt_…)
  status                               server, and which login each command acts with
  ls [--person]                        workspaces
  push <file.md> [--parent <pageId>] [--title <title>] [--workspace <name|id>] [--person]

For people (your own login, full rights; not for agents)
  login --password [--email <email>]   or INKLING_EMAIL and INKLING_PASSWORD, or both on a pipe
  login --token                        a personal API token (ink_pat_…)
  pull [--workspace <name|id>] [--vault <path>] [--subdir <name>] [--dry-run]
                                       place a workspace in a vault (replaces its folder)
  sync <vaultDir> [--workspace <name|id>] [--dry-run] [--server-moved]
                                       two-way vault sync (experimental: server needs EXPERIMENTAL_FEATURES=vault-sync)

AI connection: ~/.inkling/agent.json. Person: ~/.inkling.json. Both mode 0600.
INKLING_TOKEN is used instead of what is saved, for one run; INKLING_SERVER names its server.
`

async function run(): Promise<number> {
  const argv = process.argv.slice(2)
  // a token typed as an argument is in the shell history already: say so instead of using it
  if (argv.some((a) => /^(?:--token=)?ink_(?:agt|pat|at|rt)_/.test(a))) {
    throw new CliError(EXIT.USAGE, 'a token does not belong on the command line: it stays in the shell history. Revoke it in Settings › Connections, make a new one and pass it with `inklingctl login --token` (paste or pipe) or INKLING_TOKEN')
  }
  const [first, ...rest] = argv
  if (first !== undefined && Object.hasOwn(AI_COMMANDS, first)) {
    if (rest.includes('--help') || rest.includes('-h')) return help(first)
    await runAi(first, rest)
    return EXIT.OK
  }

  const { command, flags, positionals } = parseArgs(argv, VALUE_FLAGS)
  if (command === 'help' && positionals[0]) return help(positionals[0])
  if (flags['version'] === true || command === 'version') {
    process.stdout.write(`${VERSION}\n`)
    return EXIT.OK
  }
  if (flags['help'] === true || command === 'help' || command === '-h' || command === undefined) {
    process.stdout.write(USAGE)
    return command === undefined && flags['help'] !== true ? EXIT.USAGE : EXIT.OK
  }

  switch (command) {
    case 'login':
      await cmdLogin(flags, positionals)
      return EXIT.OK
    case 'ls':
      await cmdLs(flags)
      return EXIT.OK
    case 'push':
      await cmdPush(flags, positionals)
      return EXIT.OK
    case 'status':
      await cmdStatus(flags)
      return EXIT.OK
    case 'pull':
      assertPersonEnv('pull')
      await cmdPull(flags)
      return EXIT.OK
    case 'sync':
      assertPersonEnv('sync')
      await cmdSync(flags, positionals)
      return EXIT.OK
    default:
      if (Object.hasOwn(AI_COMMANDS, command)) throw new CliError(EXIT.USAGE, `write the command first: inklingctl ${command} …`)
      throw new CliError(EXIT.USAGE, `unknown command ${JSON.stringify(command)}; inklingctl help lists them`)
  }
}

function help(name: string): number {
  if (Object.hasOwn(AI_COMMANDS, name)) {
    process.stdout.write(`inklingctl ${AI_COMMANDS[name].usage}\nAlso: --json, --out <file>, --server <url>\n`)
    return EXIT.OK
  }
  process.stdout.write(USAGE)
  return EXIT.OK
}

// `inklingctl … | head` closes the pipe early; that is not an error of ours
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EPIPE') throw err
  process.exit(0)
})

run()
  .then((code) => {
    process.exitCode = code
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    const exit = err instanceof CliError ? err.exit : EXIT.FAILED
    if (process.argv.includes('--json')) {
      const code = err instanceof CliError ? err.code : undefined
      process.stderr.write(`${JSON.stringify({ ok: false, exit, ...(code ? { code } : {}), error: message })}\n`)
    } else process.stderr.write(`Error: ${message}\n`)
    process.exitCode = exit
  })
