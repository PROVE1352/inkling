import { eq, sql } from 'drizzle-orm'
import type { CollectionField } from '@inkling/shared'
import { readSectionBlocks } from '../context/sectionSource'
import { db } from '../db/index'
import { workspaces } from '../db/schema'
import type { Locale } from '../i18n'
import { findVisiblePage } from '../pageDto'
import { seedExampleQuestion } from '../questions'
import { EXAMPLE_CONNECTION, seedExampleSuggestions } from '../suggestions'
import { compileSpec } from '../templates/builtins'
import type { SpecNode } from '../templates/builtins'
import { instantiateTree } from '../templates/structure'
import type { TNode } from '../templates/structure'
import { wallClock } from '../templates/variables'
import { updateState } from './state'

/**
 * What a trial account starts with (docs/adr/3260-*): a small workspace about getting ready for a hackathon, with one suggested edit and one
 * question to decide on. Everybody else gets the sample page (onboarding/sample.ts).
 *
 * Nothing here pretends that an AI is at work: there are no goals, claims or changes of agents, the two names say that they are examples, and
 * the rows carry EXAMPLE_CONNECTION, which Team agents, the timeline and the inboxes leave out.
 */

interface Example {
  workspace: string
  pages: SpecNode[]
  suggestion: { page: number; heading: string; markdown: string; via: string }
  question: { page: number; heading: string; text: string; options: string[]; client: string }
}

const TOPIC = 0
const CRITERIA = 1

const row = (title: string, status: string): SpecNode => ({ kind: 'doc', title, props: { status } })

const statusField = (name: string, todo: string, doing: string, done: string): CollectionField => ({
  id: 'status',
  name,
  type: 'select',
  options: [
    { id: 'todo', name: todo, color: 'gray' },
    { id: 'doing', name: doing, color: 'blue' },
    { id: 'done', name: done, color: 'green' },
  ],
})

/** The pages in the order of the sidebar. Short, and something one would write: this is the first thing a visitor reads. */
export function trialExample(locale: Locale): Example {
  if (locale === 'ko') {
    return {
      workspace: '해커톤 준비',
      pages: [
        {
          kind: 'doc',
          title: '주제 정하기',
          md: `## 한 문장 소개

학생들이 시험을 준비하는 과정에서 자주 놓치게 되는 여러 가지 조건들을 미리 정리하여 알려 주는 서비스

## 정한 것

- 대상은 대학교 1, 2학년
- 첫 과목은 이산수학
`,
        },
        {
          kind: 'doc',
          title: '심사 기준 정리',
          md: `100점 만점에 심사위원 3명의 평균으로 정한다.

## 배점

| 기준 | 배점 | 준비할 것 |
| --- | --- | --- |
| 문제 정의 | 30 | 누가 언제 불편한지 한 문장으로 |
| 완성도 | 40 | 처음부터 끝까지 동작하는 기능 하나 |
| 발표 | 30 | 시연 1분, 예상 질문 3개 |

## 확인할 것

발표 시간은 5분이고, 넘기면 중간에 끊는다.
`,
        },
        {
          kind: 'collection',
          title: '할 일',
          fields: [statusField('상태', '할 일', '진행 중', '완료')],
          views: [
            { name: '표', type: 'table', config: {} },
            { name: '보드', type: 'board', config: { groupByFieldId: 'status' } },
          ],
          children: [row('주제 확정', 'doing'), row('발표 자료 만들기', 'todo'), row('시연 영상 찍기', 'todo'), row('예상 질문 정리', 'todo'), row('참가 신청', 'done')],
        },
        {
          kind: 'doc',
          title: '발표 대본',
          md: `첫 30초에 문제부터 보여 준다.

## 여는 말

시험을 망친 이유가 공부를 안 해서가 아니라 조건 하나를 놓쳐서였던 적이 있으신가요?

## 시연

1. 이산수학 단원을 고른다
2. 자주 틀리는 조건 3개를 보여 준다
3. 예제 문제로 바로 확인한다
`,
        },
      ],
      suggestion: { page: TOPIC, heading: '한 문장 소개', markdown: '시험에서 자주 틀리는 조건을 미리 알려 주는 도구', via: 'Claude Code 예시' },
      question: { page: CRITERIA, heading: '확인할 것', text: '발표 시간도 심사 기준에 넣을까요?', options: ['심사 기준에 넣기', '발표 대본에만 적기'], client: 'Codex 예시' },
    }
  }
  return {
    workspace: 'Hackathon prep',
    pages: [
      {
        kind: 'doc',
        title: 'Pick a topic',
        md: `## In one sentence

A service that gathers and explains in advance the various conditions that students tend to overlook in the process of preparing for their exams

## Decided

- For first and second year students
- The first subject is discrete math
`,
      },
      {
        kind: 'doc',
        title: 'Judging criteria',
        md: `Out of 100 points, the average of 3 judges.

## Points

| Criterion | Points | What to prepare |
| --- | --- | --- |
| Problem | 30 | Who has it and when, in one sentence |
| Working product | 40 | One feature that works from start to end |
| Pitch | 30 | A one-minute demo, answers to 3 likely questions |

## To keep in mind

The pitch is 5 minutes. After that we are cut off.
`,
      },
      {
        kind: 'collection',
        title: 'To do',
        fields: [statusField('Status', 'To do', 'In progress', 'Done')],
        views: [
          { name: 'Table', type: 'table', config: {} },
          { name: 'Board', type: 'board', config: { groupByFieldId: 'status' } },
        ],
        children: [row('Settle the topic', 'doing'), row('Make the slides', 'todo'), row('Record the demo', 'todo'), row('List likely questions', 'todo'), row('Sign up for the event', 'done')],
      },
      {
        kind: 'doc',
        title: 'Pitch script',
        md: `Show the problem in the first 30 seconds.

## Opening

Have you ever lost points on an exam not because you had not studied, but because you missed one condition?

## Demo

1. Pick a chapter of discrete math
2. Show the 3 conditions people miss most
3. Check them on a practice problem
`,
      },
    ],
    suggestion: { page: TOPIC, heading: 'In one sentence', markdown: 'A tool that points out the exam conditions students miss most', via: 'Claude Code example' },
    question: { page: CRITERIA, heading: 'To keep in mind', text: 'Should the time limit go into the criteria too?', options: ['Add it to the criteria', 'Only in the pitch script'], client: 'Codex example' },
  }
}

/** Test hook: replaces the example (e.g. a heading that does not exist, to make a part of it fail). */
export const trialExampleHooks: { example: ((locale: Locale) => Example) | null } = { example: null }

/** The pages as they are written, made once per language: turning Markdown into blocks is the slow part. */
const trees = new Map<Locale, Promise<TNode>>()
function treeOf(ex: Example, locale: Locale): Promise<TNode> {
  const root: SpecNode = { kind: 'folder', title: ex.workspace, children: ex.pages }
  if (trialExampleHooks.example) return compileSpec(root)
  let p = trees.get(locale)
  if (!p) {
    p = compileSpec(root)
    trees.set(locale, p)
    p.catch(() => trees.delete(locale))
  }
  return p
}

/**
 * Fills the workspace a trial account just got and names it after what is in it. Returns the first page. Throws when the pages could not be made:
 * then there are none. Without its suggestion or its question the rest stands, and the failure is logged.
 */
export async function createTrialExample(a: { userId: string; userName: string; workspaceId: string; locale: Locale }): Promise<string> {
  const ex = (trialExampleHooks.example ?? trialExample)(a.locale)
  const { pages } = await instantiateTree({
    root: structuredClone(await treeOf(ex, a.locale)),
    rootless: true,
    unlogged: true,
    workspaceId: a.workspaceId,
    parentId: null,
    scope: 'shared',
    role: 'owner',
    userId: a.userId,
    ctx: { title: ex.workspace, author: a.userName, workspace: ex.workspace, locale: a.locale, now: wallClock(new Date()), inputs: {} },
    rootTitle: ex.workspace,
  })
  const top = pages.filter((p) => !p.parentId).map((p) => p.id)
  const ids = pages.map((p) => p.id)
  await updateState(a.userId, (s) => ({ ...s, samples: { ...(s.samples ?? {}), [a.workspaceId]: { root: top[0], ids, at: new Date().toISOString(), home: true } } }))
  // made in one moment: a few milliseconds apart, the list of pages edited last has them in the order of the sidebar, each database with its rows
  await db.execute(sql`
    UPDATE pages p SET updated_at = p.updated_at - x.n * interval '1 millisecond' FROM unnest(${`{${ids.join(',')}}`}::uuid[]) WITH ORDINALITY AS x(id, n) WHERE p.id = x.id
  `)
  await db.update(workspaces).set({ name: ex.workspace }).where(eq(workspaces.id, a.workspaceId))
  const made = await Promise.allSettled([suggest(a.userId, top, ex.suggestion), ask(a.userId, top, ex.question)])
  for (const r of made) if (r.status === 'rejected') console.error('[inkling] onboarding: a part of the trial example failed', r.reason)
  return top[0]
}

async function suggest(userId: string, top: string[], s: Example['suggestion']): Promise<void> {
  const page = await findVisiblePage(top[s.page], userId)
  if (!page) throw new Error('trial example: page not found')
  await seedExampleSuggestions({ userId, page, via: s.via, items: [{ ref: s.heading, mode: 'replace', markdown: s.markdown }] })
}

async function ask(userId: string, top: string[], q: Example['question']): Promise<void> {
  const found = await readSectionBlocks(top[q.page], q.heading)
  // the paragraph under the heading; a comment stands beside a block
  const block = found.found ? (found.blocks[1] ?? found.blocks[0]) : undefined
  if (!block?.id) throw new Error(`trial example: section "${q.heading}" not found`)
  await seedExampleQuestion({ userId, pageId: top[q.page], blockId: block.id, connection: EXAMPLE_CONNECTION, client: q.client, body: q.text, options: q.options })
}
