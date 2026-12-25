// What a public page (/s/…) does with three blocks of the server's HTML (docs/adr/2804-*): toggles fold,
// code gets its language's name and colors, and an attached file is a link. All after the client sanitizer
// (lib/sanitizeHtml.ts), on elements that are already on the page, with DOM calls only: no HTML is parsed
// here. The highlighter loads only for a page with code in a language it knows.
import { t } from '../i18n'
import { supportedLanguages } from './codeLanguages'
import { Budget, codeColors, type CodeColors } from './codeColors'
import { toLines, type Token } from './codeTokens'
import { isMermaidLanguage } from './mermaid'
import { safeUrl } from './sanitizeHtml'

/**
 * Toggle headings and toggle lists open and close: with their arrow (Enter and Space too) or a click on
 * their text. They start closed, as they do in the editor for someone who opens the page for the first time.
 * `open` holds the block ids that are open and is kept by the caller, so new HTML of the same page (its
 * author edits it) does not close them. Closed text is `hidden="until-found"` where the browser knows it:
 * its find-in-page looks inside and opens the toggle. Paper shows everything (print.css).
 */
export function foldTogglesIn(root: HTMLElement, open: Set<string>): () => void {
  const closed = 'onbeforematch' in root ? 'until-found' : ''
  const off: (() => void)[] = []
  const listen = (el: HTMLElement, type: string, f: (e: Event) => void) => {
    el.addEventListener(type, f)
    off.push(() => el.removeEventListener(type, f))
  }
  for (const wrapper of root.querySelectorAll<HTMLElement>('.bn-toggle-wrapper')) {
    const button = wrapper.querySelector<HTMLButtonElement>(':scope > .bn-toggle-button')
    const block = wrapper.closest<HTMLElement>('.bn-block')
    if (!button || !block) continue
    // BlockNote's own CSS reads this attribute and hides with display: none, which find-in-page cannot open
    wrapper.removeAttribute('data-show-children')
    button.setAttribute('aria-label', wrapper.textContent?.trim().slice(0, 120) || t('publicView.toggle'))
    const inside = block.querySelector<HTMLElement>(':scope > .bn-block-group')
    if (!inside) {
      button.disabled = true // nothing in it
      continue
    }
    const id = block.dataset.id ?? ''
    const show = (on: boolean) => {
      button.setAttribute('aria-expanded', String(on))
      if (on) inside.removeAttribute('hidden')
      else inside.setAttribute('hidden', closed)
      if (on) open.add(id)
      else open.delete(id)
    }
    show(open.has(id))
    wrapper.classList.add('nd-public-fold')
    listen(wrapper, 'click', (e) => {
      // a link in the title is a link, and selecting the title's text is not a click on it
      if ((e.target as Element).closest('a')) return
      const picked = root.ownerDocument.getSelection()
      if (picked && !picked.isCollapsed && picked.containsNode(wrapper, true) && !button.contains(e.target as Node)) return
      show(inside.hasAttribute('hidden'))
    })
    listen(inside, 'beforematch', (e) => {
      if (e.target === inside) show(true)
    })
  }
  return () => off.forEach((f) => f())
}

/**
 * The name of an attached file becomes a link. A file of the page downloads through the link's own address
 * (`/api/public/<token>/…`: the same checks as for its pictures, password included); a file somewhere else
 * opens in a new tab. An address the sanitizer dropped, or one that needs an account, stays plain text.
 */
export function linkFilesIn(root: HTMLElement, origin?: string): void {
  for (const block of root.querySelectorAll<HTMLElement>('[data-content-type="file"][data-url]')) {
    const label = block.querySelector<HTMLElement>('.bn-file-name-with-icon')
    const url = safeUrl(block.dataset.url ?? '', 'media', origin)
    if (!label || !url || label.closest('a') || (url.startsWith('/') && !url.startsWith('/api/public/'))) continue
    const a = root.ownerDocument.createElement('a')
    a.className = 'nd-public-file'
    a.href = url
    if (url.startsWith('/')) {
      a.download = block.dataset.name ?? ''
      a.title = t('publicView.download')
    } else {
      a.target = '_blank'
      a.rel = 'noopener noreferrer nofollow'
    }
    label.replaceWith(a)
    a.append(label)
  }
}

/** The id and name of a code block's language; `id` is null for one the highlighter does not know. */
export function codeLanguage(raw: string): { id: string | null; name: string } | null {
  const l = raw.trim().toLowerCase()
  const id = Object.hasOwn(supportedLanguages, l) ? l : Object.keys(supportedLanguages).find((k) => supportedLanguages[k].aliases?.includes(l))
  if (id === 'text' || !l) return null
  return id ? { id, name: supportedLanguages[id].name } : { id: null, name: raw.trim().slice(0, 40) }
}

/**
 * Names the language of every code block and colors its code with the editor's highlighter and themes. The work is
 * done in a worker, block after block, and stops for good after a few seconds: code that is not reached, or that the
 * highlighter is too slow for, stays in one color (docs/adr/2806-*).
 */
export function colorCodeIn(root: HTMLElement, colors: Pick<CodeColors, 'color'> = codeColors): () => void {
  let live = true
  const known: { code: HTMLElement; id: string }[] = []
  for (const block of root.querySelectorAll<HTMLElement>('[data-content-type="codeBlock"][data-language]')) {
    const raw = block.dataset.language ?? ''
    const pre = block.querySelector<HTMLElement>(':scope > pre')
    const code = pre?.querySelector<HTMLElement>(':scope > code')
    if (!pre || !code || isMermaidLanguage(raw) || block.querySelector(':scope > .nd-public-code-lang')) continue
    const lang = codeLanguage(raw)
    if (!lang) continue
    const label = root.ownerDocument.createElement('div')
    label.className = 'nd-public-code-lang'
    label.textContent = lang.name
    block.insertBefore(label, pre)
    if (lang.id && code.textContent) known.push({ code, id: lang.id })
  }
  if (known.length) {
    void (async () => {
      const budget = new Budget()
      for (const { code, id } of known) {
        const text = code.textContent ?? ''
        const c = await colors.color(text, id, { budget, wanted: () => live })
        if (!live) return
        if (c && c !== 'slow') paint(code, toLines(text, c))
        await pause()
      }
    })().catch(() => {}) // the code stays as it is, in one color
  }
  return () => {
    live = false
  }
}

/** Lets the page answer: a click or a scroll comes before the next block. */
const pause = () => new Promise<void>((r) => setTimeout(r))

function paint(code: HTMLElement, lines: Token[][]): void {
  const doc = code.ownerDocument
  const out = doc.createDocumentFragment()
  lines.forEach((line, i) => {
    if (i) out.append('\n')
    for (const token of line) {
      if (!token.htmlStyle) {
        out.append(token.content)
        continue
      }
      const span = doc.createElement('span')
      span.className = 'shiki'
      for (const rule of token.htmlStyle.split(';')) span.style.setProperty(...(rule.split(':', 2) as [string, string]))
      span.textContent = token.content
      out.append(span)
    }
  })
  code.replaceChildren(out)
}
