import { basename, extname } from 'node:path'
import { readFile } from 'node:fs/promises'
import { importMarkdown, listWorkspaces, selectWorkspace } from '../api'
import { strFlag } from '../args'
import { createPage } from '../ai/commands'
import { actingAs } from '../credential'
import { ApiError } from '../http'

/**
 * inklingctl push <file.md> [--parent <pageId>] [--title <title>]
 *                          [--workspace <name|id>] [--server <url>]
 *
 * Creates an Inkling page (with content) from a local Markdown file, under --parent if given.
 * Title: --title, otherwise the file name. A person's login uses the server's import route, an AI
 * connection its create_page tool.
 */
export async function cmdPush(
  flags: Record<string, string | boolean>,
  positionals: string[],
): Promise<void> {
  const file = positionals[0]
  if (!file) {
    throw new Error('Usage: inklingctl push <file.md> [--parent <pageId>] [--title <title>]')
  }

  const who = await actingAs(flags)

  let content: string
  try {
    content = await readFile(file, 'utf8')
  } catch {
    throw new Error(`Cannot read file: ${file}`)
  }

  // Title: --title first, otherwise the file name without extension. The server takes the title
  // from the file name, so the upload is named "<title>.md".
  const title = strFlag(flags, 'title') ?? basename(file, extname(file))
  const uploadName = `${title}.md`
  const parentId = strFlag(flags, 'parent') ?? null

  if (who.as === 'ai') {
    const { page, extra } = await createPage(who.mcp, { title, markdown: content, parent: parentId ?? undefined, workspace: strFlag(flags, 'workspace') })
    if (!page) throw new Error('The page was created but the server did not say where')
    process.stdout.write([`✅ Page created: ${page.title}`, `   ${page.url}`, `   page-id: ${page.id}`, ...extra].join('\n') + '\n')
    return
  }
  const { server, auth } = who

  let workspaces
  try {
    workspaces = await listWorkspaces(server, auth)
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      throw new Error('Session expired or token revoked. Run `inklingctl login` again (or check INKLING_TOKEN)')
    }
    throw err
  }
  const ws = selectWorkspace(workspaces, strFlag(flags, 'workspace'))

  let created
  try {
    created = await importMarkdown(server, auth, ws.id, parentId, uploadName, content)
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      throw new Error('Session expired or token revoked. Run `inklingctl login` again (or check INKLING_TOKEN)')
    }
    throw err
  }

  const page = created[0]
  if (!page) {
    process.stdout.write('No page was created\n')
    return
  }
  process.stdout.write(`✅ Page created: ${page.title}\n`)
  process.stdout.write(`   ${server}/w/${ws.id}/p/${page.id}\n`)
  process.stdout.write(`   page-id: ${page.id}\n`)
}
