/**
 * Exit codes of the AI commands (docs/adr/2622-*). An agent can branch on them without reading text.
 */
export const EXIT = {
  OK: 0,
  FAILED: 1,
  /** wrong arguments, or a value the server cannot take */
  USAGE: 2,
  /** no connection, or it ended (revoked, expired) */
  AUTH: 3,
  /** not allowed: a lock, a review rule, the connection's range, read-only */
  DENIED: 4,
  /** it changed since it was read; nothing was written */
  CONFLICT: 5,
  /** a rate, size or storage limit */
  LIMIT: 6,
  NOT_FOUND: 7,
  /** the server could not be reached or answered with a server error */
  NETWORK: 8,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

export class CliError extends Error {
  constructor(
    public readonly exit: ExitCode,
    message: string,
    /** The server's error code (`PAGE_LOCKED`), when it named one. */
    public readonly code?: string,
    /** A write whose answer never came: it may or may not have been done. */
    public readonly uncertain = false,
    /** `_meta` of a refused tool call. */
    public readonly meta?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'CliError'
  }
}

/** Wrong arguments or input, found here before anything was sent. */
export const usage = (message: string) => new CliError(EXIT.USAGE, message, 'USAGE')

const BY_CODE: [RegExp, ExitCode][] = [
  [/^(?:PAGE_LOCKED|PAGE_ACCESS|OUT_OF_RANGE|FORBIDDEN|CONNECTION_SUGGEST_ONLY|AGENT_UPLOADS_OFF|AGENT_INK_OFF|FEATURE_DISABLED|CONSENT_REQUIRED|SECTION_CLAIMED|ROW_CLAIMED|ROW_WAITS|AGENT_BLOCKED|TWO_FACTOR_REQUIRED|READ_ONLY\w*)$/, EXIT.DENIED],
  [/^(?:\w+_CONFLICT|CONFLICT|ROWS_KEY_USED)$/, EXIT.CONFLICT],
  [/^(?:RATE_LIMITED|PAYLOAD_TOO_LARGE|INSTANCE_FULL|HEAVY_JOBS\w*|LIMIT_\w+|ROW_HISTORY_BEHIND)$/, EXIT.LIMIT],
  [/^(?:\w+_NOT_FOUND|NOT_FOUND)$/, EXIT.NOT_FOUND],
  [/^(?:VALIDATION|BAD_REQUEST|SECTION_AMBIGUOUS|NOT_A_\w+)$/, EXIT.USAGE],
  [/^UNAUTHORIZED$/, EXIT.AUTH],
]

/**
 * What a refused tool call means, from its text (MCP carries no status). The server puts its code in
 * parentheses after the message; a few refusals have none and are known by their first words.
 */
export function classifyToolError(text: string): { exit: ExitCode; code?: string } {
  if (/^Conflict: /.test(text)) return { exit: EXIT.CONFLICT, code: 'SECTION_CONFLICT' }
  if (/^Error: Version conflict/.test(text)) return { exit: EXIT.CONFLICT, code: 'ROW_VERSION_CONFLICT' }
  for (const m of text.matchAll(/\(([A-Z][A-Z0-9_]{3,})[);]/g)) {
    for (const [re, exit] of BY_CODE) if (re.test(m[1])) return { exit, code: m[1] }
  }
  if (/^Error: this connection is read-only/.test(text)) return { exit: EXIT.DENIED, code: 'READ_ONLY' }
  if (/agents? (?:are|is) (?:blocked|not allowed)/i.test(text)) return { exit: EXIT.DENIED }
  if (/\bnot found or not visible\b|^Error: no page you can see|^Error: no workspace/i.test(text)) return { exit: EXIT.NOT_FOUND }
  if (/access token is no longer valid/.test(text)) return { exit: EXIT.AUTH }
  if (/rate limited|too large|takes at most/i.test(text)) return { exit: EXIT.LIMIT }
  if (
    /-32602|workspaceId is required|Input validation error|Invalid arguments|^Error: expected |is required for mode|Nothing was written\.\s*$|Unknown field|expects (?:a|an|one|true|YYYY)|^Error: pass |is empty|^Error: Not uploaded: /i.test(text)
  ) {
    return { exit: EXIT.USAGE }
  }
  return { exit: EXIT.FAILED }
}
