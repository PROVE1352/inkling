import { appendFile, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'tsup'

const OUT = 'dist/index.js'

/** The licenses of everything that was bundled, at the end of the file: it travels alone. A package without a license text stops the build. */
async function appendLicenses(): Promise<void> {
  const js = await readFile(OUT, 'utf8')
  // esbuild writes the path of each file above its code
  const packages = new Map<string, string>()
  for (const m of js.matchAll(/^(?:\s*)\/\/ .*?(node_modules\/\.pnpm\/([^/\s]+)\/node_modules\/((?:@[^/\s]+\/)?[^/\s]+))\//gm)) packages.set(m[2]!, join('../..', m[1]!))
  if (!packages.size) throw new Error('no bundled package found: has the form of the comments changed?')
  const texts: string[] = []
  for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const files = await readdir(dir)
    const own = files.find((f) => /^(licen[cs]e|copying)/i.test(f))
    const readme = files.find((f) => /^readme/i.test(f))
    const text = own ? await readFile(join(dir, own), 'utf8') : readme ? /^#+ *licen[cs]e[^]*/im.exec(await readFile(join(dir, readme), 'utf8'))?.[0] : undefined
    if (!text?.trim()) throw new Error(`${name}: no license text`)
    texts.push(`${'-'.repeat(20)} ${name.replace('+', '/')}\n\n${text.trim()}`)
  }
  await appendFile(OUT, `\n/*\nLicenses of the packages bundled in this file. jszip is used under the MIT license.\n\n${texts.join('\n\n').replaceAll('*/', '* /').replaceAll('\r', '')}\n*/\n`)
}

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  // One file with everything in it: it is attached to each release as inklingctl.mjs and runs where only Node is installed.
  noExternal: [/.*/],
  splitting: false,
  // jszip is CommonJS and asks for Node's own modules with require
  banner: {
    js: [
      '#!/usr/bin/env node',
      '// inklingctl, part of Inkling (MIT): https://github.com/PROVE1352/inkling. Licenses of the bundled packages are at the end.',
      "import { createRequire as inklingRequire } from 'node:module'",
      'const require = inklingRequire(import.meta.url)',
    ].join('\n'),
  },
  onSuccess: appendLicenses,
})
