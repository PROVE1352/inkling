import { assertWorkspaceRoom, fileStorageBytes } from '../quota/room'
import { fileLimitApplies, fileLimitError, uploadCapBytes } from '../quota/files'
import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { currentRange, guestOutside, outOfRange } from '../tokenRange'
import { assertPageEditable, suggestionRight } from '../editLock'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { FileDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db } from '../db/index'
import { files } from '../db/schema'
import { AppError, badRequest, forbidden, notFound } from '../errors'
import { PRIVATE_FILE_CACHE, SAFE_INLINE_MIME, sendStoredFile, uploadPath } from '../fileSend'
import { idParam, requireMembership } from '../helpers'
import { PERSON_FILES_PER_MINUTE } from '../requestLimit'
import { memberOrGuestSql } from '../pageGrants'
import { findVisiblePage } from '../pageDto'
import { keepFile, tempUploadPath } from '../storedFiles'
import { cutUploadError, streamToFile } from './exportImport'
import { AGENT_UPLOAD_MAX_BYTES, agentUploadMime } from '../uploadCheck'
import { assertAgentUploadsAllowed, assertDailyUploadBudget, mbText, recheckDailyUploadBudget } from '../agentUploads'
import { currentConnectionKey } from '../agentAccess'

const MAX_FILE_BYTES = 25 * 1024 * 1024

const moveFilesSchema = z.object({ ids: z.array(z.uuid().toLowerCase()).min(1).max(1000), from: z.uuid().toLowerCase(), to: z.uuid().toLowerCase() })

const uploadQuerySchema = z.object({
  workspaceId: z.uuid().toLowerCase(),
  pageId: z.uuid().toLowerCase().optional(),
})

// Allowed upload MIME types: safe rasters + pdf + mp4/webm video + mpeg/mp4/wav audio + text/plain.
// No image/* shortcut (blocks active types such as svg). Everything but rasters downloads as an attachment.
const ALLOWED_MIME = new Set([
  ...SAFE_INLINE_MIME,
  'application/pdf',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'text/plain',
  // 0.16 (docs/adr/2045-*): agent results; attachments only, like every non-raster type
  'text/csv',
  'text/markdown',
  'application/json',
])

function isAllowedMime(mime: string): boolean {
  return ALLOWED_MIME.has(mime)
}

function isTooLargeError(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null
  return e?.code === 'FST_REQ_FILE_TOO_LARGE' || e?.statusCode === 413
}

/** POST /api/files: registered inside the /api group */
export async function registerFileRoutes(app: FastifyInstance): Promise<void> {
  app.post('/files', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const { workspaceId, pageId } = uploadQuerySchema.parse(req.query)
    const role = await requireMembership(workspaceId, user.id, { guests: true })
    // A guest uploads only into a page shared with them that they can edit (docs/adr/1252-*).
    if (role === 'guest' && !pageId) throw guestOutside()

    // With a pageId, link the file only after checking the page is visible to the requester
    // (protects private attachments). If it is not visible or in another workspace, 404 to hide
    // that it exists. Without one, null (legacy compatibility).
    // A connection (MCP upload_file, API token; docs/adr/2044-*, 2045-*) uploads into a page it may
    // edit or suggest on — lock rules, people rows and its range apply — with a smaller cap, a daily
    // budget, and a type the server decides from the name and the bytes.
    const bearer = req.authVia === 'bearer'
    if (bearer && !pageId) throw badRequest('Uploads through a connection go into a page: pass pageId')
    // Server default and workspace switch (docs/adr/2065-*); people's uploads are not affected.
    if (bearer) await assertAgentUploadsAllowed(workspaceId)
    let filePageId: string | null = null
    if (pageId) {
      const page = await findVisiblePage(pageId, user.id)
      if (!page || page.workspaceId !== workspaceId) throw notFound()
      // A person uploads into a page they may edit: every upload of the app goes into the body, the cover or
      // the canvas (docs/adr/2721-*). A connection may also be allowed to suggest only.
      if (!bearer) await assertPageEditable(pageId, user.id, { role })
      else {
        if (!(await suggestionRight(db, pageId, user.id, role))) await assertPageEditable(pageId, user.id, { role })
        await assertDailyUploadBudget(user.id)
      }
      filePageId = pageId
    }

    // Storage (docs/adr/2505-*): a full workspace is refused before the body is read (with a limit, even
    // an empty file counts its smallest size, review N2).
    await assertWorkspaceRoom(db, workspaceId, { bytes: Math.max(1, fileStorageBytes(0)), reserve: false })
    // LIMIT_FILE_MB lowers both caps (docs/adr/2505-*); without it the caps are as before
    const defaultCap = bearer ? AGENT_UPLOAD_MAX_BYTES : MAX_FILE_BYTES
    const cap = uploadCapBytes(defaultCap)
    const capped = fileLimitApplies(defaultCap)
    // a connection's cap may be above the browser's 25 MB (AGENT_UPLOAD_MAX_MB, docs/adr/2065-*)
    const mp = await req.file(bearer || capped ? { limits: { fileSize: cap } } : undefined).catch((err: unknown) => {
      throw cutUploadError(err)
    })
    if (!mp) throw badRequest('No file to upload')

    let mime = mp.mimetype
    if (!bearer && !isAllowedMime(mime)) {
      mp.file.resume() // drain so the request can finish
      throw new AppError(415, 'UNSUPPORTED_TYPE', 'This file type is not supported')
    }

    const name = path.basename(mp.filename || 'file').slice(0, 200)
    const maxBytes = cap
    const tooLarge = () =>
      capped ? fileLimitError(cap, cap + 1) : new AppError(413, 'PAYLOAD_TOO_LARGE', bearer ? `File is too large (max ${mbText(AGENT_UPLOAD_MAX_BYTES)} through a connection)` : 'File is too large (max 25MB)')

    // Stream straight to a temp file next to the final location (docs/adr/0751-*).
    // Previously toBuffer() held the whole file (up to 25 MB) per concurrent upload.
    const tmp = tempUploadPath()
    let size: number
    try {
      size = await streamToFile(mp.file, tmp, maxBytes)
    } catch (err) {
      await rm(tmp, { force: true })
      if (isTooLargeError(err)) throw tooLarge()
      throw cutUploadError(err)
    }
    if (mp.file.truncated || size < 0 || size > maxBytes) {
      await rm(tmp, { force: true })
      throw tooLarge()
    }
    if (bearer) {
      const typed = agentUploadMime(name, await readFile(tmp))
      if ('error' in typed) {
        await rm(tmp, { force: true })
        throw new AppError(415, 'UNSUPPORTED_TYPE', `Not uploaded: ${typed.error}`)
      }
      mime = typed.mime
    }

    const uploadedVia = bearer ? (currentConnectionKey() ?? 'bearer') : null
    const id = await keepFile(tmp, { workspaceId, pageId: filePageId, name, mime, size, createdBy: user.id, uploadedVia }, async (tx) => {
      await assertWorkspaceRoom(tx, workspaceId, { bytes: fileStorageBytes(size) }) // LIMIT_STORAGE, reserves the counted bytes
      // Parallel uploads through a connection: count the day's bytes again under a per-person lock
      if (bearer) await recheckDailyUploadBudget(tx, user.id)
    })

    const dto: FileDTO = {
      id,
      url: `/files/${id}`,
      name,
      mime,
      size,
    }
    return { file: dto }
  })

  // The pictures of a private page go with its blocks to another page ("add to another page", docs/adr/3043-*): a file
  // is shown to whoever sees the page it belongs to, and the note itself goes to the trash. Only out of a private
  // page, so nobody else loses sight of anything, and only what is asked for and belongs there.
  app.post('/files/move', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    if (req.authVia === 'bearer') throw forbidden('Only the web app moves files')
    const { ids, from, to } = moveFilesSchema.parse(req.body)
    const pagesOf = await Promise.all([findVisiblePage(from, user.id), findVisiblePage(to, user.id)])
    const [a, b] = pagesOf
    if (!a || !b || a.workspaceId !== b.workspaceId) throw notFound()
    if (a.scope !== 'private') throw badRequest('Files move out of private pages only')
    const role = await requireMembership(a.workspaceId, user.id)
    await assertPageEditable(from, user.id, { role })
    await assertPageEditable(to, user.id, { role })
    const moved = await db.update(files).set({ pageId: to }).where(and(inArray(files.id, ids), eq(files.pageId, from))).returning({ id: files.id })
    return { moved: moved.length }
  })

  // File metadata (for MCP read_file, docs/adr/1514-*): the download route's checks, without the
  // bytes, so an agent tool can decide by type and size before fetching. A connection limited to
  // a subtree gets no legacy file without a page (they belong to the whole workspace).
  app.get('/files/:id/meta', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const row = (
      await db.select().from(files).where(and(eq(files.id, id), memberOrGuestSql(files.workspaceId, user.id))).limit(1)
    )[0]
    if (!row) throw notFound()
    const role = await requireMembership(row.workspaceId, user.id, { guests: true })
    if (role === 'guest' && !row.pageId) throw notFound()
    if (row.pageId) {
      const page = await findVisiblePage(row.pageId, user.id)
      if (!page) throw notFound()
    } else if (currentRange(user.id)?.kind === 'subtree') {
      throw outOfRange()
    }
    if (!existsSync(uploadPath(id))) throw notFound()
    return {
      file: {
        id: row.id,
        url: `/files/${row.id}`,
        name: row.name,
        mime: row.mime,
        size: row.size,
        workspaceId: row.workspaceId,
        pageId: row.pageId,
        createdAt: row.createdAt.toISOString(),
      },
    }
  })
}

/** GET /files/:id: registered outside the /api prefix (at the root) */
export async function registerFileDownloadRoute(app: FastifyInstance): Promise<void> {
  // Counted apart from the app's requests for a person in the browser (docs/adr/2805-*)
  const config = { personLimit: { max: PERSON_FILES_PER_MINUTE, name: 'files' } }
  app.get('/files/:id', { preHandler: requireUser, config }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)

    // A file of a workspace the caller is neither a member nor a guest of is "not found", like a
    // missing id (docs/adr/1301-*).
    const row = (
      await db.select().from(files).where(and(eq(files.id, id), memberOrGuestSql(files.workspaceId, user.id))).limit(1)
    )[0]
    if (!row) throw notFound()
    const role = await requireMembership(row.workspaceId, user.id, { guests: true })
    // A guest gets only files of pages shared with them (findVisiblePage below is narrowed); legacy
    // files without a page belong to the whole workspace (docs/adr/1252-*).
    if (role === 'guest' && !row.pageId) throw notFound()

    // If the file is linked to a page, download only when that page is visible to the requester
    // now (automatic protection when it moves shared→private). Legacy (null) needs membership only,
    // except on a connection limited to a subtree (as the meta route; 0.25.4, sec26 D-3).
    if (row.pageId) {
      const page = await findVisiblePage(row.pageId, user.id)
      if (!page) throw notFound()
    } else if (currentRange(user.id)?.kind === 'subtree') {
      throw outOfRange()
    }

    // Asked on every request, before a 304 or a byte range is answered (docs/adr/2800-*)
    return sendStoredFile(req, reply, row, PRIVATE_FILE_CACHE)
  })
}
