/**
 * What a one-phrase change costs the model to write: patch_section with the whole section against
 * patch_section with `find` (docs/adr/2881-*). No database.
 *
 *   cd apps/server && npx tsx scripts/find-replace-cost.ts
 *
 * Sections of 150 to 3,000 tokens of this repository's own documents; in each, the middle words of its
 * middle long line change, quoted with as many words as it takes to stand once. Counted: the JSON
 * arguments, with the server's estimator (context/tokens.ts).
 */
process.env.DATABASE_URL ||= 'postgres://nobody:nobody@127.0.0.1:1/none'

async function main() {
  const { readFileSync } = await import('node:fs')
  const path = await import('node:path')
  const { estimateTokens } = await import('../src/context/tokens')
  const { replaceOnce } = await import('../src/context/findReplace')
  const root = path.resolve(process.cwd(), '../..')
  const files = {
    en: ['README.md', 'docs/MCP.md', 'docs/OPERATIONS.md', 'docs/ARCHITECTURE.md'],
    ko: ['README.ko.md', 'docs/PERFORMANCE.ko.md'],
  }
  const at = { pageId: '1a2b3c4d-0000-4000-8000-000000000000', section: 'plan/rollout', mode: 'replace' }
  const tokens = (args: object) => estimateTokens(JSON.stringify(args))
  for (const [lang, list] of Object.entries(files)) {
    const rows: { section: number; whole: number; find: number }[] = []
    for (const s of list.flatMap((f) => readFileSync(path.join(root, f), 'utf8').split(/^(?=#{1,4} )/m))) {
      const section = estimateTokens(s)
      const lines = s.split('\n').filter((l) => l.split(' ').length > 8)
      if (section < 150 || section > 3_000 || !lines.length) continue
      const words = lines[lines.length >> 1].split(' ')
      for (let k = 5; k <= words.length; k++) {
        const from = Math.max(0, (words.length >> 1) - (k >> 1))
        const old = words.slice(from, from + k)
        const markdown = [...old.slice(0, -1), 'changed'].join(' ')
        const r = replaceOnce(s, old.join(' '), markdown)
        if (!r.ok) continue
        rows.push({ section, whole: tokens({ ...at, markdown: r.markdown, baseVersion: '0123456789ab' }), find: tokens({ ...at, find: old.join(' '), markdown }) })
        break
      }
    }
    const median = (k: keyof (typeof rows)[number]) => rows.map((r) => r[k]).sort((a, b) => a - b)[rows.length >> 1]
    const sum = (k: keyof (typeof rows)[number]) => rows.reduce((n, r) => n + r[k], 0)
    console.log(`${lang}: ${rows.length} sections, median ${median('section')} tok; arguments median ${median('whole')} -> ${median('find')}, all ${sum('whole')} -> ${sum('find')}`)
  }
  process.exit(0)
}
void main()
