// Colors for the editor's code blocks (docs/adr/2806-*). BlockNote's plugin (prosemirror-highlight) asks for a block's
// tokens in the middle of an edit and keeps the answer until the block changes. It would take a Promise too, but then
// the block has no colors until all blocks have theirs: it would flicker with every key, and one slow block would hold
// up the page's others. So it always gets an answer at once: the block's colors when they are known, or those it had
// before the edit. When the worker answers, the plugin forgets the block and asks again.
import { createExtension } from '@blocknote/core'
import { Budget, codeColors, type CodeColors } from './codeColors'
import { carry, shared, toLines, type Colors, type Token } from './codeTokens'

/** Code that was given up is tried again after an edit, once nobody has typed for this long. */
const QUIET_MS = 3_000
/** An editor stays open for hours: its budget (codeColors.ts PAGE_MS) is one for every minute. */
const RENEW_MS = 60_000
/** Answers that come together are drawn together. */
const FRAME_MS = 16

interface Node {
  readonly type: { name: string }
  readonly textContent: string
  readonly content: { size: number }
  descendants(f: (node: Node, pos: number) => boolean | void): void
}
interface PluginState {
  cache?: { remove(pos: number): void }
}
export interface View {
  readonly state: { doc: Node; plugins: readonly unknown[]; tr: { setMeta(key: string, value: unknown): unknown } }
  readonly composing: boolean
  readonly isDestroyed: boolean
  readonly dom: { addEventListener(type: string, f: () => void, o: { once: boolean }): void }
  dispatch(tr: never): void
}

export function editorCode(colors: CodeColors = codeColors, quietMs = QUIET_MS) {
  const views = new Set<() => View | undefined>()
  const budget = new Budget(RENEW_MS)
  let answered = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Every code block with one of these texts. */
  const blocks = (view: View, has: (code: string, size: number) => boolean): number[] => {
    const found: number[] = []
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'codeBlock' && has(node.textContent, node.content.size)) found.push(pos)
      return node.type.name !== 'codeBlock'
    })
    return found
  }
  const each = (f: (view: View) => void) => {
    for (const get of views) {
      const view = get()
      if (view && !view.isDestroyed) f(view)
    }
  }
  const onScreen = (code: string) => {
    let yes = false
    each((v) => void (yes ||= blocks(v, (text, size) => size === code.length && text === code).length > 0))
    return yes
  }

  const draw = () => {
    timer = undefined
    const codes = answered
    answered = new Set()
    each((view) => {
      const at = blocks(view, (text) => codes.has(text))
      if (!at.length) return
      if (view.composing) {
        // a redraw in the middle of a Korean syllable could break it
        view.dom.addEventListener('compositionend', () => setTimeout(() => redraw(codes), FRAME_MS), { once: true })
        return
      }
      const plugin = view.state.plugins.find((p) => String((p as { key?: unknown }).key).startsWith('prosemirror-highlight$')) as { getState(s: unknown): PluginState | undefined } | undefined
      const cache = plugin?.getState(view.state)?.cache
      if (!cache) return
      for (const pos of at) cache.remove(pos)
      view.dispatch(view.state.tr.setMeta('prosemirror-highlight-refresh', true) as never)
    })
  }
  const redraw = (codes: Iterable<string>) => {
    for (const c of codes) answered.add(c)
    timer ??= setTimeout(draw, FRAME_MS)
  }

  /** The nearest text whose answer is known: this block before the last keys, as a rule. */
  const before = (code: string, lang: string) =>
    colors.recent().find((k) => {
      if (k.lang !== lang) return false
      const most = Math.max(k.code.length, code.length)
      const same = most - Math.max(3, most * 0.2)
      if (Math.min(k.code.length, code.length) < same) return false
      const [start, end] = shared(k.code, code)
      return start + end > 0 && start + end >= same
    })

  /** Asked from inside an edit, which the page has not seen yet: `wanted` would say no. So a moment later. */
  const ask = async (code: string, lang: string, again: boolean) => {
    await Promise.resolve()
    if (await colors.color(code, lang, { budget, again, wanted: () => onScreen(code) })) redraw([code])
  }

  /** What BlockNote takes for Shiki's highlighter. */
  const highlighter = {
    getLoadedThemes: () => ['github-dark'],
    // every language: the worker loads the grammar
    getLoadedLanguages: () => ({ includes: () => true }) as unknown as string[],
    loadLanguage: () => Promise.resolve(),
    codeToTokens(code: string, { lang }: { lang: string }): { tokens: Token[][] } {
      const show = (c: Colors | 'slow') => ({ tokens: c === 'slow' ? [] : toLines(code, c) })
      const hit = colors.get(code, lang)
      if (hit) return show(hit)
      const old = before(code, lang)
      if (old?.colors === 'slow') setTimeout(() => void ask(code, lang, false), quietMs)
      else void ask(code, lang, !!old)
      return old && old.colors !== 'slow' ? show(carry(old.code, old.colors, code)) : { tokens: [] }
    },
  }

  const extension = createExtension(({ editor }: { editor: unknown }) => {
    const view = () => (editor as { prosemirrorView?: View }).prosemirrorView
    return {
      key: 'inklingCodeColors',
      mount: ({ signal }: { signal: AbortSignal }) => {
        views.add(view)
        // what was asked for before the editor was on the page was nobody's: ask once more
        setTimeout(() => {
          const v = view()
          if (v && !v.isDestroyed) blocks(v, (code) => (answered.add(code), false))
          redraw([])
        })
        signal.addEventListener('abort', () => views.delete(view))
      },
    }
  })()
  return { highlighter, extension, views }
}
