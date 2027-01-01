// MCP over stdio → Inkling's HTTP /mcp, for run.sh. One JSON-RPC message per line, no dependencies.
// /mcp is stateless and answers a POST with plain JSON (never SSE, no session id): see mcp.ts.
//
//   INKLING_MCP_URL  e.g. http://127.0.0.1:3000/mcp
//   INKLING_TOKEN    agent connection token (ink_agt_…)
//   STOP_PIDS        processes to end together with this one (optional)
import { createInterface } from 'node:readline'

const { INKLING_MCP_URL: url, INKLING_TOKEN: token, STOP_PIDS = '' } = process.env
if (!url || !token) {
  console.error('[glama] INKLING_MCP_URL and INKLING_TOKEN are required')
  process.exit(1)
}

/** Time the calls in progress get once stdin is closed. */
const DRAIN_MS = 5_000
let protocolVersion = null // what initialize agreed on; sent with every later request

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')

/** An error answer for every request in the message; notifications get none. */
function fail(msg, code, message) {
  for (const m of [msg].flat()) {
    if (m?.method !== undefined && m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code, message } })
  }
}

async function relay(line) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream', // the MCP SDK requires both
        ...(protocolVersion ? { 'mcp-protocol-version': protocolVersion } : {}),
      },
      body: line,
    })
    const text = await res.text()
    if (res.ok && !text) return // 202: a notification was taken
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      // not JSON: reported below
    }
    const answers = [body].flat()
    if (!answers.every((a) => a?.jsonrpc === '2.0')) {
      const why = body?.error?.message ?? body?.error_description ?? 'unexpected answer'
      return fail(msg, -32603, `HTTP ${res.status}: ${why}`)
    }
    // An error the server could not tie to a request (id null) belongs to this one.
    if (!Array.isArray(body) && body.error && body.id == null) return fail(msg, body.error.code, body.error.message)
    if (msg?.method === 'initialize') protocolVersion = body.result?.protocolVersion ?? null
    send(body)
  } catch (err) {
    console.error(`[glama] ${err.cause?.code ?? err.message}`)
    fail(msg, -32603, 'The Inkling server did not answer')
  }
}

const running = new Set()
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  if (!line.trim()) return
  const call = relay(line).finally(() => running.delete(call))
  running.add(call)
})

function stop() {
  for (const pid of STOP_PIDS.split(' ').filter(Boolean)) {
    try {
      process.kill(Number(pid), 'SIGTERM')
    } catch {
      // already gone
    }
  }
  process.exit(0)
}
input.on('close', async () => {
  await Promise.race([Promise.allSettled(running), new Promise((r) => setTimeout(r, DRAIN_MS))])
  process.stdout.write('', stop) // after the last answer went out
})
process.stdout.on('error', stop) // the reader is gone
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
