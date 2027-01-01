// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// "Which AI do you use?" after an invite link (docs/adr/3270-*), rendered without a browser; and what is copied to invite somebody.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { setLocaleChoice, t } from '../i18n'
import { inviteMessage } from '../lib/clipboard'
import { agentWaitMs } from '../onboarding/api'
import { connectAiPath } from '../onboarding/firstSteps'
import { ConnectAiView } from './ConnectAi'

const ws = { id: 'w1', name: '해커톤 준비', icon: null }
const origin = 'https://notes.example.com'
const render = (props = {}) =>
  renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(ConnectAiView, { ws, origin, app: null, connected: false, waiting: true, task: undefined, handheld: false, windows: false, onPick() {}, onLeave() {}, ...props })),
  )
const plain = (s) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
const copied = (html) => [...html.matchAll(/data-testid="connect-ai-text">([\s\S]*?)<\/pre>/g)].map((m) => plain(m[1]))
const text = (html) => plain(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ')

describe('after an invite link', () => {
  setLocaleChoice('ko')
  after(() => setLocaleChoice('en'))

  it('first the apps, and a way on without any', () => {
    const html = render()
    assert.match(html, /data-step="pick"/)
    assert.equal(text(html).trim(), '해 해커톤 준비 어떤 AI를 쓰세요? Claude Code Codex Cursor ChatGPT Claude 다른 AI AI 없이 시작')
    assert.equal(html.match(/<button/g).length, 7)
  })

  it('what cannot connect to this server says why and is no button', () => {
    const html = render({ origin: 'http://localhost:3000' })
    assert.equal(html.match(/<button/g).length, 5)
    assert.equal(html.match(/인터넷에서 열리지 않아/g).length, 2)
  })

  it('one way for each app', () => {
    const one = (app, props = {}) => copied(render({ app, ...props }))[0]
    assert.equal(one('claude-code'), 'claude mcp add --scope user --transport http inkling https://notes.example.com/mcp && claude mcp login inkling')
    assert.match(one('claude-code', { windows: true }), /; if \(\$\?\) \{ claude mcp login inkling \}$/)
    assert.match(text(render({ app: 'claude-code', windows: true })), /PowerShell/)
    assert.equal(one('codex'), 'codex mcp add inkling --url https://notes.example.com/mcp')
    for (const app of ['chatgpt', 'claude-ai', 'generic']) assert.deepEqual(copied(render({ app })), ['https://notes.example.com/mcp'], app)
    assert.match(render({ app: 'cursor' }), /href="cursor:\/\/anysphere/)
    assert.match(render({ app: 'chatgpt' }), /href="https:\/\/chatgpt\.com\/plugins"/)
    assert.match(render({ app: 'claude-ai' }), /href="https:\/\/claude\.ai\/customize\/connectors"/)
  })

  it('it waits, and the older way is folded', () => {
    const html = render({ app: 'claude-code' })
    assert.match(html, /role="status"[^>]*>연결을 기다리는 중/)
    assert.match(html, /<details(?![^>]* open)[^>]*>[\s\S]*Authenticate/)
    assert.doesNotMatch(render({ app: 'claude-code', waiting: false }), /기다리는 중/)
  })

  it('a phone has no terminal: the link of this screen, for a computer', () => {
    for (const app of ['claude-code', 'codex', 'cursor']) {
      const html = render({ app, handheld: true })
      assert.deepEqual(copied(html), [`${origin}/w/w1/connect-ai?app=${app}`])
      assert.match(text(html), /컴퓨터에서 이 링크를 열어/)
    }
    assert.deepEqual(copied(render({ app: 'claude-ai', handheld: true })), ['https://notes.example.com/mcp'])
  })

  it('connected: a first task, of the board when it has one', () => {
    const html = render({ app: 'claude-code', connected: true, task: { board: { id: 'b', title: '에이전트 작업 보드\n(1월)' } } })
    assert.match(html, /role="status"[^>]*>[\s\S]*Claude Code가 연결되었습니다/)
    assert.deepEqual(copied(html), ['Inkling의 ‘에이전트 작업 보드 (1월)’에서 아직 아무도 맡지 않은 일 하나를 골라 시작해 줘'])
    assert.deepEqual(copied(render({ connected: true, task: { board: null } })), ['Inkling의 ‘해커톤 준비’ 워크스페이스를 읽고 지금 무엇을 하고 있는지 정리해 줘'])
    assert.match(text(render({ connected: true, task: { board: null } })), /AI가 연결되었습니다/)
    assert.deepEqual(copied(render({ connected: true })), [], 'not before it is known')
  })

  it('English', () => {
    setLocaleChoice('en')
    try {
      assert.match(text(render()), /Which AI do you use\? Claude Code Codex Cursor ChatGPT Claude Another AI Start without AI/)
      assert.match(text(render({ app: 'codex' })), /Connect Codex Paste this into a terminal\./)
      // `codex mcp add` replaces an entry of the same name without asking
      assert.match(text(render({ app: 'codex' })), /already has an inkling, this address replaces it/)
      assert.doesNotMatch(text(render({ app: 'claude-code' })), /replaces it/)
    } finally {
      setLocaleChoice('ko')
    }
  })

  it('its address keeps the app', () => {
    assert.equal(connectAiPath('w1'), '/w/w1/connect-ai')
    assert.equal(connectAiPath('w1', 'codex'), '/w/w1/connect-ai?app=codex')
  })

  it('asks the server every 5 seconds, after ten minutes twice a minute', () => {
    assert.deepEqual([0, 599_000, 600_000, 86_400_000].map(agentWaitMs), [5_000, 5_000, 30_000, 30_000])
  })

  it('the invitation: a line for the person, the link alone on the next', () => {
    const had = globalThis.location
    globalThis.location = { origin }
    try {
      assert.equal(inviteMessage(t('members.inviteMessage', { name: ws.name }), 'ABC'), '해커톤 준비에 초대합니다. 들어와서 쓰는 AI를 연결해 주세요.\nhttps://notes.example.com/join/ABC')
    } finally {
      globalThis.location = had
    }
  })
})
