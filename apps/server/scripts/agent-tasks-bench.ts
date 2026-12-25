/**
 * Everyday jobs of an agent, before and after 0.29's answers (docs/adr/2640-* .. 2643-*). Not part of CI.
 *
 *   cd apps/server
 *   DATABASE_URL=postgres://…/scratch npx tsx scripts/agent-tasks-bench.ts [--min 4000] [--off] [--sweep]
 *
 * Uses a migrated SCRATCH database (never cleans up). The same script runs on the tree before the
 * change (a `git archive` of it with this file copied in): the simulated agent only reacts to what the
 * tools answer, so its steps are the same code on both sides.
 *
 *   1 answer   find one answer in a long page whose id is known (evaluation questions; every page is
 *              several evaluation pages under H1 headings, each section padded)
 *   2 edit     change one sentence of one section of such a page
 *   3 whole    read all of such a page (a summary): the case the outline makes dearer
 *   4 short    find one answer in a short page
 *   5 batch    read three pages at once, a long one first
 *   6 rows     add 200 rows to a database
 *   7 look     look around a workspace of ~2,000 pages, then open one folder two levels down
 *   8 again    read the same page a second time, plainly and with its version as `known`
 *
 * The agent picks a section by the words the question shares with the outline line, reads its three best
 * picks in one call, then the next three, then the whole page. `in` = tokens of the answers, `out` = tokens of the arguments it writes
 * (both estimateTokens), calls, and whether the answer (evalSet.ts answerEvidence) was in what it read.
 */
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-tasksbench-${process.pid}`

const arg = (name: string, d: number) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? Number(process.argv[i + 1]) || d : d
}
const flag = (name: string) => process.argv.includes(`--${name}`)

async function main() {
  const h = await import('../src/mcpTools/testHarness')
  const { closeDb, db } = await import('../src/db/index')
  const schema = await import('../src/db/schema')
  const { ALL_EVAL_PAGES, EVAL_QUESTIONS, answerEvidence, fillerText } = await import('../src/context/evalSet')
  const { estimateTokens } = await import('../src/context/tokens')
  const { blocksToStateBuffer } = await import('../src/md/convert')
  const collab = await import('../src/collab')
  // the tree before the change has no such module
  const mode = await import('../src/context/outlineFirst').then((m) => m.outlineFirstMode, () => null)
  if (mode) {
    mode.minTokens = arg('min', mode.minTokens)
    if (flag('off')) mode.enabled = false
  }
  const app = await h.buildTestApp()
  const owner = await h.makeUser('bench')
  const ws = await h.makeWorkspace(owner)
  const agent = await h.connectMcp(app, { ...owner, via: 'Claude' }, await h.mintToken(owner, 'notes', 'Claude'))
  const tools = new Set((await agent.client.listTools()).tools.map((t) => t.name))

  interface Cost { in: number; out: number; calls: number; ok: number; n: number }
  const zero = (): Cost => ({ in: 0, out: 0, calls: 0, ok: 0, n: 0 })
  const run = (c: Cost) => async (name: string, args: Record<string, unknown>) => {
    const r = await agent.tool(name, args)
    c.in += estimateTokens(r.text)
    c.out += estimateTokens(JSON.stringify({ name, arguments: args }))
    c.calls++
    return r
  }
  const show = (label: string, c: Cost) =>
    console.log(`| ${label} | ${Math.round(c.in / c.n)} | ${Math.round(c.out / c.n)} | ${(c.calls / c.n).toFixed(2)} | ${c.ok}/${c.n} |`)
  const words = (s: string) => [...new Set(s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((w) => w.length > 1)
  /** Outline lines by how many question words they share (Korean: a shared two-letter start counts). */
  const pick = (q: string, outline: string): string[] => {
    const qs = words(q)
    return [...outline.matchAll(/^\s*- §(\S+) ~\d+ tok/gm)]
      .map((m, i) => {
        const a = words(m[1])
        const leaf = words(m[1].split('/').pop()!)
        const hit = (xs: string[], w: string) => xs.some((x) => x === w || (w.length > 3 && x.startsWith(w.slice(0, 4))) || (/[가-힣]/.test(w) && x.slice(0, 2) === w.slice(0, 2)))
        return { a: m[1], i, s: qs.reduce((n, w) => n + (hit(leaf, w) ? 2 : hit(a, w) ? 1 : 0), 0) }
      })
      .sort((x, y) => y.s - x.s || x.i - y.i)
      .map((x) => x.a)
  }
  const isOutline = (t: string) => t.includes('this is its outline')

  // ---- pages ----------------------------------------------------------------
  const byTitle = new Map(ALL_EVAL_PAGES.map((p) => [p.title, p]))
  const asked = EVAL_QUESTIONS.filter((q) => !q.queries && byTitle.has(q.page))
  const titles = [...new Set(asked.map((q) => q.page))]
  /** `per` evaluation pages in one long page, `pad` filler words after every section. */
  const longPages = async (korean: boolean, per: number, pad: number) => {
    const own = titles.filter((t) => /[가-힣]/.test(t) === korean)
    const out: { id: string; tokens: number; qs: typeof asked }[] = []
    for (let i = 0; i + per <= own.length; i += per) {
      const part = own.slice(i, i + per)
      let seed = i
      const md = part
        .map((t) => {
          const body = byTitle.get(t)!.markdown.replace(/^#{1,5} /gm, (m) => `#${m}`)
          const secs = body.split(/\n(?=#{2,6} )/).map((s) => `${s}\n\n${fillerText(seed++, pad, korean)}`)
          return `# ${t}\n\n${secs.join('\n\n')}`
        })
        .join('\n\n')
      const r = await agent.tool('create_page', { workspaceId: ws.id, title: `Handbook ${korean ? 'ko' : 'en'} ${per}-${pad}-${i}`, markdown: md })
      if (r.isError) throw new Error(r.text)
      out.push({ id: (JSON.parse(r.text) as { id: string }).id, tokens: estimateTokens(md), qs: asked.filter((q) => part.includes(q.page)) })
    }
    return out
  }

  let fell = 0
  const answer = async (pages: { id: string; qs: typeof asked }[]) => {
    const c = zero()
    for (const p of pages) {
      for (const q of p.qs) {
        const t = run(c)
        const ev = answerEvidence(q)
        c.n++
        const first = await t('read_page', { pageId: p.id })
        let ok = first.text.includes(ev)
        if (!ok && isOutline(first.text)) {
          const picks = pick(q.q, first.text)
          for (const some of [picks.slice(0, 3), picks.slice(3, 6)]) {
            const r = await t('read_page', { pageId: p.id, section: some.map((a) => `§${a}`).join(' ') })
            if ((ok = r.text.includes(ev))) break
          }
          if (!ok) {
            fell++
            ok = (await t('read_page', { pageId: p.id, full: true })).text.includes(ev)
          }
        }
        if (ok) c.ok++
      }
    }
    return c
  }
  const whole = async (pages: { id: string }[]) => {
    const c = zero()
    for (const p of pages) {
      const t = run(c)
      c.n++
      let r = await t('read_page', { pageId: p.id })
      if (isOutline(r.text)) r = await t('read_page', { pageId: p.id, full: true })
      if (!isOutline(r.text)) c.ok++
    }
    return c
  }
  const edit = async (pages: { id: string; qs: typeof asked }[]) => {
    const c = zero()
    for (const p of pages) {
      const q = p.qs[0]
      if (!q) continue
      const t = run(c)
      c.n++
      const ev = answerEvidence(q)
      const versionOf = (text: string, a: string) => new RegExp(`§${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (?:~\\d+ tok )?v=([0-9a-f]+)`).exec(text)?.[1]
      let first = await t('read_page', { pageId: p.id })
      const knows = first.text.includes(ev)
      if (!isOutline(first.text)) first = await t('read_page', { pageId: p.id, outline: true })
      const picks = pick(q.q, first.text).slice(0, 3)
      let target = picks[0]
      if (!knows) {
        for (const a of picks) {
          target = a
          if ((await t('read_page', { pageId: p.id, section: `§${a}` })).text.includes(ev)) break
        }
      }
      const r = await t('patch_section', { pageId: p.id, section: target, mode: 'append', markdown: 'Checked again on the 24th.', baseVersion: versionOf(first.text, target) })
      if (!r.isError) c.ok++
    }
    return c
  }

  console.log(`\ntree: ${mode ? `outline first ${mode.enabled ? `from ${mode.minTokens} tok` : 'off'}` : 'before'}; create_rows ${tools.has('create_rows') ? 'yes' : 'no'}\n`)
  console.log('| job (mean per job) | in | out | calls | right |\n|---|---|---|---|---|')
  const sizes: [number, number][] = flag('sweep') ? [[1, 60], [1, 150], [2, 100], [2, 200], [3, 200], [4, 250], [6, 300], [9, 400]] : [[4, 200], [8, 300]]
  for (const korean of [false, true]) {
    for (const [per, pad] of sizes) {
      const pages = await longPages(korean, per, pad)
      if (!pages.length) continue
      const size = Math.round(pages.reduce((n, p) => n + p.tokens, 0) / pages.length)
      const tag = `${korean ? 'Korean' : 'English'}, ~${size} tok`
      show(`answer, ${tag}`, await answer(pages))
      show(`whole, ${tag}`, await whole(pages))
      if (!flag('sweep')) show(`edit, ${tag}`, await edit(pages))
    }
  }
  if (!flag('sweep')) {
    // ---- 4 short ------------------------------------------------------------
    const short: { id: string; qs: typeof asked }[] = []
    for (const t of titles) {
      const r = await agent.tool('create_page', { workspaceId: ws.id, title: t, markdown: byTitle.get(t)!.markdown })
      short.push({ id: (JSON.parse(r.text) as { id: string }).id, qs: asked.filter((q) => q.page === t) })
    }
    show('short page, answer', await answer(short))

    // ---- 5 batch ------------------------------------------------------------
    const long = (await longPages(false, 8, 300))[0]
    const c5 = zero()
    const others = short.filter((s) => s.qs.length).slice(0, 2)
    c5.n = 1
    const t5 = run(c5)
    const b = await t5('read_pages', { pageIds: [long.id, ...others.map((o) => o.id)] })
    const need = [...others.map((o) => ({ id: o.id, q: o.qs[0] })), { id: long.id, q: long.qs[long.qs.length - 1] }]
    let got = 0
    for (const n of need) {
      const ev = answerEvidence(n.q)
      if (b.text.includes(ev)) got++
      else {
        const lines = b.text.includes('outline only') ? b.text : (await t5('read_page', { pageId: n.id, ...(n.id === long.id ? { outline: true } : {}) })).text
        if (lines.includes(ev)) {
          got++
          continue
        }
        for (const a of pick(n.q.q, lines).slice(0, 3)) {
          if ((await t5('read_page', { pageId: n.id, section: `§${a}` })).text.includes(ev)) {
            got++
            break
          }
        }
      }
    }
    c5.ok = got === need.length ? 1 : 0
    show('batch of three, long one first', c5)

    // ---- 6 rows ---------------------------------------------------------------
    const mk = await agent.tool('create_collection', {
      workspaceId: ws.id,
      title: 'Issues',
      fields: [
        { name: 'Status', type: 'select', options: ['Todo', 'Doing', 'Done'] },
        { name: 'Area', type: 'multiSelect', options: ['web', 'server', 'cli'] },
        { name: 'Due', type: 'date' },
        { name: 'Points', type: 'number' },
        { name: 'Note', type: 'text' },
      ],
    })
    if (mk.isError) throw new Error(mk.text)
    const coll = /\b([0-9a-f]{8}-[0-9a-f-]{27})\b/.exec(mk.text)![1]
    const rows = Array.from({ length: 200 }, (_, i) => ({
      title: `Issue ${i + 1}: ${fillerText(i, 5, false).replace(/\s+/g, ' ')}`,
      properties: { Status: ['Todo', 'Doing', 'Done'][i % 3], Area: [['web', 'server', 'cli'][i % 3]], Due: `2027-01-${String(1 + (i % 28)).padStart(2, '0')}`, Points: i % 8, Note: fillerText(i + 7, 6, false).replace(/\s+/g, ' ') },
    }))
    const c6 = zero()
    c6.n = 1
    const t6 = run(c6)
    const t0 = performance.now()
    if (tools.has('create_rows')) {
      const per = arg('batch', 50)
      for (let i = 0; i < rows.length; i += per) {
        const r = await t6('create_rows', { collectionId: coll, rows: rows.slice(i, i + per).map((x) => ({ Title: x.title, ...x.properties })), key: `import-${i}` })
        if (r.isError) throw new Error(r.text)
      }
    } else {
      for (const x of rows) {
        const r = await t6('create_row', { collectionId: coll, title: x.title, properties: x.properties })
        if (r.isError) throw new Error(r.text)
      }
    }
    const ms = performance.now() - t0
    const { and, eq, isNull, count } = await import('drizzle-orm')
    const [{ n }] = await db.select({ n: count() }).from(schema.pages).where(and(eq(schema.pages.parentId, coll), isNull(schema.pages.deletedAt)))
    c6.ok = n === 200 ? 1 : 0
    show(`200 rows (${Math.round(ms)} ms on the server)`, c6)

    // ---- 7 look around ----------------------------------------------------------
    const big = await h.makeWorkspace(owner)
    let sort = 0
    const add = async (title: string, parentId: string | null) => {
      const [p] = await db.insert(schema.pages).values({ workspaceId: big.id, title, createdBy: owner.id, kind: 'doc', parentId, sortOrder: sort++ }).returning({ id: schema.pages.id })
      await db.insert(schema.pageDocs).values({ pageId: p.id, state: blocksToStateBuffer([] as never) })
      return p.id
    }
    const name = (i: number) => `${fillerText(i * 13 + 5, 3, i % 3 === 0).replace(/\s+/g, ' ').trim()} ${String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26), 97 + (Math.floor(i / 676) % 26))}`
    let wanted = ''
    for (let a = 0; a < 12; a++) {
      const area = await add(`Area ${name(a)}`, null)
      for (let b2 = 0; b2 < 12; b2++) {
        const folder = await add(`Topic ${name(a * 100 + b2)}`, area)
        for (let d = 0; d < 12; d++) {
          const t = `${name(a * 1000 + b2 * 20 + d)}${a === 7 && b2 === 5 && d === 9 ? ' WANTED' : ''}`
          const id = await add(t, folder)
          if (t.endsWith('WANTED')) wanted = id
        }
      }
    }
    const c7 = zero()
    c7.n = 1
    const t7 = run(c7)
    const first = await t7('list_pages', { workspaceId: big.id })
    const areaId = (text: string, n: string) => new RegExp(`- ${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ([0-9a-f]{8})`).exec(text)?.[1]
    let seen = first.text
    // open the deepest page on the way that the last answer shows; none shown: list the top level
    for (let step = 0; step < 4 && !seen.includes('WANTED'); step++) {
      const at = areaId(seen, `Topic ${name(705)}`) ?? areaId(seen, `Area ${name(7)}`)
      seen = (await t7('list_pages', at ? { parentId: at } : { workspaceId: big.id, depth: 1 })).text
    }
    c7.ok = seen.includes(wanted.slice(0, 8)) ? 1 : 0
    show('look around 1,884 pages, open one folder', c7)

    // ---- 8 read again -------------------------------------------------------------
    // the same page a second time in one session: plain, and with the version the first answer printed
    const again = await longPages(true, 8, 300)
    for (const p of [{ label: 'long page', id: again[0].id }, { label: 'short page', id: short[0].id }]) {
      const first = (await agent.tool('read_page', { pageId: p.id })).text
      const plain = zero()
      plain.n = plain.ok = 1
      await run(plain)('read_page', { pageId: p.id })
      show(`second read, ${p.label}`, plain)
      const known = zero()
      known.n = known.ok = 1
      await run(known)('read_page', { pageId: p.id, known: /(?:- version: |outline v=)([0-9a-f]{12})/.exec(first)![1] })
      show(`second read with known, ${p.label}`, known)
    }
    // ---- server time ---------------------------------------------------------------
    const time = async (args: Record<string, unknown>) => {
      const xs: number[] = []
      for (let i = 0; i < 40; i++) {
        const t0 = performance.now()
        await agent.tool('read_page', args)
        xs.push(performance.now() - t0)
      }
      xs.sort((a, b) => a - b)
      return `p50 ${xs[20].toFixed(1)} / p95 ${xs[37].toFixed(1)} ms`
    }
    console.log(`\nread_page, long page as asked first: ${await time({ pageId: again[0].id })}; its whole body: ${await time({ pageId: again[0].id, maxChars: 400_000 })}; short page: ${await time({ pageId: short[0].id })}`)
  }
  console.log(`\nwhole page read after six wrong picks: ${fell}`)
  await agent.close()
  await collab.destroyCollab()
  await app.close()
  await closeDb()
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  },
)
