import { assertNothingHiddenBelow, hidesPagesHere } from '../aiRules'
import { assertFeatureOn } from '../quota/features'
import { isFeatureDisabled } from '../limits'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { getUser, requireUser } from '../auth'
import { db } from '../db/index'
import { workspaces } from '../db/schema'
import { AppError, badRequest, forbidden, logSafeError, notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { recordTokenRead } from '../agentTaint'
import { recordAudit, roleMeets } from '../workspaceAdmin'
import { exportPageCanvas, exportPageMd, exportZip } from '../md/exporter'
import { createMarkdownPage, importEntries, importMarkdown, importZip, loadZip } from '../md/importer'
import { AGENT_IMPORT_MAX_ZIP_BYTES, agentImportRules } from '../agentImport'
import type { ImportEntry, ImportStats } from '../md/importer'
import { importLimits, mbLabel } from '../md/importLimits'
import { importNotionZip } from '../md/notionImport'
import { looksLikeNotionExport } from '../md/notionParse'
import { requestLocale } from '../i18n'
import JSZip from 'jszip'
import { env } from '../env'
import { findVisiblePage, storedBytes, toPageDTO } from '../pageDto'
import { chargeExport, chargePage } from '../requestLimit'
import { markCreatedVia } from '../notify/provenance'
import type { PageScope } from '@inkling/shared'
import { sectionOf } from '../sight'
import { assertTopLevelInRange } from '../tokenRange'
import { agentDefaultParent } from '../agentDefaultParent'
import { clientGoneSignal, heavyJobs } from '../heavyJobs'

// Import caps come from md/importLimits.ts (env-configurable, docs/adr/0961-*).
const MAX_FILE_BYTES = importLimits.maxUploadBytes
// Folder import: file count / total size / per-file limits (same caps as an archive import)
const MAX_FOLDER_FILES = importLimits.maxFiles
const MAX_FOLDER_BYTES = importLimits.maxUnpackedBytes
const MAX_FOLDER_FILE_BYTES = importLimits.maxEntryBytes
// notation=agent: the round-trip Markdown notation MCP read_page uses (docs/adr/1500-*); md only.
// notation=file: the download (docs/adr/2122-*): chart / database-view tokens with a snapshot of their
// numbers, query results after the query, embeds as links. Default: plain for md (link previews read
// it), file for zip; notation=plain gives a zip the 0.16 output.
const exportQuerySchema = z.object({ format: z.enum(['md', 'zip', 'canvas']).optional(), notation: z.enum(['plain', 'agent', 'file']).optional() })
const zipNotationSchema = z.object({ notation: z.enum(['plain', 'file']).optional() })
const importQuerySchema = z.object({
  /** A page id, or 'root' for the top level on purpose (a token's import skips the agents' default place, docs/adr/2592-*). */
  parentId: z.union([z.uuid().toLowerCase(), z.literal('root')]).optional(),
  /** zip only: 'notion' = Notion "Markdown & CSV" export, 'markdown' = plain folder zip, default = detect */
  source: z.enum(['auto', 'markdown', 'notion']).optional(),
})

const createDocumentSchema = z.object({
  title: z.string().trim().min(1).max(300),
  markdown: z.string().max(1_000_000).optional(),
  /** null = the top level on purpose (a token's page skips the agents' default place, docs/adr/2592-*). */
  parentId: z.uuid().toLowerCase().nullable().optional(),
  /** Top level only (default shared); a page under a parent takes the parent's section. */
  scope: z.enum(['shared', 'private']).optional(),
})
/** Above this a document is converted in a heavy-job slot, like an import (other body writes take at most 1 MiB of JSON). */
const HEAVY_DOCUMENT_BYTES = 1024 * 1024

function isTooLargeError(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null
  return e?.code === 'FST_REQ_FILE_TOO_LARGE' || e?.statusCode === 413
}

/**
 * A multipart body that ended before its closing boundary (GHSA-5849-5m6q-9632). Since
 * @fastify/multipart 10.1.7 the parser reports it instead of ending the part quietly: req.file() or
 * req.parts() rejects with busboy's "Unexpected end of multipart data", the open file stream fails
 * with "Part terminated early …" (or a premature close once it is destroyed), and a request closed
 * mid-body is FST_MP_PREMATURE_CLOSE. Callers pass only errors from reading a multipart body, so the
 * stream's own premature close is counted here too. It is the client's fault: answer 400, not 500.
 */
export function cutUploadError(err: unknown): unknown {
  const e = err as { code?: string; message?: unknown } | null
  const message = typeof e?.message === 'string' ? e.message : ''
  const cut =
    e?.code === 'FST_MP_PREMATURE_CLOSE' ||
    e?.code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    message === 'Unexpected end of multipart data' ||
    message.endsWith('terminated early due to unexpected end of multipart data')
  return cut ? badRequest('The upload ended before the file was complete; send it again') : err
}

function attachHeader(reply: { header: (k: string, v: string) => void }, filename: string): void {
  reply.header(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  )
}

/**
 * Streams `src` into `dest`, returning the byte count, or -1 (file removed) once more than
 * `budget` bytes arrive. Memory stays at one stream chunk regardless of the file size.
 */
export async function streamToFile(src: Readable, dest: string, budget: number): Promise<number> {
  let size = 0
  let over = false
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length
      if (size > budget) {
        over = true
        cb() // drop the rest; keep draining so busboy can move on
        return
      }
      cb(null, chunk)
    },
  })
  await pipeline(src, counter, createWriteStream(dest, { flags: 'wx', mode: 0o600 }))
  if (over) {
    await rm(dest, { force: true })
    return -1
  }
  return size
}

function diskEntry(name: string, diskPath: string, size: number): ImportEntry {
  return {
    name,
    dir: false,
    size,
    readBuffer: () => readFile(diskPath),
    readText: () => readFile(diskPath, 'utf8'),
    moveTo: (dest) => rename(diskPath, dest),
    // Streamed so a de-duplication check never buffers a large attachment (docs/adr/1122-*).
    sha256: async () => {
      const h = createHash('sha256')
      for await (const chunk of createReadStream(diskPath)) h.update(chunk as Buffer)
      return h.digest('hex')
    },
  }
}

function dirEntry(name: string): ImportEntry {
  return {
    name,
    dir: true,
    size: 0,
    readBuffer: async () => Buffer.alloc(0),
    readText: async () => '',
  }
}

/**
 * Zip exports render every page before the first byte goes out (all guards run first), and the
 * server's 30 s idle socket timeout killed exports of ~1,000 documents mid-render. Give this
 * socket a longer idle window; the route is rate limited (20/min) (docs/adr/0751-*).
 */
const EXPORT_SOCKET_TIMEOUT_MS = 10 * 60_000
/**
 * Fastify destroys a stream payload when the response closes early, but only once it is sending
 * it. A client that leaves while the zip is still being rendered closes the response before that:
 * destroy the zip then too, so its entries, temp dir and heavy-job slot are released
 * (docs/adr/1241-*). Destroying a stream that already ended is a no-op for its teardown.
 */
function destroyWithResponse(raw: FastifyReply['raw'], stream: { destroy(err?: Error): unknown }): void {
  const onClose = (): void => {
    if (!raw.writableFinished) stream.destroy()
  }
  if (raw.destroyed) onClose()
  else raw.once('close', onClose)
}

function relaxSocketTimeout(req: { raw: { socket?: { setTimeout?(ms: number): unknown } } }): void {
  // injected requests (MCP, tests) have a socket stub without setTimeout
  if (typeof req.raw.socket?.setTimeout === 'function') req.raw.socket.setTimeout(EXPORT_SOCKET_TIMEOUT_MS)
}

export async function registerExportImportRoutes(app: FastifyInstance): Promise<void> {
  // Single-page export (md = this page only / zip = with its subtree)
  app.get(
    '/pages/:id/export',
    {
      preHandler: requireUser,
    },
    async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const { format, notation } = exportQuerySchema.parse(req.query)

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id)
    // What a tool reads of one document counts by its size. Everything else keeps the 20 a minute: a subtree as a
    // zip (hardening H5), a database's rows and a document's charts can be any amount of work (docs/adr/3060-*).
    if (page.kind === 'doc' && format === 'md' && notation === 'agent') chargePage(req, reply, user, 'read', await storedBytes(id))
    else chargeExport(req, reply, user)
    // An API token handed flagged content becomes suggest-only for a while (docs/adr/2040-*); a zip
    // export counts for its root page only.
    await recordTokenRead(user.tokenId, [page.id])

    if (format === 'zip') {
      await assertNothingHiddenBelow(db, id, user.id) // docs/adr/2761-*
      relaxSocketTimeout(req)
      // A heavy-job slot from before rendering until the zip stream ends or is destroyed (docs/adr/1240-*).
      const release = await heavyJobs.acquire(user.id, 'export-zip', clientGoneSignal(reply.raw))
      const { filename, stream } = await exportZip({
        workspaceId: page.workspaceId,
        rootPageId: id,
        zipBaseName: page.title,
        userId: user.id,
        notation: notation === 'plain' ? 'plain' : 'file',
        onFinish: release,
      })
      destroyWithResponse(reply.raw, stream)
      reply.header('Content-Type', 'application/zip')
      attachHeader(reply, filename)
      return reply.send(stream)
    }

    // Canvas pages always export as .canvas instead of md (whatever the format, zip excluded).
    if (page.kind === 'canvas') {
      const { filename, body } = await exportPageCanvas(page, user.id)
      reply.header('Content-Type', 'application/json; charset=utf-8')
      attachHeader(reply, filename)
      return reply.send(body)
    }
    if (format === 'canvas') {
      throw badRequest('The canvas format is only available for canvas pages')
    }

    const { filename, body } = await exportPageMd(page, user.id, notation)
    reply.header('Content-Type', 'text/markdown; charset=utf-8')
    attachHeader(reply, filename)
    return reply.send(body)
  })

  // Whole-workspace export (zip)
  app.get(
    '/workspaces/:id/export',
    {
      preHandler: requireUser,
      // Hardening H5: throttle whole-workspace zip export amplification — 20/min per IP.
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const role = await requireMembership(id, user.id)

    const ws = (
      await db
        .select({ name: workspaces.name, exportPolicy: workspaces.exportPolicy })
        .from(workspaces)
        .where(eq(workspaces.id, id))
        .limit(1)
    )[0]
    if (!ws) throw notFound()
    // Export policy (docs/adr/0950-*). Per-page exports (/pages/:id/export) stay open to members:
    // read_page and the editor's own export use them, and they cover one visible page at a time.
    if (!roleMeets(role, ws.exportPolicy)) throw forbidden('The workspace settings do not allow you to export it')
    // A heavy-job slot until the zip stream ends or is destroyed (docs/adr/1240-*); taken before the
    // audit event so a refused (503/429) export is not logged as downloaded.
    const release = await heavyJobs.acquire(user.id, 'export-zip', clientGoneSignal(reply.raw))
    try {
      // A streamed download has no transaction to share: the event is written before streaming starts.
      await recordAudit(db, {
        workspaceId: id,
        actor: user,
        action: 'export.downloaded',
        target: { type: 'workspace', id, label: ws.name },
        after: { format: 'zip' },
      })
    } catch (err) {
      release()
      throw err
    }

    relaxSocketTimeout(req)
    // `inklingctl pull` replaces a folder with this zip: it keeps files that are missing for this reason (docs/adr/2761-*)
    if (await hidesPagesHere(db, id, user.id)) reply.header('X-Inkling-Partial', '1')
    const { filename, stream } = await exportZip({
      workspaceId: id,
      rootPageId: null,
      zipBaseName: ws.name,
      userId: user.id,
      notation: zipNotationSchema.parse(req.query ?? {}).notation ?? 'file',
      onFinish: release,
    })
    destroyWithResponse(reply.raw, stream)
    reply.header('Content-Type', 'application/zip')
    attachHeader(reply, filename)
    return reply.send(stream)
  })

  // Folder import: several multipart 'files' parts. Each part's filename is encodeURIComponent(relative path)
  // (busboy strips paths down to the basename by default, so '/' is sent encoded).
  // The server zips them and runs importZip unchanged → folders = folder pages, .md = documents, assets/ = attachments.
  app.post(
    '/workspaces/:id/import-folder',
    {
      preHandler: requireUser,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const role = await requireMembership(id, user.id)

      const { parentId: parentQuery } = importQuerySchema.parse(req.query)
      let parentId: string | null = null
      let scope: PageScope = 'shared'
      // a token's top-level import goes under the agents' default place when one applies (docs/adr/2592-*)
      const defaultParent =
        parentQuery && parentQuery !== 'root' ? null : await agentDefaultParent(req, id, { explicitTop: parentQuery === 'root', scope: 'shared' })
      const parentRef = parentQuery && parentQuery !== 'root' ? parentQuery : defaultParent?.id
      if (parentRef) {
        const parent = await findVisiblePage(parentRef, user.id)
        if (!parent || parent.workspaceId !== id) {
          throw badRequest('Parent page is invalid')
        }
        parentId = parentRef
        scope = sectionOf(parent)
      }
      // a subtree-limited connection imports only under its subtree (docs/adr/1202-*)
      if (!parentId) assertTopLevelInRange(id, user.id)

      // Each part is streamed to a private temp dir and imported entry by entry
      // (docs/adr/0751-*). Previously every part was buffered, re-zipped with JSZip, the zip
      // buffered again and re-parsed — a 50 MB folder peaked at ~3–4x its size in RSS.
      const tmpDir = path.join(env.dataDir, 'tmp', `import-${randomUUID()}`)
      await mkdir(tmpDir, { recursive: true })
      try {
        const entries: ImportEntry[] = []
        let count = 0
        let total = 0
        try {
          for await (const part of req.parts({ limits: { files: MAX_FOLDER_FILES + 1, fileSize: MAX_FOLDER_FILE_BYTES, fields: 20, fieldSize: 100 * 1024, parts: MAX_FOLDER_FILES + 21, headerPairs: 200 } })) {
            if (part.type !== 'file') continue
            count++
            if (count > MAX_FOLDER_FILES) {
              part.file.resume()
              throw badRequest(`Too many files (max ${MAX_FOLDER_FILES})`)
            }
            let rel: string
            try {
              rel = decodeURIComponent(part.filename || '')
            } catch {
              part.file.resume()
              throw badRequest('Could not read the file path')
            }
            const segs = rel.normalize('NFC').replace(/\\/g, '/').split('/').filter((x) => x && x !== '.')
            if (segs.length === 0 || segs.includes('..')) {
              part.file.resume()
              throw badRequest(`Invalid file path: ${rel}`)
            }
            // Disk name is an index — the user-supplied path never touches the filesystem.
            const diskPath = path.join(tmpDir, String(count))
            const budget = MAX_FOLDER_BYTES - total
            const size = await streamToFile(part.file, diskPath, budget)
            if (part.file.truncated) {
              throw new AppError(413, 'PAYLOAD_TOO_LARGE', `A file is too large (max ${mbLabel(MAX_FOLDER_FILE_BYTES)})`)
            }
            if (size < 0) {
              throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Folder is too large (max ${mbLabel(MAX_FOLDER_BYTES)})`)
            }
            total += size
            entries.push(diskEntry(segs.join('/'), diskPath, size))
          }
        } catch (err) {
          if (isTooLargeError(err)) {
            throw new AppError(413, 'PAYLOAD_TOO_LARGE', `A file is too large (max ${mbLabel(MAX_FOLDER_FILE_BYTES)})`)
          }
          throw cutUploadError(err)
        }
        if (count === 0) throw badRequest('No files to upload')

        // Parity with the former JSZip round-trip: zip.file() created an entry for every parent
        // directory (createFolders), and importEntries turns explicit directories into folders.
        const dirs = new Set<string>()
        for (const e of entries) {
          const segs = e.name.split('/')
          for (let i = 1; i < segs.length; i++) dirs.add(`${segs.slice(0, i).join('/')}/`)
        }
        for (const d of dirs) entries.push(dirEntry(d))

        const stats: ImportStats = { duplicateAttachments: 0 }
        // Spooling the parts to disk is cheap; the import itself takes a heavy-job slot (docs/adr/1240-*).
        const created = await heavyJobs.run(
          user.id,
          'import-folder',
          () =>
            importEntries(
              {
                entries,
                workspaceId: id,
                parentId,
                userId: user.id,
                scope,
                role,
                // attachments sent through a connection are uploads (docs/adr/2162-*)
                agent: req.authVia === 'bearer' ? agentImportRules(id, user.id) : undefined,
                via: user.via,
              },
              stats,
            ),
          clientGoneSignal(reply.raw),
        )
        if (created.length === 0) {
          throw badRequest('No .md files to import')
        }
        await markCreatedVia(created.map((p) => p.id), user)
        return {
          pages: created.map(toPageDTO),
          duplicateAttachments: stats.duplicateAttachments,
          ...(stats.skippedAttachments ? { skippedAttachments: stats.skippedAttachments } : {}),
          ...(defaultParent ? { defaultParent } : {}),
        }
      } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
      }
    },
  )

  // One document from Markdown in a JSON body (docs/adr/2611-*): what MCP create_page calls. Unlike the
  // import below, the section is chosen here (a private page is private from its first moment), the
  // title is taken as given, and it is not a bulk job: its own limit per minute, and only a body above
  // HEAVY_DOCUMENT_BYTES takes a heavy-job slot.
  app.post(
    '/workspaces/:id/documents',
    {
      preHandler: requireUser,
      // 1,000,000 characters are up to 6 MB as JSON (every character escaped)
      bodyLimit: 6 * 1024 * 1024 + 64 * 1024,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const role = await requireMembership(id, user.id)
      const body = createDocumentSchema.parse(req.body)
      if (body.parentId && body.scope === 'private') throw badRequest('scope is only for a page at the top level; under a parent the parent\'s section is used')
      const scope: PageScope = body.scope ?? 'shared'
      const defaultParent = body.parentId ? null : await agentDefaultParent(req, id, { explicitTop: body.parentId === null, scope })
      const parentId = body.parentId ?? defaultParent?.id ?? null
      if (parentId) {
        const parent = await findVisiblePage(parentId, user.id)
        if (!parent || parent.workspaceId !== id) throw badRequest('Parent page is invalid')
      } else assertTopLevelInRange(id, user.id)
      const create = () => createMarkdownPage({ workspaceId: id, parentId, userId: user.id, scope, role, title: body.title, markdown: body.markdown ?? '', via: user.via })
      const page =
        Buffer.byteLength(body.markdown ?? '') > HEAVY_DOCUMENT_BYTES
          ? await heavyJobs.run(user.id, 'import', create, clientGoneSignal(reply.raw))
          : await create()
      await markCreatedVia([page.id], user)
      return { page: toPageDTO(page), ...(defaultParent ? { defaultParent } : {}) }
    },
  )

  // import: multipart file = a single .md or a .zip (a Notion "Markdown & CSV" export is detected
  // from its file names or requested with ?source=notion; docs/adr/0960-*)
  app.post(
    '/workspaces/:id/import',
    {
      preHandler: requireUser,
      // Hardening H5: throttle bulk zip import amplification — 20/min per authenticated member IP.
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const role = await requireMembership(id, user.id)

    const { parentId: parentQuery, source } = importQuerySchema.parse(req.query)
    let parentId: string | null = null
    // scope of imported pages: inherit the parent's when given; root imports are shared.
    let scope: PageScope = 'shared'
    // a token's top-level import goes under the agents' default place when one applies (docs/adr/2592-*)
    const defaultParent =
      parentQuery && parentQuery !== 'root' ? null : await agentDefaultParent(req, id, { explicitTop: parentQuery === 'root', scope: 'shared' })
    const parentRef = parentQuery && parentQuery !== 'root' ? parentQuery : defaultParent?.id
    if (parentRef) {
      const parent = await findVisiblePage(parentRef, user.id)
      if (!parent || parent.workspaceId !== id) {
        throw badRequest('Parent page is invalid')
      }
      parentId = parentRef
      scope = sectionOf(parent)
    }
    // a subtree-limited connection imports only under its subtree (docs/adr/1202-*)
    if (!parentId) assertTopLevelInRange(id, user.id)

    // Per-request cap overrides the global multipart fileSize (IMPORT_MAX_UPLOAD_MB).
    const mp = await req.file({ limits: { fileSize: MAX_FILE_BYTES } }).catch((err: unknown) => {
      throw cutUploadError(err)
    })
    if (!mp) throw badRequest('No files to upload')

    const filename = mp.filename || 'import'
    const mime = mp.mimetype
    const lower = filename.toLowerCase()
    const isZip =
      lower.endsWith('.zip') ||
      mime === 'application/zip' ||
      mime === 'application/x-zip-compressed'
    const isMd =
      lower.endsWith('.md') ||
      lower.endsWith('.markdown') ||
      lower.endsWith('.txt') ||
      mime === 'text/markdown' ||
      mime === 'text/plain'
    // A zip sent through a connection (MCP import_zip, an API token) is an upload: at most
    // AGENT_UPLOAD_MAX_MB, and its attachments follow the upload rules (docs/adr/2162-*).
    const viaConnection = req.authVia === 'bearer' && isZip
    const maxBytes = viaConnection ? AGENT_IMPORT_MAX_ZIP_BYTES : MAX_FILE_BYTES
    const tooLarge = () =>
      new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        viaConnection
          ? `File is too large (max ${mbLabel(maxBytes)} for a zip through a connection; AGENT_UPLOAD_MAX_MB)`
          : `File is too large (max ${mbLabel(MAX_FILE_BYTES)})`,
      )

    // The upload is spooled to a private temp file first and read into memory only inside a
    // heavy-job slot (docs/adr/1240-*): a slow or queued upload holds neither a slot nor a buffer.
    const tmpDir = path.join(env.dataDir, 'tmp', `import-${randomUUID()}`)
    await mkdir(tmpDir, { recursive: true })
    try {
      const diskPath = path.join(tmpDir, 'upload')
      let size: number
      try {
        size = await streamToFile(mp.file, diskPath, maxBytes)
      } catch (err) {
        if (isTooLargeError(err)) throw tooLarge()
        throw cutUploadError(err)
      }
      if (mp.file.truncated || size < 0) throw tooLarge()

      if (source === 'notion' && !isZip) {
        throw new AppError(415, 'UNSUPPORTED_TYPE', 'A Notion export is imported as its .zip file')
      }
      if (!isZip && !isMd) {
        throw new AppError(415, 'UNSUPPORTED_TYPE', 'Only .md or .zip files can be imported')
      }

      return await heavyJobs.run(
        user.id,
        'import',
        async () => {
          const buffer = await readFile(diskPath)
          if (isZip && source !== 'markdown') {
            let zip: JSZip
            try {
              zip = await loadZip(buffer)
            } catch {
              throw badRequest('Not a readable zip archive')
            }
            const names = Object.values(zip.files).filter((e) => !e.dir).map((e) => e.name)
            // Notion import turned off (DISABLED_FEATURES, docs/adr/2507-*): asked for → 404, detected → plain Markdown
            if (source === 'notion') assertFeatureOn('notion-import')
            if (!isFeatureDisabled('notion-import') && (source === 'notion' || looksLikeNotionExport(names))) {
              // Notion exports through a connection are refused (docs/adr/2162-*): that importer builds
              // databases and stores attachments on its own path, outside the upload rules above.
              if (viaConnection) {
                throw new AppError(
                  415,
                  'NOTION_IMPORT_IN_APP',
                  'This looks like a Notion export. Notion exports are imported in the web app (Import › Notion); ' +
                    'to import the zip as plain Markdown files instead, pass source=markdown',
                )
              }
              const locale = await requestLocale(req, user.id)
              const { pages, report } = await importNotionZip({
                buffer,
                zip,
                workspaceId: id,
                parentId,
                userId: user.id,
                scope,
                role,
                detected: source === 'notion' ? 'explicit' : 'auto',
                tableViewName: locale === 'ko' ? '표' : 'Table',
                via: user.via,
              })
              await markCreatedVia(pages.map((p) => p.id), user)
              return { pages: pages.map(toPageDTO), report, ...(defaultParent ? { defaultParent } : {}) }
            }
          }

          const stats: ImportStats = { duplicateAttachments: 0 }
          const created = isZip
            ? await importZip(
                {
                  buffer,
                  workspaceId: id,
                  parentId,
                  userId: user.id,
                  scope,
                  role,
                  agent: viaConnection ? agentImportRules(id, user.id) : undefined,
                  via: user.via,
                },
                stats,
              )
            : await importMarkdown({
                buffer,
                filename,
                workspaceId: id,
                parentId,
                userId: user.id,
                scope,
                role,
                via: user.via,
              })

          await markCreatedVia(created.map((p) => p.id), user)
          // `report` stays reserved for the Notion importer's report (its presence tells the client which
          // importer ran); the zip/folder importers only add the de-duplication count (docs/adr/1122-*).
          const placed = defaultParent ? { defaultParent } : {}
          return isZip
            ? {
                pages: created.map(toPageDTO),
                duplicateAttachments: stats.duplicateAttachments,
                ...(stats.skippedAttachments ? { skippedAttachments: stats.skippedAttachments } : {}),
                ...placed,
              }
            : { pages: created.map(toPageDTO), ...placed }
        },
        clientGoneSignal(reply.raw),
      )
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  })
}
