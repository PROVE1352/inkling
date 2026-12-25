import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { stripFrontmatter } from '../md/convert'
import { droppedNotation } from '../md/notation'
import type { DroppedToken } from '../md/notation'
import { cleanText } from './trust'

/**
 * What a write tool says about `inkling:` lines that did not become what they were meant to be
 * (docs/adr/2794-*): the write itself went through, so an agent told only "done" would report a chart
 * that is not on the page. Nothing is said when every line was taken.
 */

const MAX_SHOWN = 10
const WHY_MAX = 300

const short = (s: string, max: number) => {
  const c = cleanText(s)
  return c.length > max ? `${c.slice(0, max - 1)}…` : c
}

function lineText(where: string, d: DroppedToken): string {
  const what = d.why
    ? `dropped: ${short(d.why, WHY_MAX)}`
    : `kept without ${d.ignored!.slice(0, 5).map((k) => short(k, 40)).join(', ')}${d.ignored!.length > 5 ? ` and ${d.ignored!.length - 5} more` : ''} (not a property of it, or not a value it takes)`
  return `- ${where}line ${d.line}, ${short(d.type, 40)}: ${what}`
}

/** The Markdown a write tool was given: its own, one per edit, or one per file. */
function bodies(args: unknown): { where: string; markdown: string }[] {
  const a = (args ?? {}) as { markdown?: unknown; mode?: unknown; edits?: unknown; files?: unknown }
  const out: { where: string; markdown: string }[] = []
  const add = (where: string, x: { markdown?: unknown; mode?: unknown }) => {
    if (typeof x.markdown === 'string' && x.mode !== 'delete' && x.markdown.includes('inkling:')) out.push({ where, markdown: x.markdown })
  }
  add('', a)
  if (Array.isArray(a.edits)) a.edits.forEach((e, i) => add(`edit ${i + 1}, `, (e ?? {}) as object))
  if (Array.isArray(a.files)) for (const f of a.files as { path?: unknown; markdown?: unknown }[]) add(`${short(String(f?.path ?? ''), 120)}, `, f ?? {})
  return out
}

/** `r` with the note: a `dropped` key when the answer is one JSON object (it stays one), else a text block of its own. */
export function withDroppedLines(r: CallToolResult, args: unknown): CallToolResult {
  const note = droppedLinesNote(args)
  if (!note) return r
  const only = r.content.length === 1 ? r.content[0] : null
  if (only?.type === 'text' && only.text.startsWith('{')) {
    try {
      return { ...r, content: [{ ...only, text: JSON.stringify({ ...(JSON.parse(only.text) as object), dropped: note }) }] }
    } catch {
      // text that only looks like JSON
    }
  }
  return { ...r, content: [...r.content, { type: 'text', text: note }] }
}

/** The note for a finished write, or null. Never throws: the write is done, and an error here would read as a failed one. */
export function droppedLinesNote(args: unknown): string | null {
  try {
    return noteOf(args)
  } catch (err) {
    console.error('[inkling] MCP: looking for dropped lines failed', err)
    return null
  }
}

function noteOf(args: unknown): string | null {
  const all: string[] = []
  for (const b of bodies(args)) {
    const body = stripFrontmatter(b.markdown)
    const skipped = b.markdown.split('\n').length - body.split('\n').length
    for (const d of droppedNotation(body)) all.push(lineText(b.where, { ...d, line: d.line + skipped }))
  }
  if (!all.length) return null
  const more = all.length > MAX_SHOWN ? `\n- and ${all.length - MAX_SHOWN} more` : ''
  return `Not everything was taken: ${all.length} \`inkling:\` line${all.length === 1 ? '' : 's'} of your Markdown (the rest was).\n${all.slice(0, MAX_SHOWN).join('\n')}${more}\nTo add what is missing, write the corrected line again.`
}
