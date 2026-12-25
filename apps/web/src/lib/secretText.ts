// Text that looks like keys or passwords, so that pasting it can offer to hide the page from AI connections
// (docs/adr/2767-*). Only yes or no leaves this file: nothing of the text is kept, sent or logged.

const ASSIGNMENT = /^\s*(?:export\s+)?[A-Z][A-Z0-9_]{2,}\s*=\s*\S/
const KEYS = [
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{20,}/,
  /\bsk_live_[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{36}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{35}/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\bink_pat_[A-Za-z0-9_-]{16,}/,
]

/** Two or more KEY=value lines, or a known kind of key. */
export function looksSecret(text: string): boolean {
  if (!text) return false
  const head = text.slice(0, 200_000)
  let lines = 0
  for (const line of head.split('\n')) if (ASSIGNMENT.test(line) && ++lines >= 2) return true
  return KEYS.some((re) => re.test(head))
}

/** .env, .env.local, prod.env */
export const isEnvFile = (name: string): boolean => /(?:^|[/\\])\.env(?:\.[\w-]+)*$|\.env$/i.test(name.trim())
