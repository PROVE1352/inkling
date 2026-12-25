import pkg from '../../package.json'
import { CliError, EXIT } from './errors'

export const VERSION = pkg.version
const USER_AGENT = `inklingctl/${VERSION}`

/** Nothing reached the server: the call certainly did not run. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])

/**
 * One request to the server a credential belongs to. Redirects are never followed: a redirect would
 * carry the credential to an address the person did not name.
 */
export async function request(
  server: string,
  pathname: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<Response> {
  let res: Response
  try {
    res = await fetch(server + pathname, {
      method: init.method ?? 'GET',
      headers: { 'User-Agent': USER_AGENT, ...init.headers },
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(init.timeoutMs ?? 120_000),
    })
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } }
    const code = e.cause?.code ?? ''
    const why = e.name === 'TimeoutError' ? 'no answer in time' : (e.cause?.message || code || e.message)
    throw new CliError(EXIT.NETWORK, `cannot reach ${server}: ${why}`, code || undefined, !NOT_SENT.has(code))
  }
  if (res.status >= 300 && res.status < 400) {
    const to = res.headers.get('location')
    let where = ''
    try {
      where = to ? ` to ${new URL(to, server).origin}` : ''
    } catch {
      // not an address worth naming
    }
    throw new CliError(EXIT.NETWORK, `${server} redirects${where}; redirects are not followed with a credential. If that is the right address, log in with --server`)
  }
  return res
}

/** Seconds to wait after a 429, from Retry-After, within reason. */
export function retryAfter(res: Response): number {
  const n = Number(res.headers.get('retry-after'))
  return Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), 120) : 15
}
