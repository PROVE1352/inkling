// The worker that colors code (docs/adr/2806-*). A grammar is a set of regular expressions, and with some texts one
// of them takes longer than anyone waits, in a call that nothing inside this thread can interrupt. The page can: it
// ends the worker (codeColors.ts). Shiki lives only here.
import { readCode, type Colors, type Highlighter } from './codeTokens'

export type CodeRequest = { id: number; code: string; lang: string }
/** `started`: the grammar is here and the reading begins. `colors` null: the code stays in one color. `failed`: no grammar. */
export type CodeAnswer = { id: number; started: true } | { id: number; colors: Colors | null } | { id: number; failed: true }

const scope = self as unknown as { onmessage: ((e: MessageEvent<CodeRequest>) => void) | null; postMessage(m: CodeAnswer, t?: Transferable[]): void }
let highlighter: Promise<Highlighter> | null = null

async function load(lang: string): Promise<Highlighter> {
  highlighter ??= import('@blocknote/code-block').then((m) => m.codeBlockOptions.createHighlighter() as unknown as Promise<Highlighter>)
  const h = await highlighter
  if (!h.getLoadedLanguages().includes(lang)) await h.loadLanguage(lang as never)
  return h
}

scope.onmessage = ({ data: { id, code, lang } }) => {
  load(lang)
    .then((h) => {
      scope.postMessage({ id, started: true })
      let colors: Colors | null = null
      try {
        colors = readCode(h, code, lang)
      } catch {
        // a grammar can run out of stack
      }
      scope.postMessage({ id, colors }, colors ? [colors.runs.buffer] : [])
    })
    .catch(() => scope.postMessage({ id, failed: true })) // a file did not arrive
}
