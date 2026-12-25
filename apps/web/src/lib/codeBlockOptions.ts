import type { CodeBlockOptions } from '@blocknote/core'
import { supportedLanguages } from './codeLanguages'
import { editorCode } from './editorCode'

// Code block options without Shiki (docs/adr/0704-*). `@blocknote/code-block`'s own options build a highlighter in
// the page; here only a worker loads it (codeWorker.ts, docs/adr/2806-*).

type BlockNoteHighlighter = Awaited<ReturnType<NonNullable<CodeBlockOptions['createHighlighter']>>>

/**
 * Token colours for both themes (docs/adr/1222-*): no inline colour, `--shiki-light` and `--shiki-dark` on each
 * token, and index.css picks one by the app theme. They come from a worker (editorCode.ts, docs/adr/2806-*).
 */
const colors = editorCode()

export const codeBlockOptions = {
  defaultLanguage: 'javascript',
  supportedLanguages,
  createHighlighter: async () => colors.highlighter as unknown as BlockNoteHighlighter,
} satisfies Partial<CodeBlockOptions>

/** A code block spec with the extension that draws the colors when they arrive. */
export function withCodeColors<T extends { extensions?: unknown[] }>(spec: T): T {
  return { ...spec, extensions: [...(spec.extensions ?? []), colors.extension] }
}
