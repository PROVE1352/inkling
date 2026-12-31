#!/usr/bin/env node
// Builds the GitHub Pages site into site/_site/:
//   - copies the landing pages (index.html, ko/index.html) and assets/, filling in {{…}} placeholders
//     (the version from apps/server/package.json, links to the Korean or English version of a doc,
//     the drawings in figures.mjs, the strip of section links)
//   - renders docs/*.md and deploy/DEPLOY*.md into docs/*.html with the site layout (English or Korean
//     chrome by the file name: NAME.ko.md is Korean) and copies each source next to it as docs/NAME.md.
//     Tables keep every cell in the HTML; a class picked from the header row lets CSS show wide ones
//     as cards (see "tables" below), so no page needs sideways scrolling
//   - writes the tour (tour/index.html, ko/tour/index.html and an index.md beside each) from assets/tour.js
//   - writes llms.txt from site/llms.txt
//   - copies the one-line installer, deploy/install.sh and install.ps1 (docs/adr/3201-*), to the root
//   - checks that every local href/src in the output points at a file (and heading) that exists, and that
//     no local link ends at a folder (file:// would show a directory listing there)
//
// Usage (Node 22+): node site/build.mjs [--strict]
//   DEMO_URL=https://demo.example.org node site/build.mjs   also links a public demo server (see DEMO_URL below)
//   DEMO_TRIAL=1 DEMO_URL=https://… node site/build.mjs      the demo also lets people in without an account
// The Markdown renderer (marked, pinned in site/package.json) is installed into site/node_modules on
// the first run. site/ is not part of the pnpm workspace, so the repo's lockfile is not touched.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { figure, iconSvg } from './figures.mjs'

const SITE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(SITE, '..')
const OUT = join(SITE, '_site')
const GH = 'https://github.com/PROVE1352/inkling'
const BRANCH = 'main'
/** Where GitHub Pages publishes the site; used for canonical, hreflang and Open Graph URLs only. */
const BASE_URL = 'https://prove1352.github.io/inkling/'
/** The one public address of a built file: a folder's index.html goes by the folder ("ko/index.html" -> …/inkling/ko/). */
const publicUrl = (rel) => BASE_URL + rel.replace(/(^|\/)index\.html$/, '$1')
/**
 * Ownership checks of the search consoles, printed on the two landing pages ({{VERIFY}}) for as long as they have a value.
 * The values are public. Search consoles look again now and then, so a value stays here once it is in use.
 */
const SITE_VERIFICATION = {
  'google-site-verification': 'Npej1_ac6oMXw-n-0HVL3-Cg92rFxg62JAW7MA8as90',
  'msvalidate.01': '', // Bing
  'naver-site-verification': '',
}
/** What the app is, after its name: other apps and AI models are called Inkling too. */
const WHAT = { en: ['Inkling', 'self-hosted team notes'], ko: ['Inkling', '내 컴퓨터나 서버에 설치하는 팀 노트'] }
const pageTitle = (title, lang) => `${title} · ${(title.includes('Inkling') ? WHAT[lang].slice(1) : WHAT[lang]).join(', ')}`
const VERSION = JSON.parse(readFileSync(join(REPO, 'apps/server/package.json'), 'utf8')).version
/**
 * A public demo server to link from the landing pages and llms.txt, given at build time
 * (DEMO_URL=https://… node site/build.mjs). Unset or empty, the output has no demo link at all; the
 * repository never names a demo server.
 */
const DEMO_URL = process.env.DEMO_URL || ''
/**
 * DEMO_TRIAL=1: the demo server has a "try without an account" button on its sign-in screen, so the demo
 * button goes to the server's root (its sign-in screen) and the demo note says how that works. Ignored
 * without DEMO_URL.
 */
const DEMO_TRIAL = Boolean(DEMO_URL) && process.env.DEMO_TRIAL === '1'
if (DEMO_URL) {
  let ok = false
  try {
    const u = new URL(DEMO_URL)
    ok = DEMO_URL.startsWith('https://') && u.protocol === 'https:' && Boolean(u.hostname) && !/[\s"'<>()`\\]/.test(DEMO_URL)
  } catch {}
  if (!ok) {
    console.error(`DEMO_URL must be an https:// address (got ${JSON.stringify(DEMO_URL)})`)
    process.exit(1)
  }
}
const DEMO_ROOT = DEMO_URL ? `${new URL(DEMO_URL).origin}/` : ''

// ---------------------------------------------------------------------------
// marked (pinned in site/package.json)
// ---------------------------------------------------------------------------
function loadMarked() {
  const req = createRequire(join(SITE, 'package.json'))
  try {
    return req.resolve('marked')
  } catch {
    console.log('installing marked into site/node_modules …')
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const args = existsSync(join(SITE, 'package-lock.json')) ? ['ci'] : ['install']
    execFileSync(npm, [...args, '--no-audit', '--no-fund', '--loglevel=error'], { cwd: SITE, stdio: 'inherit' })
    return req.resolve('marked')
  }
}
const markedModule = await import(pathToFileURL(loadMarked()).href)
const Marked = markedModule.Marked ?? markedModule.default.Marked

// ---------------------------------------------------------------------------
// Which docs. Every top-level docs/*.md is rendered, and deploy/DEPLOY.md (+ DEPLOY.ko.md when it exists).
// NAME.ko.md is the Korean version of NAME.md. Docs not listed in GROUPS go under "More".
// docs/adr/ is not rendered, only linked on GitHub.
// ---------------------------------------------------------------------------
/** name -> repo path of its Markdown source */
const SOURCES = new Map()
for (const f of readdirSync(join(REPO, 'docs')).filter((f) => f.endsWith('.md'))) SOURCES.set(f.slice(0, -3), `docs/${f}`)
for (const n of ['DEPLOY', 'DEPLOY.ko']) if (existsSync(join(REPO, 'deploy', `${n}.md`))) SOURCES.set(n, `deploy/${n}.md`)
const BY_PATH = new Map([...SOURCES].map(([n, p]) => [p, n]))
const hasDoc = (n) => SOURCES.has(n)
const isKo = (n) => n.endsWith('.ko')
const baseOf = (n) => (isKo(n) ? n.slice(0, -3) : n)
/** The other-language version of a doc, if there is one. */
const pairOf = (n) => (isKo(n) ? (hasDoc(baseOf(n)) ? baseOf(n) : null) : hasDoc(`${n}.ko`) ? `${n}.ko` : null)

// [name, English label, English description, Korean label, Korean description]
const GROUPS = [
  {
    en: 'Using Inkling',
    ko: 'Inkling 쓰기',
    docs: [
      ['GUIDE', 'User guide', 'Where things are, for people using a server someone else runs.', '사용 설명서', '초대받아 쓰시는 분을 위한 설명서입니다. 메뉴가 어디 있는지 찾기 쉽게 정리했습니다.'],
      ['MCP', 'MCP connector and agent guide', 'Connecting Claude and other MCP clients, every tool, and a guide for agents.', 'MCP 연결과 에이전트 안내', 'Claude와 다른 MCP 클라이언트 연결, 도구 목록, 에이전트가 따를 순서를 적은 문서입니다.'],
      ['RECIPES', 'Recipes with other MCP servers', 'Inkling next to game engines, design tools and code hosts, and a task board several agents share.', '다른 MCP 서버와 같이 쓰기', '게임 엔진, 디자인 도구, 코드 저장소와 같이 쓰는 예시와, 여러 에이전트가 일을 나누는 작업 보드입니다.'],
      ['TEMPLATES', 'Templates', 'Page and structure templates, variables, prompts and row templates.', '템플릿', '페이지와 구조 템플릿, 변수, 입력 질문, 행 템플릿.'],
      ['QUERY', 'Query blocks', 'The Dataview subset: TABLE, LIST, TASK, FROM, WHERE, SORT, LIMIT.', '쿼리 블록', 'Dataview 문법 일부: TABLE, LIST, TASK, FROM, WHERE, SORT, LIMIT.'],
    ],
  },
  {
    en: 'Comparisons and walk-throughs',
    ko: '비교와 따라 하기',
    docs: [
      ['NOTES-MCP', 'Connect your notes to Claude', 'An Obsidian vault with a local MCP server, Notion\'s own MCP, or a server you run: what each needs, who it suits, and the commands.', '로컬 노트에 Claude 연결하기', '옵시디언 같은 로컬 노트, 노션, 내 서버의 노트에 MCP로 Claude를 연결하는 세 가지 방법과 명령. 혼자 쓸 때와 여럿이 쓸 때 무엇이 맞는지 비교했습니다.'],
      ['ALTERNATIVES', 'Notion alternatives compared', 'Eight self-hosted Notion alternatives compared on MCP for AI agents: AFFiNE, AppFlowy, Docmost, Inkling, Outline, Qotion, salt.md and tela, with sources.', '내 컴퓨터에 설치하는 노션 대안 비교', '내 컴퓨터나 내 서버에 설치해 쓰는 노션 대안 여덟 가지. 무료판에서 AI를 MCP로 연결할 수 있는지, 무엇을 띄워야 하는지 근거 링크와 함께 비교했습니다.'],
      ['SHARED-BOARD', 'Share one task board between agents', 'Two people, each with their own Claude Code, working from one task board without doing the same task twice: setup, prompts and the answers they get.', '여러 사람의 Claude Code가 작업 보드 하나 나눠 쓰기', '두 사람의 Claude Code가 작업 보드 하나를 나눠 쓰면서 같은 일을 두 번 하지 않게 하는 방법. 준비, 붙여 넣을 글, 실제로 돌아온 답까지 순서대로 적었습니다.'],
      ['MCP-VS-CLI', 'MCP or a command line: tokens', 'The same seven jobs through MCP and on the command line, in tokens: reading costs the same, files do not. With the method and its limits.', 'MCP와 명령줄 토큰 비교', '같은 일을 MCP와 명령줄로 시켜 토큰을 세어 봤습니다. 읽기는 비슷하고 파일에서 크게 차이 납니다. 잰 방법과 한계도 적었습니다.'],
    ],
  },
  {
    en: 'Running a server',
    ko: '서버 운영',
    docs: [
      ['DEPLOY', 'Deployment', 'A Linux server step by step: HTTPS, signup keys, mail, sign-in options, semantic search, updates.', '배포', '리눅스 서버에 설치하는 순서: HTTPS, 가입 키, 메일, 로그인 방식, 의미 검색, 업데이트.'],
      ['OPERATIONS', 'Operations', 'Deployment checklist, upgrades, the status summary, database tuning.', '운영', '배포 점검표, 업그레이드, 상태 요약, 데이터베이스 튜닝.'],
      ['DEMO', 'Running a demo instance', 'A server strangers may try: limits, trial accounts, terms and its own disk.', '데모 인스턴스 운영', '모르는 사람에게 여는 서버: 한도, 체험 계정, 약관, 전용 디스크.'],
      ['BACKUP', 'Backup and restore', 'Schedules, encryption, GFS retention, restore tests, rclone copies.', '백업과 복원', '일정, 암호화, GFS 보관, 복원 테스트, rclone 외부 사본.'],
      ['KNOWN-ISSUES', 'Known issues', 'Open problems by area and severity.', '알려진 문제', '아직 남은 문제를 영역과 심각도별로 정리했습니다.'],
    ],
  },
  {
    en: 'Integrating',
    ko: '연동',
    docs: [
      ['API', 'REST API', 'The REST contract shared by the web app, scripts and the MCP tools.', 'REST API', '웹 앱, 스크립트, MCP 도구가 함께 쓰는 REST 계약.'],
      ['WEBHOOKS', 'Webhooks', 'Receiving workspace events on your own endpoint.', '웹훅', '워크스페이스 이벤트를 내 주소로 받는 방법.'],
      ['PLUGINS', 'Plugins (experimental)', 'Sandboxed iframe plugins: manifest, runtime API, security model.', '플러그인(실험 기능)', '샌드박스 iframe 플러그인의 매니페스트, 런타임 API, 보안 모델.'],
      ['VAULT-SYNC', 'Vault sync (experimental)', 'Two-way sync with an Obsidian vault through inklingctl.', '볼트 동기화(실험 기능)', 'inklingctl로 옵시디언 볼트와 양방향 동기화.'],
    ],
  },
  {
    en: 'Project',
    ko: '프로젝트',
    docs: [
      ['ARCHITECTURE', 'Architecture', 'How the server, collaboration and web app fit together.', '구조', '서버, 동시 편집, 웹 앱이 어떻게 맞물리는지.'],
      ['UI', 'UI parts', 'The parts screens of the web app are built from, and when to use them.', '화면 부품', '웹 앱의 화면을 만드는 부품과 쓰는 때.'],
      ['COMPARISON', 'Comparison', 'Five self-hosted Notion alternatives side by side: Inkling, Docmost, AFFiNE, Outline and salt.md, with sources.', '비교', '내 컴퓨터나 내 서버에 설치하는 노션 대안 다섯 가지(Inkling, Docmost, AFFiNE, Outline, salt.md)를 근거 링크와 함께 나란히 놓은 표.'],
      ['ROADMAP', 'Roadmap', 'Planned work and non-goals.', '로드맵', '앞으로 할 일과 하지 않을 일.'],
      ['PERFORMANCE', 'Performance log', 'Every performance change with numbers before and after, and how they were measured.', '성능 기록', '성능을 손본 변경마다 전후 수치와 잰 방법을 적은 기록.'],
    ],
  },
]
const EXTERNAL = [
  ['Design decisions (ADRs)', '설계 결정(ADR)', `${GH}/tree/${BRANCH}/docs/adr`, false],
  ['Changelog', '변경 기록', `${GH}/blob/${BRANCH}/CHANGELOG.md`, false],
  ['README', 'README', `${GH}/blob/${BRANCH}/README.md`, `${GH}/blob/${BRANCH}/README.ko.md`],
  ['Contributing', '기여 안내', `${GH}/blob/${BRANCH}/CONTRIBUTING.md`, false],
  ['Security policy', '보안 정책', `${GH}/blob/${BRANCH}/SECURITY.md`, false],
]

const listed = new Set(GROUPS.flatMap((g) => g.docs.map((d) => d[0])))
const extra = [...SOURCES.keys()].filter((n) => !isKo(n) && !listed.has(n)).sort()
if (extra.length) GROUPS.push({ en: 'More', ko: '그 밖의 문서', docs: extra.map((n) => [n, n, '', n, '']) })
for (const g of GROUPS) g.docs = g.docs.filter(([n]) => hasDoc(n))
// A Korean doc without an English one still gets a place in the Korean lists.
for (const n of SOURCES.keys()) if (isKo(n) && !hasDoc(baseOf(n))) GROUPS.at(-1).docs.push([baseOf(n), n, '', n, ''])
const DOC_INFO = new Map(GROUPS.flatMap((g) => g.docs.map((d) => [d[0], d])))

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const decode = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
const stripTags = (s) => s.replace(/<[^>]*>/g, '')

/** GitHub-style heading slug (github-slugger): lowercase, drop punctuation, spaces to hyphens. */
function slugger() {
  const seen = new Map()
  return (text) => {
    const base = text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
      .replace(/ /g, '-')
    let slug = base
    if (seen.has(base)) {
      let n = seen.get(base)
      do slug = `${base}-${++n}`
      while (seen.has(slug))
      seen.set(base, n)
    }
    seen.set(slug, seen.get(slug) ?? 0)
    return slug
  }
}

const warnings = []
const warn = (msg) => warnings.push(msg)

/** Rewrites one relative link found in the Markdown source at repo path `from`. */
function rewriteLink(href, kind, from) {
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) return href
  const hashAt = href.indexOf('#')
  const path = hashAt >= 0 ? href.slice(0, hashAt) : href
  const hash = hashAt >= 0 ? href.slice(hashAt) : ''
  if (!path) return href
  const repoPath = posix.normalize(posix.join(posix.dirname(from), decodeURI(path)))
  if (BY_PATH.has(repoPath)) return `${BY_PATH.get(repoPath)}.html${hash}`
  if (repoPath.startsWith('..')) return href
  const abs = join(REPO, repoPath)
  if (kind === 'src') return `https://raw.githubusercontent.com/PROVE1352/inkling/${BRANCH}/${encodeURI(repoPath)}`
  const isDir = existsSync(abs) && statSync(abs).isDirectory()
  if (!existsSync(abs)) warn(`${from}: link to missing repo path ${repoPath}`)
  return `${GH}/${isDir ? 'tree' : 'blob'}/${BRANCH}/${encodeURI(repoPath.replace(/\/$/, ''))}${hash}`
}

// ---------------------------------------------------------------------------
// tables
// ---------------------------------------------------------------------------
// Tables. A Markdown table stays one <table> in the output (every cell's text is in the static HTML, in
// source order), and a class picks how CSS lays it out:
//   t-perf      "Area | Change | Before | After | Improvement | Cost | How measured | Source": one card per
//               row, before and after side by side, the method folded into <details>
//   t-endpoint  first two columns are Method and Path: one card per row with a method badge
//   t-recs      five or more columns with long cells: one card per row, cells labelled by their header
//   t-auto      a table that becomes cards only when its container is narrow
//   t-keep      small tables that fit a phone as they are
// Text the site adds on top of the source (the <summary> label) carries data-x, so a checker can drop it.
const PERF_ROLES = [
  ['before', /^(전|before)$/i],
  ['after', /^(후|after)$/i],
  ['gain', /^(개선|improvement|gain)$/i],
  ['cost', /^(비용|cost)$/i],
  ['method', /^(측정 방법|how measured)$/i],
  ['source', /^(출처|source)$/i],
]
const plain = (s) => s.replace(/[`*]/g, '').trim()
/** What a reader sees of a cell: the words of its links without their addresses. */
const shownText = (s) => plain(s).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
/** First "number unit" of a before/after cell, with the words in front of it. */
function firstQuantity(text) {
  const m = plain(text).match(/^(.{0,14}?)(?:≈ ?|~ ?)?(\d[\d,]*(?:\.\d+)?)\s?(ms|s|µs|tokens|tok|KB|MB|GB|kB|%|번|개|calls|bytes)(?![A-Za-z])/)
  return m ? { pre: m[1].trim(), value: Number(m[2].replace(/,/g, '')), unit: m[3] } : null
}
/** Wraps the first percentage or multiplier of an HTML fragment (outside tags) in <b class="num">. */
function markFirstFigure(html) {
  let done = false
  return html
    .split(/(<[^>]+>)/)
    .map((part) => {
      if (done || part.startsWith('<')) return part
      return part.replace(/[−+-]?\d[\d,.]*(?:[–-]\d[\d,.]*)?\s?(?:%|×)/, (m) => {
        done = true
        return `<b class="num">${m}</b>`
      })
    })
    .join('')
}

function renderTable(token, parser, ctx) {
  const heads = token.header.map((c) => ({ html: parser.parseInline(c.tokens), text: plain(c.text) }))
  const cols = heads.length
  const label = (i) => (heads[i].text ? ` data-label="${esc(heads[i].text)}"` : '')
  const cell = (c) => parser.parseInline(c.tokens)
  const empty = (c) => !c.text.trim()
  const maxCell = Math.max(0, ...token.rows.flatMap((r) => r.map((c) => c.text.length)))
  const thead = `<thead><tr>${heads.map((h) => `<th scope="col">${h.html}</th>`).join('')}</tr></thead>`

  const roles = heads.map((h, i) => (PERF_ROLES.find(([, re]) => re.test(h.text)) ?? [i === 0 ? 'area' : i === 1 ? 'change' : 'extra'])[0])
  const isPerf = cols >= 7 && ['before', 'after', 'gain'].every((r) => roles.includes(r)) && roles.indexOf('after') === roles.indexOf('before') + 1
  const isEndpoint = cols >= 3 && /^(메서드|method)$/i.test(heads[0].text) && /^(경로|path)$/i.test(heads[1].text)

  let kind
  let body = ''
  if (isPerf) {
    kind = 't-perf'
    const bi = roles.indexOf('before')
    for (const row of token.rows) {
      const a = firstQuantity(row[bi].text)
      const b = firstQuantity(row[bi + 1].text)
      // A bar only when both cells open with the same measure in the same unit.
      const bars = a && b && a.unit === b.unit && a.pre === b.pre && a.value > 0 && b.value > 0 ? [a.value, b.value] : null
      const top = bars ? Math.max(...bars) : 0
      body += '<tr class="rec">'
      row.forEach((c, i) => {
        const role = roles[i]
        let inner = cell(c)
        // "none", "not claimed" and a dash are not improvements; rejected and regression sections never are.
        const flat = role === 'gain' && (ctx.tone !== 'gain' || /^(—|–|-|없음|주장하지 않음|내세우지 않음|none|no claim|not claimed|n\/a)/i.test(plain(c.text)))
        if (role === 'gain' && !flat) inner = markFirstFigure(inner)
        if (role === 'method' && !empty(c)) inner = `<details><summary data-x>${heads[i].html}</summary><div class="fold">${inner}</div></details>`
        if (bars && (role === 'before' || role === 'after')) {
          const w = Math.max(2, Math.round((bars[role === 'before' ? 0 : 1] / top) * 100))
          inner += `<span class="bar" aria-hidden="true" style="--w:${w}%"></span>`
        }
        // A source that is a sentence, not a link or two, goes under the card instead of beside its title.
        const long = role === 'source' && plain(c.text).replace(/\]\([^)]*\)/g, ']').length > 60
        body += `<td class="c-${role}${flat ? ' is-flat' : ''}${long ? ' is-long' : ''}${empty(c) ? ' is-empty' : ''}"${label(i)}>${inner}</td>`
      })
      body += '</tr>'
    }
  } else if (isEndpoint) {
    kind = 't-endpoint'
    for (const row of token.rows) {
      const method = plain(row[0].text)
      const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) ? method : 'MULTI'
      body += `<tr class="rec" data-method="${m}">`
      row.forEach((c, i) => {
        const cls = i === 0 ? 'c-method' : i === 1 ? 'c-path' : 'c-field'
        body += `<td class="${cls}${empty(c) ? ' is-empty' : ''}"${label(i)}>${cell(c)}</td>`
      })
      body += '</tr>'
    }
  } else {
    // A table whose one column reads like paragraphs (the MCP tool list: name, kind, a long description) is
    // easier to read as cards at any width: the name as the title, the short cells as badges, the text below.
    const avg = heads.map((_, i) => token.rows.reduce((n, r) => n + r[i].text.length, 0) / Math.max(1, token.rows.length))
    const bodyCol = avg.indexOf(Math.max(...avg))
    const isDoc = cols >= 3 && avg[bodyCol] >= 400
    kind = isDoc ? 't-recs t-doc' : cols >= 5 && maxCell > 40 ? 't-recs' : (cols <= 2 && maxCell <= 24) || (cols === 3 && maxCell <= 12) ? 't-keep' : 't-auto'
    // Short cells (numbers, yes/no) keep their first column on one line.
    if (maxCell <= 40) kind += ' t-short'
    for (const row of token.rows) {
      body += '<tr class="rec">'
      row.forEach((c, i) => {
        const align = token.align[i] ? ` style="text-align:${token.align[i]}"` : ''
        // "0.848 → 0.897": the two values are marked up so the second one can stand out.
        const pair = c.tokens.length === 1 && c.tokens[0].type === 'text' ? c.text.match(/^(\S+) → (\S+)$/) : null
        const inner = pair ? `<span class="ba"><span class="ba-b">${esc(pair[1])} →</span> <span class="ba-a">${esc(pair[2])}</span></span>` : cell(c)
        // As a card, short values sit side by side and a long one takes the full width.
        // A short name in the first column (a tool, a variable, a field) is never folded: c-name.
        const cls = i === 0 ? (plain(c.text).length <= 24 ? 'c-title c-name' : 'c-title') : isDoc && i === bodyCol ? 'c-field c-wide c-body' : shownText(c.text).length > 48 || /\S{17,}/.test(shownText(c.text)) ? 'c-field c-wide' : 'c-field'
        body += `<td class="${cls}${empty(c) ? ' is-empty' : ''}"${label(i)}${align}>${inner}</td>`
      })
      body += '</tr>'
    }
  }
  const cards = /t-(perf|endpoint|recs)/.test(kind)
  const tone = isPerf ? ` data-tone="${ctx.tone}"` : ''
  return `<div class="table-wrap${cards ? ' has-cards' : ''}"${tone}><table class="${kind}${cards ? ' cards' : ''}" data-cols="${cols}">${thead}<tbody>${body}</tbody></table></div>\n`
}

// ---------------------------------------------------------------------------
// render one doc
// ---------------------------------------------------------------------------
function renderDoc(name) {
  const from = SOURCES.get(name)
  const src = readFileSync(join(REPO, from), 'utf8')
  const slug = slugger()
  const toc = []
  let title = null
  let h1 = null
  // How the "Improvement" column of a performance table reads in the current section.
  const ctx = { tone: 'gain' }
  const marked = new Marked({ gfm: true })
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens)
        const text = decode(stripTags(inner)).trim()
        const id = slug(text)
        if (depth === 1 && title === null) {
          title = text
          h1 = `<h1 id="${esc(id)}">${inner}</h1>`
          return ''
        }
        if (depth === 2) {
          toc.push({ id, html: inner })
          ctx.tone = /회귀|regression/i.test(text) ? 'regress' : /채택하지 않음|효과 없음|rejected|not adopted|no effect/i.test(text) ? 'neutral' : 'gain'
        }
        // No "#" link next to the heading: a link must have a visible text name (the TOC links every h2).
        return `<h${depth} id="${esc(id)}">${inner}</h${depth}>\n`
      },
      table(token) {
        return renderTable(token, this.parser, ctx)
      },
    },
  })
  let html = marked.parse(src)
  html = html
    // "- **Severity** (ID) text" lines (KNOWN-ISSUES): the severity becomes a badge and a filter key.
    .replace(/<li>(<p>)?(<del>)?<strong>(High|Medium|Low|Info)<\/strong>( \(([^()<]{1,120})\))?/g, (_, p = '', del = '', sev, idPart = '', id) => {
      const idHtml = idPart ? ` <span class="issue-id">(${id})</span>` : ''
      return `<li class="issue" data-sev="${sev.toLowerCase()}"${del ? ' data-fixed' : ''}>${p}${del}<strong class="sev">${sev}</strong>${idHtml}`
    })
    // Inline code wraps at spaces and stays whole otherwise; only a token too long to fit a column
        // (over 30 characters: a URL, a long path) may be broken anywhere.
    .replace(/<code>([^<]*)<\/code>/g, (all, inner) => (/\S{31,}/.test(decode(inner)) ? `<code class="long">${inner}</code>` : all))
    .replace(/\b(href|src)="([^"]*)"/g, (all, attr, val) => `${attr}="${esc(rewriteLink(decode(val), attr, from))}"`)
  return { title: title ?? name, h1: h1 ?? `<h1>${esc(name)}</h1>`, html, toc }
}

// ---------------------------------------------------------------------------
// shared pieces
// ---------------------------------------------------------------------------
/** "한국어 | English", the current one marked. Both hrefs are relative file paths. */
function langSwitch(lang, koHref, enHref) {
  const ko = lang === 'ko'
  return `<span class="langs" role="group" aria-label="${ko ? '언어' : 'Language'}"><a href="${koHref}" hreflang="ko" lang="ko"${ko ? ' aria-current="true"' : ''}>한국어</a><a href="${enHref}" hreflang="en" lang="en"${ko ? '' : ' aria-current="true"'}>English</a></span>`
}

/** Link to a doc as seen from a page in `lang` that sits `prefix` away from docs/ ('' inside docs/). */
function docLink(name, lang, prefix = '') {
  if (lang === 'ko' && hasDoc(`${name}.ko`)) return { href: `${prefix}${name}.ko.html`, en: false }
  if (hasDoc(name)) return { href: `${prefix}${name}.html`, en: lang === 'ko' }
  return { href: `${prefix}${name}.ko.html`, en: false }
}
const EN_MARK = ' <span class="en-mark">(영어)</span>'

function sideNav(current, lang) {
  const ko = lang === 'ko'
  let out = ''
  for (const g of GROUPS) {
    out += `<h2>${esc(ko ? g.ko : g.en)}</h2><ul>`
    for (const [n, enLabel, , koLabel] of g.docs) {
      const { href, en } = docLink(n, lang)
      const target = href.replace(/\.html$/, '')
      const cur = target === current ? ' aria-current="page"' : ''
      out += `<li><a href="${href}"${cur}>${esc(ko ? koLabel : enLabel)}${en ? EN_MARK : ''}</a></li>`
    }
    out += '</ul>'
  }
  out += `<h2>${ko ? 'GitHub에서' : 'On GitHub'}</h2><ul>`
  for (const [enLabel, koLabel, url, koUrl] of EXTERNAL) {
    const en = ko && !koUrl
    out += `<li><a href="${ko && koUrl ? koUrl : url}">${esc(ko ? koLabel : enLabel)}${en ? EN_MARK : ''}</a></li>`
  }
  return out + '</ul>'
}

function head({ lang, title, description, canonical, alternates, ogImage, ogType, extra = '' }) {
  const alt = alternates ? Object.entries(alternates).map(([l, u]) => `<link rel="alternate" hreflang="${l}" href="${u}">`).join('\n  ') : ''
  return `<meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  ${description ? `<meta name="description" content="${esc(description)}">` : ''}
  <link rel="canonical" href="${canonical}">
  ${alt}
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#191919" media="(prefers-color-scheme: dark)">
  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="Inkling">
  <meta property="og:title" content="${esc(title)}">
  ${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="${ogImage}">
  <meta property="og:locale" content="${lang === 'ko' ? 'ko_KR' : 'en_US'}">
  ${extra}`
}

// ---------------------------------------------------------------------------
// link previews: og:image size and alt, and the twitter card, added to every page that has an og:image
// ---------------------------------------------------------------------------
/** Width and height of a PNG, read from its IHDR chunk. */
const pngSizes = new Map()
function pngSize(file) {
  if (!pngSizes.has(file)) {
    let size = null
    if (existsSync(file)) {
      const b = readFileSync(file)
      if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') size = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
    }
    pngSizes.set(file, size)
  }
  return pngSizes.get(file)
}
/** "assets/en/app-light.png" -> the alt text the landing pages give that picture (kept as written there). */
const IMG_ALT = new Map()
for (const f of ['index.html', 'ko/index.html'])
  for (const m of readFileSync(join(SITE, f), 'utf8').matchAll(/<img src="(?:\.\.\/)?(assets\/[^"]+)"[^>]*\salt="([^"]+)"/g)) if (!IMG_ALT.has(m[1])) IMG_ALT.set(m[1], m[2])

/**
 * Adds og:image:width/height/alt and the twitter card tags after a page's og:image, from its own og:title,
 * og:description and og:image. The size is read from the image file; the alt text is the one the landing
 * pages use for the same picture.
 */
function cardMeta(html, where) {
  const og = (p) => html.match(new RegExp(`<meta property="${p}" content="([^"]*)">`))?.[1]
  const [image, title, description] = [og('og:image'), og('og:title'), og('og:description')]
  if (!image || !image.startsWith(BASE_URL)) {
    warn(`${where}: no og:image under ${BASE_URL}`)
    return html
  }
  const rel = image.slice(BASE_URL.length)
  const size = pngSize(join(SITE, rel))
  const alt = IMG_ALT.get(rel)
  if (!size) warn(`${where}: og:image ${rel} is not a PNG in site/`)
  if (!alt) warn(`${where}: no alt text for og:image ${rel} (give it an <img alt> on a landing page)`)
  // A doc with no description of its own (one listed under "More") gets the docs index's plain line.
  const ko = /<html lang="ko"/.test(html)
  const cardDescription = description ?? (where.startsWith('docs/') ? (ko ? 'Inkling 문서' : 'Inkling documentation') : null)
  if (!cardDescription) warn(`${where}: no og:description for the twitter card`)
  const tags = [
    size && `<meta property="og:image:width" content="${size.width}">`,
    size && `<meta property="og:image:height" content="${size.height}">`,
    alt && `<meta property="og:image:alt" content="${alt}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${title ?? ''}">`,
    cardDescription && `<meta name="twitter:description" content="${cardDescription}">`,
    `<meta name="twitter:image" content="${image}">`,
  ].filter(Boolean)
  return html.replace(/^([ \t]*)(<meta property="og:image" content="[^"]*">)$/m, (all, indent) => [all, ...tags.map((t) => indent + t)].join('\n'))
}

// ---------------------------------------------------------------------------
// docs layout
// ---------------------------------------------------------------------------
function page({ lang, name, title, description, body, toc, mdHref }) {
  const ko = lang === 'ko'
  const isIndex = name === 'index' || name === 'index.ko'
  const pair = isIndex ? (ko ? 'index' : 'index.ko') : pairOf(name)
  const koHref = ko ? `${name}.html` : pair ? `${pair}.html` : '../ko/index.html'
  const enHref = ko ? (pair ? `${pair}.html` : '../index.html') : `${name}.html`
  const url = (n) => publicUrl(`docs/${n}.html`)
  const alternates = pair ? { [lang]: url(name), [ko ? 'en' : 'ko']: url(pair) } : null
  const docsIndex = ko ? 'index.ko.html' : 'index.html'
  const all = GROUPS.flatMap((g) => g.docs)
  return `<!doctype html>
<html lang="${lang}" class="no-js">
<head>
  ${head({
    lang,
    title: pageTitle(title, lang),
    description,
    canonical: url(name),
    alternates,
    ogImage: `${BASE_URL}assets/${ko ? 'ko' : 'en'}/app-light.png`,
    ogType: 'article',
    extra: mdHref ? `<link rel="alternate" type="text/markdown" href="${mdHref}" title="${ko ? '이 문서의 Markdown 원문' : 'This page as Markdown'}">` : '',
  })}
  <link rel="icon" href="../assets/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../assets/site.css">
  <script src="../assets/site.js" defer></script>
</head>
<body class="docs-body">
<a class="skip" href="#main">${ko ? '본문으로 건너뛰기' : 'Skip to content'}</a>
<header class="top">
  <div class="wrap wide">
    <a class="brand" href="${ko ? '../ko/index.html' : '../index.html'}"><img src="../assets/icon.svg" alt="" width="28" height="28"><span>Inkling</span></a>
    <nav class="nav" aria-label="${ko ? '주 메뉴' : 'Main'}">
      <a class="hide-sm" href="${ko ? '../ko/tour/index.html' : '../tour/index.html'}">${ko ? '둘러보기' : 'Tour'}</a>
      <a href="${docsIndex}"${isIndex ? ' aria-current="page"' : ''}>${ko ? '문서' : 'Docs'}</a>
      <a class="hide-sm" href="${GH}">GitHub</a>
      ${langSwitch(lang, koHref, enHref)}
    </nav>
  </div>
</header>
<div class="docs-layout${toc && toc.length > 1 ? ' has-toc' : ''}">
  <nav class="docs-side" aria-label="${ko ? '문서 목록' : 'Documentation'}">${sideNav(name, lang)}</nav>
  <main id="main" class="${isIndex ? 'doc-index' : 'prose'}">
    ${
      isIndex
        ? ''
        : `<details class="docs-pick"><summary>${ko ? '문서 목록' : 'All docs'}</summary><ul>${all
            .map(([n, l, , kl]) => {
              const d = docLink(n, lang)
              return `<li><a href="${d.href}">${esc(ko ? kl : l)}${d.en ? EN_MARK : ''}</a></li>`
            })
            .join('')}</ul></details>`
    }
    ${body}
  </main>
  ${
    toc && toc.length > 1
      ? `<nav class="docs-toc" aria-label="${ko ? '이 문서의 목차' : 'On this page'}" data-toc><h2>${ko ? '목차' : 'On this page'}</h2><ul>${toc.map((t) => `<li><a href="#${esc(t.id)}">${stripTags(t.html)}</a></li>`).join('')}</ul></nav>`
      : ''
  }
</div>
<footer class="foot">
  <div class="wrap wide">
    <span>Inkling ${esc(`v${VERSION}`)}</span>
    <nav aria-label="${ko ? '바닥글' : 'Footer'}">
      <a href="${GH}">GitHub</a>
      <a href="${GH}/blob/${BRANCH}/CHANGELOG.md">${ko ? '변경 기록' : 'Changelog'}</a>
      <a href="${GH}/tree/${BRANCH}/docs/adr">ADR</a>
      <a href="../llms.txt">llms.txt</a>
    </nav>
  </div>
</footer>
</body>
</html>
`
}

// ---------------------------------------------------------------------------
// landing pages: {{…}} placeholders
//   {{VERSION}}          v0.20.0 (from apps/server/package.json)
//   {{VERSION_NUMBER}}   0.20.0
//   {{DOCS_INDEX}}       the docs index in this page's language
//   {{DOC:NAME}}         href of a doc in this page's language (the Korean version on ko/ when it exists)
//   {{MD:NAME}}          the same doc's Markdown source (docs/NAME.ko.md or docs/NAME.md)
//   {{EN:NAME}}          on ko/: " (영어)" when the link above goes to an English doc, else nothing
//   {{FIG:name}}         a drawing from figures.mjs in this page's language
//   {{ICON:name}}        a small icon from figures.mjs
//   {{VERIFY}}           the search consoles' ownership tags that have a value (SITE_VERIFICATION)
//   {{SECTIONS}}         links to the page's sections, named by each section's kicker
//   {{#DEMO}}…{{/DEMO}}  kept, with {{DEMO_URL}} and {{DEMO_ROOT}} (the demo server's root) in it filled
//                        in, only when DEMO_URL is set; dropped otherwise. {{^DEMO}}…{{/DEMO}} is the
//                        opposite: kept only without DEMO_URL. Open a block at the end of an existing line
//                        so nothing is left behind. llms.txt uses the same markers.
//   {{#DEMO_TRIAL}}…{{/DEMO_TRIAL}}, {{^DEMO_TRIAL}}…{{/DEMO_TRIAL}}  the same for DEMO_TRIAL=1 (which
//                        needs DEMO_URL). Use them inside a DEMO block or alone; they do not nest in
//                        themselves.
// ---------------------------------------------------------------------------
const pick = (s, name, on) =>
  s.replace(new RegExp(`\\{\\{([#^])${name}\\}\\}([\\s\\S]*?)\\{\\{\\/${name}\\}\\}`, 'g'), (_, kind, inner) => ((kind === '#') === on ? inner : ''))
const demoBlocks = (s, url, root) => {
  const out = pick(pick(s, 'DEMO', Boolean(DEMO_URL)), 'DEMO_TRIAL', DEMO_TRIAL)
  // without DEMO_URL a stray {{DEMO_URL}} stays, so the unknown-placeholder check reports it
  return DEMO_URL ? out.replace(/\{\{DEMO_URL\}\}/g, url).replace(/\{\{DEMO_ROOT\}\}/g, root) : out
}
const verifyTags = () => Object.entries(SITE_VERIFICATION).filter(([, v]) => v).map(([n, v]) => `<meta name="${n}" content="${esc(v)}">`)
function sectionStrip(src, lang) {
  const links = [...src.matchAll(/<section class="block[^"]*" id="([a-z-]+)"[\s\S]*?<p class="kicker">([^<]+)<\/p>/g)].map(([, id, label]) => `<a href="#${id}">${label}</a>`)
  return `<nav class="sections" data-sections aria-label="${lang === 'ko' ? '이 쪽의 절' : 'Sections of this page'}"><div class="wrap">${links.join('')}</div></nav>`
}
function fillLanding(src, lang, prefix, where) {
  const out = demoBlocks(src, esc(DEMO_URL), esc(DEMO_ROOT))
    .replace(/\n[ \t]*\{\{VERIFY\}\}/g, () => verifyTags().map((t) => `\n  ${t}`).join(''))
    .replace(/\{\{SECTIONS\}\}/g, () => sectionStrip(src, lang))
    .replace(/\{\{FIG:([a-z]+)\}\}/g, (all, n) => figure(n, lang) ?? all)
    .replace(/\{\{ICON:([a-z]+)\}\}/g, (all, n) => iconSvg(n) ?? all)
    .replace(/\{\{VERSION\}\}/g, `v${VERSION}`)
    .replace(/\{\{VERSION_NUMBER\}\}/g, VERSION)
    .replace(/\{\{DOCS_INDEX\}\}/g, `${prefix}${lang === 'ko' ? 'index.ko.html' : 'index.html'}`)
    .replace(/\{\{DOC:([A-Z0-9.-]+)\}\}/g, (_, n) => {
      if (!hasDoc(n) && !hasDoc(`${n}.ko`)) warn(`${where}: no doc named ${n}`)
      return docLink(n, lang, prefix).href
    })
    .replace(/\{\{MD:([A-Z0-9.-]+)\}\}/g, (_, n) => docLink(n, lang, prefix).href.replace(/\.html$/, '.md'))
    .replace(/\{\{EN:([A-Z0-9.-]+)\}\}/g, (_, n) => (docLink(n, lang, prefix).en ? EN_MARK : ''))
  for (const m of out.matchAll(/\{\{[^}]*\}\}/g)) warn(`${where}: unknown placeholder ${m[0]}`)
  return out
}

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------
rmSync(OUT, { recursive: true, force: true })
mkdirSync(join(OUT, 'docs'), { recursive: true })
mkdirSync(join(OUT, 'ko'), { recursive: true })

writeFileSync(join(OUT, 'index.html'), cardMeta(fillLanding(readFileSync(join(SITE, 'index.html'), 'utf8'), 'en', 'docs/', 'index.html'), 'index.html'))
writeFileSync(join(OUT, 'ko', 'index.html'), cardMeta(fillLanding(readFileSync(join(SITE, 'ko', 'index.html'), 'utf8'), 'ko', '../docs/', 'ko/index.html'), 'ko/index.html'))
cpSync(join(SITE, 'assets'), join(OUT, 'assets'), { recursive: true, filter: (p) => !/\.DS_Store$/.test(p) })
{
  // llms.txt: the version, and the Korean docs that exist in this build
  const koDocs = [['README', 'README (Korean)', `${GH}/blob/${BRANCH}/README.ko.md`]]
  for (const n of [...SOURCES.keys()].filter(isKo).sort()) {
    const info = DOC_INFO.get(baseOf(n))
    koDocs.push([n, `${info ? info[3] : baseOf(n)} (${info ? info[1] : baseOf(n)}, Korean)`, `docs/${n}.md`])
  }
  const llms = demoBlocks(readFileSync(join(SITE, 'llms.txt'), 'utf8'), DEMO_URL, DEMO_ROOT)
    .replace(/\{\{VERSION\}\}/g, `v${VERSION}`)
    .replace('{{KO_DOCS}}', koDocs.map(([, label, href]) => `- [${label}](${href})`).join('\n'))
  for (const m of llms.matchAll(/\{\{[^}]*\}\}/g)) warn(`llms.txt: unknown placeholder ${m[0]}`)
  writeFileSync(join(OUT, 'llms.txt'), llms)
}
writeFileSync(join(OUT, '.nojekyll'), '')
for (const f of ['install.sh', 'install.ps1']) writeFileSync(join(OUT, f), readFileSync(join(REPO, 'deploy', f), 'utf8').replace(/\r\n/g, '\n'))

for (const name of SOURCES.keys()) {
  const { title, h1, html, toc } = renderDoc(name)
  const lang = isKo(name) ? 'ko' : 'en'
  const ko = lang === 'ko'
  const from = SOURCES.get(name)
  // The Markdown source next to the page: agents read it for far fewer tokens than the HTML.
  cpSync(join(REPO, from), join(OUT, 'docs', `${name}.md`))
  const info = DOC_INFO.get(baseOf(name))
  const description = info ? (ko ? info[4] : info[2]) || undefined : undefined
  const meta = `<p class="doc-meta"><a href="${name}.md" type="text/markdown">${ko ? 'Markdown 원문' : 'Markdown source'}</a><a href="${GH}/blob/${BRANCH}/${from}">${ko ? 'GitHub에서 보기' : 'View on GitHub'}</a><a href="${ko ? 'index.ko.html' : 'index.html'}">${ko ? '전체 문서' : 'All docs'}</a></p>`
  const group = GROUPS.find((g) => g.docs.some((d) => d[0] === baseOf(name)))
  // Page head: the group as a small label, the title, the one-line description, then where the text comes from.
  const top = `<header class="doc-head">${group ? `<p class="doc-kicker">${esc(ko ? group.ko : group.en)}</p>` : ''}${h1}${description ? `<p class="doc-desc">${esc(description)}</p>` : ''}<p class="doc-meta doc-meta-top">${ko ? '이 문서는 저장소의' : 'Rendered from'} <code>${esc(from)}</code>${ko ? '을 그대로 옮겼습니다.' : ' in the repository.'} <a href="${name}.md" type="text/markdown">${ko ? 'Markdown 원문' : 'Markdown source'}</a></p></header>`
  writeFileSync(join(OUT, 'docs', `${name}.html`), cardMeta(page({ lang, name, title, description, body: top + html + meta, toc, mdHref: `${name}.md` }), `docs/${name}.html`))
}

// docs indexes, English and Korean
for (const lang of ['en', 'ko']) {
  const ko = lang === 'ko'
  let body = ko
    ? `<h1>문서</h1><p>저장소의 <code>docs/</code> 폴더와 <code>deploy/DEPLOY.md</code>를 Inkling ${esc(`v${VERSION}`)} 기준으로 옮겼습니다. 한국어판이 없는 문서는 영어로 열립니다. 문서마다 Markdown 원문 링크가 있습니다.</p>`
    : `<h1>Documentation</h1><p>Rendered from the repository's <code>docs/</code> folder and <code>deploy/DEPLOY.md</code> for Inkling ${esc(`v${VERSION}`)}. Every page links its Markdown source.</p>`
  for (const g of GROUPS) {
    body += `<h2>${esc(ko ? g.ko : g.en)}</h2><div class="grid two">`
    for (const [n, label, d, kl, kd] of g.docs) {
      const link = docLink(n, lang)
      const desc = ko ? kd : d
      body += `<a class="card" href="${link.href}"><h3>${esc(ko ? kl : label)}${link.en ? EN_MARK : ''}</h3>${desc ? `<p>${esc(desc)}</p>` : ''}</a>`
    }
    body += '</div>'
  }
  body += `<h2>${ko ? 'GitHub에서' : 'On GitHub'}</h2><div class="grid two">`
  for (const [label, kl, url, koUrl] of EXTERNAL) {
    const en = ko && !koUrl
    body += `<a class="card" href="${ko && koUrl ? koUrl : url}"><h3>${esc(ko ? kl : label)}${en ? EN_MARK : ''}</h3></a>`
  }
  body += '</div>'
  const name = ko ? 'index.ko' : 'index'
  writeFileSync(
    join(OUT, 'docs', `${name}.html`),
    cardMeta(page({ lang, name, title: ko ? '문서' : 'Documentation', description: ko ? '내 컴퓨터나 내 서버에 설치해서 쓰는 팀 노트 Inkling의 문서 목록: 사용 설명서, MCP 연결, 서버 운영, REST API.' : 'Documentation of Inkling, self-hosted team notes with an MCP server: user guide, connecting agents, running a server, REST API.', body, toc: null }), `docs/${name}.html`),
  )
}

// ---------------------------------------------------------------------------
// tour: tour/index.html and ko/tour/index.html, with index.md next to each
// The words, the made-up note and the scenes live in assets/tour.js, which also runs the page. Here the
// same code prints every scene as text, so the page says everything without scripts and the scripts put
// the stage on top of it.
// ---------------------------------------------------------------------------
const tour = (() => {
  const scope = {}
  new Function('globalThis', readFileSync(join(SITE, 'assets', 'tour.js'), 'utf8'))(scope)
  return scope.InklingTour
})()

function tourPage(lang) {
  const ko = lang === 'ko'
  const t = tour.T[lang]
  const up = ko ? '../../' : '../'
  const home = ko ? '../index.html' : '../index.html'
  const inl = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>')
  const link = ([label, doc, enHash, koHash]) => {
    const d = docLink(doc, lang, `${up}docs/`)
    // the Korean docs keep English ids where the source has them, and Korean slugs elsewhere
    return { label, href: `${d.href}#${ko && !d.en ? koHash : enHash}`, en: d.en, md: `${d.href.replace(/\.html$/, '.md')}` }
  }
  const state = tour.create(lang)
  const scenes = tour.ORDER.map((id, i) => ({ id, n: i + 1, title: t.sc[id][0], does: t.sc[id][1], real: t.sc[id][2], links: (t.links[id] || []).map(link), text: tour.transcript(lang, id) }))
  const next = t.next.map(([title, text, doc]) => ({ title, text, ...docLink(doc, lang, `${up}docs/`) }))
  const canonical = publicUrl(`${ko ? 'ko/' : ''}tour/index.html`)

  const html = `<!doctype html>
<html lang="${lang}" class="no-js tour-page">
<head>
  ${head({
    lang,
    title: pageTitle(t.title, lang),
    description: t.lede,
    canonical,
    alternates: { ko: publicUrl('ko/tour/index.html'), en: publicUrl('tour/index.html') },
    ogImage: `${BASE_URL}assets/${ko ? 'ko' : 'en'}/app-light.png`,
    ogType: 'website',
    extra: `<link rel="alternate" type="text/markdown" href="index.md" title="${ko ? '이 쪽의 Markdown 원문' : 'This page as Markdown'}">`,
  })}
  <link rel="icon" href="${up}assets/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${up}assets/site.css">
  <script src="${up}assets/site.js" defer></script>
  <script src="${up}assets/tour.js" defer></script>
</head>
<body>
<a class="skip" href="#main">${ko ? '본문으로 건너뛰기' : 'Skip to content'}</a>
<header class="top">
  <div class="wrap">
    <a class="brand" href="${home}"><img src="${up}assets/icon.svg" alt="" width="28" height="28"><span>Inkling</span></a>
    <nav class="nav" aria-label="${ko ? '주 메뉴' : 'Main'}">
      <a class="hide-sm" href="index.html" aria-current="page">${esc(t.title)}</a>
      <a href="${up}docs/${ko ? 'index.ko.html' : 'index.html'}">${ko ? '문서' : 'Docs'}</a>
      <a class="hide-sm" href="${GH}">GitHub</a>
      ${langSwitch(lang, ko ? 'index.html' : '../ko/tour/index.html', ko ? '../../tour/index.html' : 'index.html')}
    </nav>
  </div>
</header>
<main id="main" class="tour">
  <div class="wrap">
    <p class="tour-notice" role="note">${esc(t.notice)}</p>
    <header class="tour-head">
      <p class="doc-kicker">${esc(t.title)}</p>
      <h1>${esc(t.h1)}</h1>
      <p class="lede">${esc(t.lede)}</p>
      <p class="tour-made">${esc(t.made)} <a href="index.md" type="text/markdown">${esc(t.mdNote)}</a></p>
    </header>
    <div data-tour>
      <section class="tour-start">
        <h2>${esc(t.startTitle)}</h2>
        <p>${esc(t.startText)}</p>
        <pre><code>${esc(tour.pageMd(state))}</code></pre>
      </section>
${scenes
  .map(
    (s) => `      <section class="tour-sc" id="scene-${s.id}" data-sc="${s.id}">
        <h2><span class="tour-n">${s.n}</span>${esc(s.title)}</h2>
        <p class="tour-does">${inl(s.does)}</p>
        <p class="tour-label">${esc(t.scriptLabel)}</p>
        <pre class="tour-script"><code>${esc(s.text)}</code></pre>
        <p class="tour-real">${inl(s.real)} ${s.links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>${l.en ? EN_MARK : ''}`).join(' · ')}</p>
      </section>`,
  )
  .join('\n')}
    </div>
    <section class="tour-next" aria-labelledby="tour-next">
      <h2 id="tour-next">${esc(t.nextTitle)}</h2>
      <div class="grid two">${next.map((n) => `<a class="card" href="${n.href}"><h3>${esc(n.title)}${n.en ? EN_MARK : ''}</h3><p>${esc(n.text)}</p></a>`).join('')}</div>
    </section>
  </div>
</main>
<footer class="foot">
  <div class="wrap">
    <span>Inkling ${esc(`v${VERSION}`)}</span>
    <nav aria-label="${ko ? '바닥글' : 'Footer'}">
      <a href="${GH}">GitHub</a>
      <a href="${up}docs/${ko ? 'index.ko.html' : 'index.html'}">${ko ? '문서' : 'Docs'}</a>
      <a href="${up}llms.txt">llms.txt</a>
    </nav>
  </div>
</footer>
</body>
</html>
`
  const md = [
    `# ${t.h1}`,
    `> ${t.notice}`,
    t.lede,
    t.made,
    `## ${t.startTitle}`,
    t.startText,
    '```markdown\n' + tour.pageMd(state) + '\n```',
    ...scenes.flatMap((s) => [`## ${s.n}. ${s.title}`, s.does, '```text\n' + s.text + '\n```', s.real, s.links.map((l) => `- [${l.label}](${l.md})`).join('\n')]),
    `## ${t.nextTitle}`,
    next.map((n) => `- [${n.title}](${n.href.replace(/\.html$/, '.md')}): ${n.text}`).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
  return { html, md: md + '\n' }
}
for (const lang of ['en', 'ko']) {
  const dir = join(OUT, lang === 'ko' ? 'ko' : '', 'tour')
  mkdirSync(dir, { recursive: true })
  const { html, md } = tourPage(lang)
  writeFileSync(join(dir, 'index.html'), cardMeta(html, `${lang === 'ko' ? 'ko/' : ''}tour/index.html`))
  writeFileSync(join(dir, 'index.md'), md)
}

// ---------------------------------------------------------------------------
// 404.html: GitHub Pages answers every missing address, at any depth, with this file. Every link, the
// stylesheet and the icon are therefore absolute (BASE_URL), and it says the same thing in both languages.
// ---------------------------------------------------------------------------
{
  const B = BASE_URL
  const html = `<!doctype html>
<html lang="en" class="no-js">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Page not found · Inkling</title>
  <meta name="robots" content="noindex">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#191919" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="${B}assets/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${B}assets/site.css">
  <script src="${B}assets/site.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap">
    <a class="brand" href="${B}index.html"><img src="${B}assets/icon.svg" alt="" width="28" height="28"><span>Inkling</span></a>
    <nav class="nav" aria-label="Main">
      <a class="hide-sm" href="${B}tour/index.html">Tour</a>
      <a href="${B}docs/index.html">Docs</a>
      <a class="hide-sm" href="${GH}">GitHub</a>
    </nav>
  </div>
</header>
<main id="main" class="notfound">
  <div class="wrap">
    <section class="nf" aria-labelledby="nf-en">
      <p class="doc-kicker">404</p>
      <h1 id="nf-en">Page not found</h1>
      <p>There is no page at this address.</p>
      <nav class="cta" aria-label="Where to go"><a class="btn primary" href="${B}index.html">Home</a><a class="btn" href="${B}docs/index.html">Docs</a><a class="btn" href="${B}tour/index.html">Tour</a></nav>
    </section>
    <section class="nf" lang="ko" aria-labelledby="nf-ko">
      <h2 id="nf-ko">없는 페이지입니다</h2>
      <p>이 주소에는 페이지가 없습니다.</p>
      <nav class="cta" aria-label="갈 곳"><a class="btn primary" href="${B}ko/index.html">첫 화면</a><a class="btn" href="${B}docs/index.ko.html">문서</a><a class="btn" href="${B}ko/tour/index.html">둘러보기</a></nav>
    </section>
  </div>
</main>
<footer class="foot">
  <div class="wrap">
    <span>Inkling ${esc(`v${VERSION}`)}</span>
    <nav aria-label="Footer">
      <a href="${GH}">GitHub</a>
      <a href="${B}llms.txt">llms.txt</a>
    </nav>
  </div>
</footer>
</body>
</html>
`
  writeFileSync(join(OUT, '404.html'), html)
}

// ---------------------------------------------------------------------------
// sitemap.xml: every HTML page but 404.html, at its canonical address, with the hreflang pairs the page
// itself declares. No robots.txt: crawlers read it at the host root only, and this site lives under /inkling/. The one
// at the root (https://prove1352.github.io/robots.txt, kept in a repository of its own) names this sitemap.
// ---------------------------------------------------------------------------
{
  const walkHtml = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walkHtml(join(dir, f)) : f.endsWith('.html') ? [join(dir, f)] : []))
  const urls = walkHtml(OUT)
    .map((f) => relative(OUT, f).split(/[\\/]/).join('/'))
    .filter((r) => r !== '404.html')
    .sort()
    .map((r) => {
      const s = readFileSync(join(OUT, r), 'utf8')
      const loc = publicUrl(r)
      const canonical = s.match(/<link rel="canonical" href="([^"]+)">/)?.[1]
      if (canonical !== loc) warn(`sitemap: ${r} has canonical ${canonical ?? '(none)'}, expected ${loc}`)
      const alts = [...s.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(([, l, h]) => `    <xhtml:link rel="alternate" hreflang="${esc(l)}" href="${esc(h)}"/>`)
      return `  <url>\n    <loc>${esc(loc)}</loc>\n${alts.map((a) => a + '\n').join('')}  </url>`
    })
  writeFileSync(
    join(OUT, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`,
  )
}

// ---------------------------------------------------------------------------
// check local links and anchors in the output
// ---------------------------------------------------------------------------
function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}
const files = walk(OUT)
const htmlFiles = files.filter((f) => f.endsWith('.html'))
const idsOf = new Map()
const idsFor = (file) => {
  if (!idsOf.has(file)) {
    const ids = new Set()
    const s = readFileSync(file, 'utf8')
    for (const m of s.matchAll(/\sid="([^"]+)"/g)) ids.add(decode(m[1]))
    idsOf.set(file, ids)
  }
  return idsOf.get(file)
}
for (const file of htmlFiles) {
  // Comments are not live references.
  const s = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  const where = relative(OUT, file)
  for (const m of s.matchAll(/\s(href|src|srcset|poster)="([^"]*)"/g)) {
    const raw = decode(m[2])
    // An absolute address on this site (404.html, canonical and hreflang links) must name a built file.
    if (raw.startsWith(BASE_URL)) {
      const rel = raw.slice(BASE_URL.length).split('#')[0]
      if (/(^|\/)index\.html$/.test(rel) && where !== '404.html') warn(`${where}: ${raw} has another address, ${publicUrl(rel)}`)
      const t = join(OUT, /(^|\/)$/.test(rel) ? `${rel}index.html` : rel)
      if (!existsSync(t) || statSync(t).isDirectory()) warn(`${where}: missing ${raw}`)
      continue
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue
    const [path, hash] = raw.split('#')
    if (path.startsWith('/')) {
      warn(`${where}: root-relative link ${raw} (breaks under /inkling/ and file://)`)
      continue
    }
    const target = path ? resolve(dirname(file), path) : file
    if (!existsSync(target)) {
      warn(`${where}: missing ${raw}`)
      continue
    }
    if (statSync(target).isDirectory()) {
      warn(`${where}: link to a folder ${raw} (name the file, e.g. index.html)`)
      continue
    }
    if (hash && target.endsWith('.html') && !idsFor(target).has(decodeURIComponent(hash))) warn(`${where}: missing anchor ${raw}`)
  }
}
// A search console that no longer finds its tag drops the site.
for (const f of ['index.html', 'ko/index.html']) {
  const s = readFileSync(join(OUT, f), 'utf8')
  if (!SITE_VERIFICATION['google-site-verification']) warn(`${f}: no google-site-verification value`)
  for (const t of verifyTags()) if (!s.includes(t)) warn(`${f}: missing ${t}`)
}
// Links in llms.txt are relative to the site root.
for (const m of readFileSync(join(OUT, 'llms.txt'), 'utf8').matchAll(/\]\(([^)]+)\)/g)) {
  const raw = m[1]
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) continue
  const target = join(OUT, raw.split('#')[0])
  if (!existsSync(target) || statSync(target).isDirectory()) warn(`llms.txt: missing ${raw}`)
}

const pictures = files.filter((f) => /\.(png|webp)$/.test(f))
const big = pictures.filter((f) => statSync(f).size > 500 * 1024)
for (const f of big) warn(`large image ${relative(OUT, f)} (${Math.round(statSync(f).size / 1024)} KB)`)

console.log(`built ${relative(REPO, OUT)} for v${VERSION}: ${htmlFiles.length} pages, ${pictures.length} images`)
if (warnings.length) {
  console.log(`\n${warnings.length} warning(s):`)
  for (const w of warnings) console.log(`  - ${w}`)
  if (process.argv.includes('--strict')) process.exit(1)
}
