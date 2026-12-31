/** Application error carrying the error code/status of the API contract (docs/API.md). */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    /** Retry-After (seconds) for 429 responses */
    public readonly retryAfter?: number,
    /** Extra fields merged into the `error` object of the response (e.g. a list to act on). */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code)
    this.name = 'AppError'
  }
}

export const unauthorized = (message = 'Sign-in required') =>
  new AppError(401, 'UNAUTHORIZED', message)

export const forbidden = (message = 'Permission denied') =>
  new AppError(403, 'FORBIDDEN', message)

export const notFound = (code = 'NOT_FOUND', message = 'Not found') =>
  new AppError(404, code, message)

export const badRequest = (message = 'Invalid request') =>
  new AppError(400, 'VALIDATION', message)

export const conflict = (code: string, message?: string) =>
  new AppError(409, code, message)

/** A drizzle DrizzleQueryError (0.45): the failed SQL text, its bound values and the driver's error. */
type QueryError = Error & { query: string; params: unknown[]; cause?: unknown }

function isQueryError(err: unknown): err is QueryError {
  return (
    err instanceof Error &&
    typeof (err as Partial<QueryError>).query === 'string' &&
    Array.isArray((err as Partial<QueryError>).params)
  )
}

function paramText(p: unknown): string {
  try {
    if (typeof p === 'string') return p
    if (p instanceof Date) return p.toISOString()
    if (p === null || p === undefined || typeof p === 'number' || typeof p === 'boolean' || typeof p === 'bigint') return String(p)
    if (Buffer.isBuffer(p)) return ''
    return JSON.stringify(p) ?? ''
  } catch {
    return ''
  }
}

/**
 * The form of an error to log (0.25.4 security fix F-4). drizzle wraps every failed query in a
 * DrizzleQueryError whose message, stack and `params` field carry the query's bound values: emails,
 * page text, webhook URLs stored unsealed without APP_SECRET_KEY, tokens. For such an error this
 * returns a new Error with the SQL text (placeholders only), the Postgres error code and its message
 * with any bound value cut out (an input-syntax error quotes the value, or part of a JSON one), and the original stack
 * frames. `detail` and `where` of the Postgres error (a unique violation's key value) are left out.
 * Any other value is returned as it is.
 */
export function logSafeError(err: unknown): unknown {
  if (!isQueryError(err)) return err
  const values = err.params.map(paramText).filter((v) => v.length >= 4)
  const scrub = (s: string) => values.reduce((acc, v) => acc.split(v).join('***'), s)
  const cause = (err.cause ?? null) as { code?: unknown; message?: unknown; constraint_name?: unknown; table_name?: unknown; column_name?: unknown } | null
  const code = typeof cause?.code === 'string' ? cause.code : undefined
  // class 22, a value that does not fit: Postgres quotes it, also when it came out of a JSON parameter and is none of `values`
  const said = scrub(String(cause?.message ?? ''))
  const causeText = cause ? `${code ?? ''} ${code?.startsWith('22') ? said.replace(/"[\s\S]*"/, '"***"') : said}`.trim() : ''
  const safe = new Error(`Failed query: ${err.query}${causeText ? `\ncause: ${causeText}` : ''}`) as Error & Record<string, unknown>
  safe.name = 'DrizzleQueryError'
  const frames = (err.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l))
  safe.stack = [`${safe.name}: ${safe.message}`, ...frames].join('\n')
  if (code) safe.code = code
  for (const k of ['constraint_name', 'table_name', 'column_name'] as const) {
    if (typeof cause?.[k] === 'string') safe[k] = cause[k]
  }
  return safe
}

/** The SQLSTATE of a failed query comes first: these texts are cut, and the query is long. */
const withCode = (err: unknown, text: string): string => {
  const code = isQueryError(err) ? (err.cause as { code?: unknown } | undefined)?.code : undefined
  return typeof code === 'string' ? `${code} ${text}` : text
}

/** `String(err)` for a log line or a stored error: a line built from text has no error left for installLogSafeConsole to clean. */
export const errorText = (err: unknown): string => withCode(err, String(logSafeError(err)))

/** The message alone, as safe. */
export function errorMessage(err: unknown): string {
  const safe = logSafeError(err)
  return withCode(err, safe instanceof Error ? safe.message : String(safe))
}

/**
 * console.error / console.warn with every failed-query error made log-safe (logSafeError): background
 * jobs log their errors with console (about a hundred places), so the server installs this once at
 * start instead of wrapping each call (0.25.4 security fix F-4). Other arguments pass through as they are.
 */
export function installLogSafeConsole(target: Pick<Console, 'error' | 'warn'> = console): void {
  for (const k of ['error', 'warn'] as const) {
    const orig = target[k].bind(target)
    target[k] = (...args: unknown[]) => orig(...args.map(logSafeError))
  }
}

/** Seconds to wait before trying again after a lock timeout; the wait itself was already lock_timeout (10 s) long. */
const LOCK_BUSY_RETRY_SEC = 5

/**
 * A statement that waited lock_timeout for a lock (SQLSTATE 55P03: the page-tree or member lock of one
 * workspace, held by a long move, import or delete), or that Postgres picked as the victim of a deadlock
 * more often than writeTx tries (40P01), as an answer a client can act on: 503 with Retry-After. Nothing
 * was written, so sending the request again is safe. null for any other error.
 */
export function lockTimeoutError(err: unknown): AppError | null {
  // drizzle wraps the Postgres error (DrizzleQueryError.cause); raw postgres.js errors carry the code themselves
  for (let e: unknown = err, i = 0; e && i < 4; e = (e as { cause?: unknown }).cause, i++) {
    const code = (e as { code?: unknown }).code
    if (code === '55P03' || code === '40P01') {
      return new AppError(503, 'WORKSPACE_BUSY', 'Another large change is running in this workspace; nothing was changed. Try again in a few seconds.', LOCK_BUSY_RETRY_SEC)
    }
  }
  return null
}
