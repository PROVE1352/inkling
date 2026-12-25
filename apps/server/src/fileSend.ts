import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { env } from './env'
import { notFound } from './errors'
import { ifNoneMatch } from './httpCache'

/**
 * Sends the bytes of an uploaded file (docs/adr/2800-*): GET /files/:id and the two file routes of public
 * links. It checks nothing about who asks. Every caller has finished its permission checks for THIS request
 * before it calls, whatever headers the request carries: a 304 and a 206 are answers about a file the caller
 * may read, so a range or a validator can never be a way around the checks.
 */

// Safe raster images that may render inline (cannot run scripts). SVG is an active (scriptable) type, so
// it is not here; everything else downloads as an attachment.
export const SAFE_INLINE_MIME: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
])

/**
 * Signed-in file answers: the browser may keep the bytes but has to ask before every use, so a file whose
 * page was made private, deleted or unshared is gone with the next look at it, and another account on the
 * same browser never gets the last one's copy.
 */
export const PRIVATE_FILE_CACHE = 'private, no-cache'

export function uploadPath(id: string): string {
  return path.join(env.dataDir, 'uploads', id)
}

export type ByteRange = { start: number; end: number }

/**
 * One byte range of a `Range` header, both ends inclusive. `null`: send the whole file (no header, another
 * unit, several ranges, or something that is not a range; RFC 9110 lets a server ignore those).
 * 'unsatisfiable': a well-formed range that starts past the end (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  const m = /^bytes=[ \t]*(\d*)-(\d*)[ \t]*$/i.exec(header ?? '')
  if (!m || (!m[1] && !m[2])) return null
  if (!m[1]) {
    // the last n bytes
    const n = Number(m[2])
    if (n === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  if (m[2] && Number(m[2]) < start) return null
  if (start >= size) return 'unsatisfiable'
  return { start, end: m[2] ? Math.min(Number(m[2]), size - 1) : size - 1 }
}

export async function sendStoredFile(
  req: FastifyRequest,
  reply: FastifyReply,
  file: { id: string; mime: string; name: string },
  cacheControl: string,
): Promise<FastifyReply> {
  const filePath = uploadPath(file.id)
  // the size on disk, not the row's: Content-Length and the ranges must match what is streamed
  const size = await stat(filePath).then((s) => (s.isFile() ? s.size : -1), () => -1)
  if (size < 0) throw notFound()

  // An upload is never rewritten under its id, so the id is a strong validator
  const etag = `"${file.id}"`
  reply.header('X-Content-Type-Options', 'nosniff')
  // Active render types (svg/text/pdf etc.) are never inline: nosniff + CSP
  // (default-src none; sandbox) + attachment neutralize them even if a browser renders them.
  reply.header('Content-Security-Policy', "default-src 'none'; sandbox")
  reply.header('Cache-Control', cacheControl)
  reply.header('ETag', etag)
  if (ifNoneMatch(req.headers['if-none-match'], etag)) return reply.code(304).send()

  reply.header('Accept-Ranges', 'bytes')
  const ifRange = req.headers['if-range']
  const range =
    req.method === 'GET' && (ifRange === undefined || ifRange === etag) ? parseRange(req.headers.range, size) : null
  if (range === 'unsatisfiable') {
    return reply.code(416).header('Content-Range', `bytes */${size}`).header('Cache-Control', 'no-store').removeHeader('ETag').send()
  }

  const inline = SAFE_INLINE_MIME.has(file.mime)
  reply.header('Content-Type', file.mime)
  reply.header(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
  )
  if (range) {
    reply.code(206)
    reply.header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    reply.header('Content-Length', range.end - range.start + 1)
    return reply.send(createReadStream(filePath, range))
  }
  reply.header('Content-Length', size)
  // HEAD: no file is opened. An empty stream, because Fastify answers Content-Length: 0 for no body at all
  return reply.send(req.method === 'HEAD' ? Readable.from([]) : createReadStream(filePath))
}
