import type { AiHeading, AiRule } from '@inkling/shared'
import { aiRulesFor } from './aiRules'
import { isAiRequest } from './aiScope'
import type { db } from './db/index'
import { AppError } from './errors'
import { markdownToBlocks, stripFrontmatter } from './md/convert'
import type { AnyBlock } from './md/convert'

/**
 * What AI connections may add where a person allowed only adding, in a set form (docs/adr/2762-*):
 *
 *   dated     each addition starts with a heading that names a date (2026-12-25); a new page has it in its title
 *   list      list items only (bulleted, numbered, checkboxes)
 *   template  exactly the headings of the chosen template, in order, with anything under them
 *
 * Checked on the parsed blocks that would be written, not on the Markdown text, before anything is
 * written. A refusal says what is missing; it names nothing but the format.
 */

const LIST = new Set(['bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem'])
// 2026-12-25, 2026.12.25, 2026/12/25, 2026년 12월 25일
const DATE = /(?<!\d)(\d{4})\s*(?:[-./]|년)\s*(\d{1,2})\s*(?:[-./]|월)\s*(\d{1,2})(?!\d)/

/** Does the text name a day that exists? */
export function namesDate(text: string): boolean {
  const m = DATE.exec(text)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
}

function plain(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((c) => {
      const x = c as { text?: unknown; content?: unknown; props?: { title?: unknown } }
      return typeof x.text === 'string' ? x.text : plain(x.content) || (typeof x.props?.title === 'string' ? x.props.title : '')
    })
    .join('')
}

const isBlank = (b: AnyBlock) => b.type === 'paragraph' && !plain(b.content).trim() && !(b.children as AnyBlock[] | undefined)?.length
const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Headings at the top level of a document, with their level and text. */
export function headingsOf(blocks: AnyBlock[]): AiHeading[] {
  return blocks
    .filter((b) => b.type === 'heading')
    .map((b) => ({ level: Number((b.props as { level?: unknown } | undefined)?.level ?? 1), text: clean(plain(b.content)) }))
    .filter((h) => h.text)
}

/** A heading below the top level, such as one inside a list item: it would not count among the headings, and show like one. */
function nestedHeading(blocks: AnyBlock[], top = true): boolean {
  return blocks.some((b) => (!top && b.type === 'heading') || nestedHeading((b.children as AnyBlock[] | undefined) ?? [], false))
}

function onlyLists(blocks: AnyBlock[]): boolean {
  return blocks.every((b) => LIST.has(b.type as string) && onlyLists((b.children as AnyBlock[] | undefined) ?? []))
}

function wrong(what: string, rule: AiRule): AppError {
  return new AppError(400, 'AI_FORMAT', `Not written: ${what}`, undefined, { aiFormat: rule.format })
}

/**
 * Throws 400 AI_FORMAT unless `blocks` (an addition to a page, or with `title` a new page) follow the
 * rule's format. Rules other than 'append' have none.
 */
export function assertAiFormat(rule: AiRule, blocks: AnyBlock[], title?: string): void {
  if (rule.level !== 'append' || rule.format === 'free') return
  const body = blocks.filter((b) => !isBlank(b))
  switch (rule.format) {
    case 'dated': {
      if (title !== undefined) {
        if (namesDate(title)) return
        throw wrong('new pages here need a date in the title, for example "2026-12-25 Stand-up"', rule)
      }
      const first = body[0]
      if (first?.type === 'heading' && namesDate(plain(first.content))) return
      throw wrong('text added here must start with a heading that names the date, for example "## 2026-12-25"', rule)
    }
    case 'list':
      if (onlyLists(body) && (body.length || title !== undefined)) return
      throw wrong('only list items may be added here ("- item", "1. item" or "- [ ] task"), nothing before, between or after them', rule)
    case 'template': {
      if (nestedHeading(body)) throw wrong('a heading inside another block is not in the structure set here', rule)
      const want = rule.headings ?? []
      const same = JSON.stringify(headingsOf(body).map((h) => [h.level, h.text])) === JSON.stringify(want.map((h) => [h.level, clean(h.text)]))
      // text above the first heading is not in the template's structure
      if (want.length && same && body[0]?.type === 'heading') return
      const shape = want.map((h) => `${'#'.repeat(Math.min(6, Math.max(1, h.level)))} ${clean(h.text)}`).join(' / ')
      throw wrong(`what is added here must have exactly these headings in this order, starting with the first: ${shape || '(the template has no headings, so nothing can be added)'}`, rule)
    }
  }
}

/** assertAiFormat for Markdown as an agent sends it. */
export async function assertAiFormatMarkdown(rule: AiRule, markdown: string, title?: string): Promise<void> {
  if (rule.level !== 'append' || rule.format === 'free') return
  assertAiFormat(rule, await markdownToBlocks(stripFrontmatter(markdown), () => null), title)
}

/**
 * An addition by an AI connection under `parentId` (a new page, a new row): the parent's rule may set its
 * form. Placement itself is checked by assertPlacement (`append`). No-op for people.
 */
export async function assertAiAddition(
  exec: Pick<typeof db, 'execute'>,
  parentId: string | null,
  page: { title: string; blocks?: AnyBlock[] },
): Promise<void> {
  if (!parentId || !isAiRequest()) return
  const rule = (await aiRulesFor(exec, [parentId]))?.get(parentId)
  if (rule) assertAiFormat(rule, page.blocks ?? [], page.title)
}
