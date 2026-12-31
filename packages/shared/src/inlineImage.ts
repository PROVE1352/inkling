// The picture inside a table cell (docs/adr/2953-*), shared by the web editor and the server's BlockNote
// schema like math.ts: same name, props and defaults on both sides.
//
// A cell holds inline content only, so the image block cannot stand in it. This is an inline atom with
// the address and the name of a picture. The rules for addresses are here too, so that the editor, the
// server's HTML and every import agree on which ones are pictures.
import { parseHttpUrl } from './embeds'

export const INLINE_IMAGE_TYPE = 'inlineImage' as const

export const inlineImageConfig = {
  type: INLINE_IMAGE_TYPE,
  propSchema: {
    /** `/files/<id>` or an http(s) address, as in an image block */
    url: { default: '' },
    /** file name or alt text */
    name: { default: '' },
  },
  content: 'none',
} as const

const OWN_FILE = /^\/files\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** what routes/public.ts makes of an own file */
const PUBLIC_FILE = /^\/api\/public\/[\w-]+\/(?:[\w-]+\/)*f\/[0-9a-f-]{36}$/i
const MAX_URL = 2048
const MAX_NAME = 300

/** Markdown keeps the backslashes of `a\_b.png`; an address and a name have none. */
const unescaped = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1')

/**
 * An address that may be stored: http(s), or a path, which an import still has to look up
 * (`assets/a.png`). Null for `javascript:`, `data:`, `//host` and anything else.
 */
export function inlineImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // a browser drops control characters from an address: `java\nscript:` is `javascript:`
  const url = unescaped(raw.replace(/[\u0000-\u001f\u007f]/g, '').trim())
  if (!url || url.length > MAX_URL || url.startsWith('//') || url.includes('\\')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return parseHttpUrl(url.replace(/ /g, '%20')) ? url : null
  return url
}

/** The address to load, or null when there is nothing a browser should ask for (a path nobody resolved). */
export function inlineImageSrc(raw: unknown): string | null {
  const url = inlineImageUrl(raw)
  if (!url) return null
  return /^https?:/i.test(url) || OWN_FILE.test(url) || PUBLIC_FILE.test(url) ? url : null
}

export function inlineImageName(raw: unknown): string {
  return typeof raw === 'string' ? unescaped(raw.replace(/[\u0000-\u001f\u007f]+/g, ' ')).trim().slice(0, MAX_NAME) : ''
}

/** The parts of a DOM element read here (the shared package has no DOM types). */
export interface ImageElement {
  getAttribute(name: string): string | null
  closest(selector: string): unknown
}
interface LineNode {
  nodeType: number
  nodeName: string
  textContent: string | null
}

/** Blocks inside a list item or a quote: their text is not on the image's line. */
const NOT_THE_LINE = /^(?:P|DIV|UL|OL|DL|TABLE|PRE|FIGURE|BLOCKQUOTE|DETAILS|H[1-6])$/

function standsInText(el: ImageElement): boolean {
  const line = el.closest('p, h1, h2, h3, h4, h5, h6, li, blockquote') as { childNodes: ArrayLike<LineNode> } | null
  return !!line && Array.from(line.childNodes).some((n) => (n.nodeType === 3 || n.nodeType === 1) && !NOT_THE_LINE.test(n.nodeName) && !!n.textContent?.trim())
}

/**
 * The props when an `<img>` of pasted or imported HTML is one inside a line, else null (it is then an
 * image block, as before). Inside a line means: in a table cell; or an own file in the middle of a text,
 * which the parser used to drop: a picture moved out of a cell into a paragraph comes back this way.
 * `anyPath`: also paths that still have to be looked up (imports), not only addresses that load.
 */
export function inlineImageOfElement(el: ImageElement, anyPath = false): { url: string; name: string } | null {
  if (el.closest('figure')) return null
  const raw = el.getAttribute('src')
  const url = anyPath ? inlineImageUrl(raw) : inlineImageSrc(raw) && inlineImageUrl(raw)
  if (!url || !(el.closest('td, th') || (OWN_FILE.test(url) && standsInText(el)))) return null
  return { url, name: inlineImageName(el.getAttribute('alt')) }
}

type NodeLike = { extend(config: Record<string, unknown>): unknown }

/**
 * An inline content spec that also reads `<img>` (above). BlockNote's own `parse` option comes after the
 * image block's rule for every `<img>`, which finds no place in a cell and drops it; a rule with a higher
 * priority is asked first.
 */
export function readsInlineImages<S>(spec: S, anyPath = false): S {
  const impl = (spec as { implementation: { node: NodeLike } }).implementation
  impl.node = impl.node.extend({
    parseHTML: () => [
      { tag: `[data-inline-content-type="${INLINE_IMAGE_TYPE}"]`, priority: 60 },
      { tag: 'img', priority: 60, getAttrs: (el: ImageElement) => inlineImageOfElement(el, anyPath) ?? false },
    ],
  }) as NodeLike
  return spec
}
