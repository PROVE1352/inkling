// What a comment shows of its plain text (docs/adr/2650-*): http(s) links, **bold**, `code`, fenced code
// blocks and line breaks. Nothing else is markup: a heading or a table stays as it was typed. The stored
// text is never changed; this file only reads it, and components/comments/CommentBody.tsx draws the result
// as React elements (no HTML is ever made from a comment).
//
// Every rule works inside one line and looks at each character a fixed number of times, so the cost grows
// with the length only (lib/commentMarkup.test.ts).

import type { LaterItemDTO, NotificationDTO } from '@inkling/shared'

export type CommentInline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'link'; href: string; text: string }
  | { t: 'bold'; children: CommentInline[] }

export type CommentBlock = { t: 'text'; children: CommentInline[] } | { t: 'code'; text: string }

// --- links ---------------------------------------------------------------------------------------

/** Ends an address: white space, quotes, brackets that never belong to one, code marks, and control or text-direction characters. */
const URL_STOP = /[\s<>"`\u0000-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]|\*\*/
const URL_START = /https?:\/\//gi
/** Longer than any comment. Bounds the work when a text is made of nothing but address starts. */
const URL_MAX = 4_000
const TRAILING = new Set([...'.,;:!?\'*~|。、，！？…」』》〉）】”’'])
/** Korean particles written right after an address: `https://example.com을`. */
const PARTICLE =
  /([A-Za-z0-9/)])(?:은|는|이|가|을|를|에|의|로|으로|와|과|도|에서|에서는|에는|에도|까지|부터|이랑|랑|하고|처럼|보다|만|이나|나|입니다|이에요|예요|이고|이며|인데|인지)$/

/** The address at the start of `s` (which starts with http:// or https://), or '' when there is none. */
function urlAt(s: string): string {
  const stop = s.search(URL_STOP)
  let url = stop < 0 ? s : s.slice(0, stop)
  // closing brackets count only when the address opened them: "(see https://a.b/c_(d))"
  let round = 0
  let square = 0
  for (let i = 0; i < url.length; i++) {
    const c = url[i]
    if (c === '(') round++
    else if (c === '[') square++
    else if ((c === ')' && --round < 0) || (c === ']' && --square < 0)) {
      url = url.slice(0, i)
      break
    }
  }
  let end = url.length
  while (end > 0 && TRAILING.has(url[end - 1])) end--
  url = url.slice(0, end)
  // the longest particle is four letters
  const tail = PARTICLE.exec(url.slice(-5))
  if (tail) url = url.slice(0, url.length - (tail[0].length - 1))
  return url
}

/** `url` as a link target; null for anything but a well-formed http(s) address. */
export function safeHref(url: string): string | null {
  if (!/^https?:\/\/[^/?#]/i.test(url)) return null
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.href : null
  } catch {
    return null
  }
}

function pushText(out: CommentInline[], text: string): void {
  if (!text) return
  const last = out[out.length - 1]
  if (last?.t === 'text') last.text += text
  else out.push({ t: 'text', text })
}

function pushLinked(out: CommentInline[], s: string): void {
  let from = 0
  URL_START.lastIndex = 0
  for (let m = URL_START.exec(s); m; m = URL_START.exec(s)) {
    const at = m.index
    // "xhttps://…" is a word, not an address
    if (at > 0 && /[A-Za-z0-9]/.test(s[at - 1])) continue
    const url = urlAt(s.slice(at, at + URL_MAX))
    const href = safeHref(url)
    if (!href) continue
    pushText(out, s.slice(from, at))
    out.push({ t: 'link', href, text: url })
    from = at + url.length
    URL_START.lastIndex = from
  }
  pushText(out, s.slice(from))
}

// --- one line ------------------------------------------------------------------------------------

/** Splits a line at its code spans: a run of n backticks closes at the next run of exactly n. */
function codeSpans(line: string): ({ code: string } | { text: string })[] {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }))
  // the next run of the same length, found from the right in one pass
  const next = new Array<number>(runs.length).fill(-1)
  const last = new Map<number, number>()
  for (let i = runs.length - 1; i >= 0; i--) {
    next[i] = last.get(runs[i].n) ?? -1
    last.set(runs[i].n, i)
  }
  const out: ({ code: string } | { text: string })[] = []
  let from = 0
  for (let i = 0; i < runs.length; i++) {
    const j = next[i]
    if (j < 0) continue
    const open = runs[i]
    const close = runs[j]
    let code = line.slice(open.at + open.n, close.at)
    if (!code.trim()) continue
    // `` `a` `` : the padding that lets code start or end with a backtick
    if (code.startsWith(' ') && code.endsWith(' ')) code = code.slice(1, -1)
    out.push({ text: line.slice(from, open.at) }, { code })
    from = close.at + close.n
    i = j
  }
  out.push({ text: line.slice(from) })
  return out
}

type Token = { t: 'text'; text: string } | { t: 'code'; text: string } | { t: 'stars'; text: string; open: boolean; close: boolean }

function tokens(line: string): Token[] {
  const out: Token[] = []
  for (const part of codeSpans(line)) {
    if ('code' in part) {
      out.push({ t: 'code', text: part.code })
      continue
    }
    const s = part.text
    let from = 0
    for (const m of s.matchAll(/\*{2,}/g)) {
      const at = m.index
      const end = at + m[0].length
      if (at > from) out.push({ t: 'text', text: s.slice(from, at) })
      // the character beside the marks; at the edge of this text that is a code span (not a space)
      const before = at > 0 ? s[at - 1] : out.length > 0 ? '`' : ' '
      const after = end < s.length ? s[end] : '`'
      const usable = m[0].length <= 3
      out.push({
        t: 'stars',
        text: m[0],
        // "2**3" is not a mark; right after a Korean word it is ("이것은**중요**")
        open: usable && !/[A-Za-z0-9]/.test(before) && !/\s/.test(after),
        close: usable && !/\s/.test(before),
      })
      from = end
    }
    if (from < s.length) out.push({ t: 'text', text: s.slice(from) })
  }
  // marks at the very end of the line open nothing
  const last = out[out.length - 1]
  if (last?.t === 'stars') last.open = false
  return out
}

/** One line (or any text without line breaks to honour) as inline pieces. */
export function parseCommentLine(line: string): CommentInline[] {
  // most lines have nothing to draw
  if (!/[*`]|:\/\//.test(line)) return line ? [{ t: 'text', text: line }] : []
  const list = tokens(line)
  // pair the bold marks: an opener closes at the next closer; a newer opener replaces an older one
  const partner = new Map<number, number>()
  let open = -1
  list.forEach((tk, i) => {
    if (tk.t !== 'stars') return
    if (open >= 0 && tk.close && i > open + 1) {
      partner.set(open, i)
      open = -1
    } else if (tk.open) open = i
  })
  const flat = (from: number, to: number, extra: { before: string; after: string }): CommentInline[] => {
    const out: CommentInline[] = []
    // text runs are joined before links are looked for, so an address may contain a lone mark
    let text = extra.before
    const flush = () => {
      if (text) pushLinked(out, text)
      text = ''
    }
    for (let i = from; i < to; i++) {
      const tk = list[i]
      if (tk.t === 'code') {
        flush()
        out.push(tk)
      } else text += tk.text
    }
    text += extra.after
    flush()
    return out
  }
  const out: CommentInline[] = []
  let from = 0
  for (const [a, b] of partner) {
    out.push(...flat(from, a, { before: '', after: '' }))
    // of three stars one belongs to the text inside
    const inside = { before: (list[a] as { text: string }).text.slice(2), after: (list[b] as { text: string }).text.slice(2) }
    out.push({ t: 'bold', children: flat(a + 1, b, inside) })
    from = b + 1
  }
  out.push(...flat(from, list.length, { before: '', after: '' }))
  return out
}

// --- the whole comment ---------------------------------------------------------------------------

const FENCE = /^ {0,3}```+[^`]*$/
const FENCE_END = /^ {0,3}```+[ \t]*$/

export function parseComment(body: string): CommentBlock[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  // the next closing fence at or after each line, from the bottom up
  const closing = new Array<number>(lines.length + 1).fill(-1)
  for (let i = lines.length - 1; i >= 0; i--) closing[i] = FENCE_END.test(lines[i]) ? i : closing[i + 1]
  const out: CommentBlock[] = []
  let para: CommentInline[] | null = null
  for (let i = 0; i < lines.length; i++) {
    const end = FENCE.test(lines[i]) ? closing[i + 1] : -1
    const code = end > 0 ? lines.slice(i + 1, end).join('\n') : ''
    if (code.trim()) {
      out.push({ t: 'code', text: code })
      para = null
      i = end
      continue
    }
    if (!para) {
      para = []
      out.push({ t: 'text', children: para })
    } else pushText(para, '\n')
    for (const piece of parseCommentLine(lines[i])) {
      if (piece.t === 'text') pushText(para, piece.text)
      else para.push(piece)
    }
  }
  // empty lines around a code block are its margin
  out.forEach((b, i) => {
    if (b.t === 'code') return
    const first = b.children[0]
    if (i > 0 && first?.t === 'text') first.text = first.text.slice(countNewlines(first.text, 1))
    const last = b.children[b.children.length - 1]
    if (i < out.length - 1 && last?.t === 'text') last.text = last.text.slice(0, last.text.length - countNewlines(last.text, -1))
    b.children = b.children.filter((c) => c.t !== 'text' || c.text !== '')
  })
  return out.filter((b) => b.t === 'code' || b.children.length > 0)
}

/** Line breaks at the start (dir 1) or the end (dir -1) of `s`. */
function countNewlines(s: string, dir: 1 | -1): number {
  let n = 0
  while (n < s.length && s[dir > 0 ? n : s.length - 1 - n] === '\n') n++
  return n
}

const plain = (pieces: CommentInline[]): string => pieces.map((p) => (p.t === 'bold' ? plain(p.children) : p.text)).join('')

/**
 * A comment on one line without its marks, for previews (the bell, the Threads view, the badge, Later).
 * Previews from the server are cut at 200 characters with "…": a mark whose partner was cut off goes too.
 */
export function commentPreview(body: string): string {
  let s = parseComment(body)
    .map((b) => (b.t === 'code' ? b.text : plain(b.children)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!body.endsWith('…') || !s.endsWith('…')) return s
  let end = s.length - 1
  while (end > 0 && (s[end - 1] === '*' || s[end - 1] === '`')) end--
  s = s.slice(0, end) + '…'
  s = s.replace(/(^|[^A-Za-z0-9*])\*\*(?=[^\s*][^*]*$)/, '$1')
  return (s.match(/`+/g) ?? []).length === 1 ? s.replace(/`+/, '') : s
}

/** Notifications whose excerpt is a comment. */
export const COMMENT_TYPES: ReadonlySet<NotificationDTO['type']> = new Set(['comment', 'comment_reply', 'comment_mention', 'agent_question', 'question_answer'])

/** The preview of a Later item: a comment without its marks, anything else as it is. */
export function laterPreview(item: Pick<LaterItemDTO, 'kind' | 'preview' | 'notificationType'>): string | null {
  if (!item.preview) return null
  const comment = item.kind === 'thread' || (!!item.notificationType && COMMENT_TYPES.has(item.notificationType as NotificationDTO['type']))
  return comment ? commentPreview(item.preview) : item.preview
}
