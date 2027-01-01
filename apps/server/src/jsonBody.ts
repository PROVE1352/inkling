import type { FastifyInstance } from 'fastify'
import { wellFormedJson } from './wellFormed'

/**
 * JSON bodies of the app (POST /mcp has its own parser with the same care, mcpBody.ts). Two things differ from Fastify's: an empty body is
 * `undefined` (logout, a new invite code, putting a snapshot back; the web app always says that it sends JSON), and half of a surrogate pair is
 * U+FFFD before any route sees it. jsonb refuses such a half, so a cell, the name of a property, a filter or a line of the audit log was
 * answered with 500; and what is compared with the stored text is then written the way it is stored.
 */
export function registerJsonBody(app: FastifyInstance): void {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = body as string
    if (!raw || raw.trim() === '') return done(null, undefined)
    try {
      done(null, JSON.parse(wellFormedJson(raw)))
    } catch (err) {
      ;(err as { statusCode?: number }).statusCode = 400
      done(err as Error, undefined)
    }
  })
}
