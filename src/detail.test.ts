import { assert, test } from 'orca/testing'
import { createBoardReader, type Known } from './board'
import { buildDetail, createWorkerReader, type WorkerRun } from './detail'
import type { OpenTask } from './protocol'
import type { ItemEvent } from './steps'

const MIN = 60_000
const T0 = 1_800_000_000_000
const at = (minute: number) => T0 + minute * MIN
const plan = (...lines: string[]) => `## 단계\n${lines.map((line) => `- ${line}`).join('\n')}`

const event = (id: string, minute: number, kind: string, data: Record<string, unknown>, by = 'bot') =>
  ({ id, kind, at: at(minute), data, actor: { kind: by } }) as ItemEvent
const worker = (more: Partial<WorkerRun> = {}): WorkerRun => ({
  id: 'ctx_1',
  title: '조사',
  model: 'claude-opus-5-5',
  agent: 'claude',
  sessionId: 's1',
  here: true,
  workspace: null,
  terminal: null,
  shared: false,
  startedAt: at(1),
  endedAt: at(4),
  outcome: 'succeeded',
  report: { subject: '끝남', body: '끝남\n자세한 보고' },
  ...more
})
const task = { id: 'u1', status: 'in_progress' } as OpenTask

const EVENTS = [
  event('e1', 0, 'made', { status: 'planned', title: '처음 제목', description: plan('[ ] 조사 (10분, 진행 중)', '[ ] 시험 (5분)') }),
  event('e2', 1, 'status', { from: 'planned', to: 'in_progress' }),
  event('e3', 5, 'commented', { text: '질문 전문', ask: { context: '배경 설명', questions: [{ prompt: '이대로 할까요?' }] } }),
  event('e4', 5, 'status', { from: 'in_progress', to: 'needs_you' }),
  event('e5', 15, 'commented', { text: '네', answers: 'e3' }, 'owner'),
  event('e6', 15, 'status', { from: 'needs_you', to: 'in_progress', cause: 'answer' }),
  event('e7', 16, 'edited', { fields: { description: { to: plan('[x] 조사 (10분)', '[ ] 시험 (5분, 진행 중)') } } }),
  event('e8', 17, 'commented', { text: '첫 줄\n둘째 줄' })
]

test('생성, 단계, 워커, 질문과 답, 댓글을 시간순으로 늘어놓는다', () => {
  const { timeline } = buildDetail(task, null, EVENTS, [worker()], at(30))
  assert.deepEqual(
    timeline.map((entry) => [(entry.at - T0) / MIN, entry.kind, entry.title]),
    [
      [0, 'made', '처음 제목'],
      [0, 'step_start', '조사'],
      [1, 'status', '시작 전 → 진행 중'],
      [1, 'worker_start', '조사'],
      [4, 'worker_end', '조사'],
      [5, 'question', '이대로 할까요?'],
      [15, 'answer', '네'],
      [16, 'step_done', '조사'],
      [16, 'step_start', '시험'],
      [17, 'comment', '첫 줄']
    ]
  )
  const find = (kind: string) => timeline.find((entry) => entry.kind === kind)
  // 시작 전 1분과 답을 기다린 10분은 걸린 시간이 아니다.
  assert.equal((find('step_done') as { minutes: number }).minutes, 5)
  assert.equal(find('question')?.text, '배경 설명')
  assert.equal(find('comment')?.text, '첫 줄\n둘째 줄')
  assert.equal((find('answer') as { by: string }).by, '사용자')
  assert.equal((find('worker_end') as { result: string }).result, '끝남')
  // 시작과 끝은 제목이 아니라 속한 일로 짝짓는다
  assert.deepEqual(['step_start', 'step_done', 'worker_start', 'worker_end', 'question', 'answer', 'comment'].map((kind) => find(kind)?.of), ['조사#0', '조사#0', 'ctx_1', 'ctx_1', 'e3', 'e3', undefined])
})

test('일한 시간과 답을 기다린 시간을 나눈다', () => {
  const detail = buildDetail(task, null, EVENTS, [], at(30))
  assert.equal(detail.startedAt, at(1))
  assert.equal(detail.waitedMinutes, 10)
  const before = buildDetail(task, null, EVENTS.slice(0, 1), [], at(30))
  assert.equal(before.startedAt, null)
})

test('실패한 워커, 예상을 넘긴 단계, 질문만 이슈로 꼽는다', () => {
  const runs = [worker(), worker({ id: 'ctx_2', outcome: 'failed', startedAt: at(20), endedAt: at(21) })]
  const { issues } = buildDetail(task, null, EVENTS, runs, at(30))
  assert.deepEqual(issues, [
    { kind: 'question', at: at(5), title: '이대로 할까요?', open: false, answer: '네', minutes: 10 },
    { kind: 'step_late', at: at(16), title: '시험', estimate: 5, minutes: 14 },
    { kind: 'worker_failed', at: at(21), title: '조사' }
  ])
  const words = [EVENTS[0], event('e9', 2, 'commented', { text: '실패와 오류가 많음' })]
  assert.deepEqual(buildDetail(task, null, words, [], at(3)).issues, [])
})

test('끝나지 않고 미뤄진 단계도 진행 중이던 시간으로 늦음을 판별한다', () => {
  const events = [
    event('e1', 0, 'made', { status: 'in_progress', title: '제목', description: plan('[ ] 설치 (5분, 진행 중)') }),
    event('e2', 45, 'edited', { fields: { description: { to: plan('[ ] 수정 (40분, 진행 중)', '[ ] 설치 (5분)') } } })
  ]
  const { spans, left, issues } = buildDetail(task, null, events, [], at(50))
  assert.deepEqual(spans.map(({ name, end, minutes }) => [name, end, minutes]), [['설치', 'changed', 45], ['수정', 'now', 5]])
  assert.deepEqual(left, [{ name: '설치', estimate: 5 }])
  assert.deepEqual(issues, [{ kind: 'step_late', at: at(45), title: '설치', estimate: 5, minutes: 45 }])
})

test('답을 기다린 구간을 알리고, 지금 기다리면 끝을 비운다', () => {
  assert.deepEqual(buildDetail(task, null, EVENTS, [], at(30)).waits, [{ from: at(5), to: at(15) }])
  assert.deepEqual(buildDetail(task, 'e3', EVENTS.slice(0, 4), [], at(9)).waits, [{ from: at(5), to: null }])
})

test('아직 답이 없는 질문만 열려 있다고 알린다', () => {
  const waiting = { ...task, status: 'needs_you' } as OpenTask
  const open = buildDetail(waiting, 'e3', EVENTS.slice(0, 4), [], at(9))
  assert.deepEqual(open.issues[0], {
    kind: 'question', at: at(5), title: '이대로 할까요?', open: true, answer: null, minutes: 4
  })
  // 답 없이 다시 일을 시작한 질문은 기다리는 중이 아니다.
  const moved = buildDetail(task, null, [...EVENTS.slice(0, 4), EVENTS[5]], [], at(20))
  assert.equal((moved.issues[0] as { open: boolean }).open, false)
  assert.equal((moved.issues[0] as { minutes: number }).minutes, 10)
})

test('답 없이 다음 질문으로 바뀐 질문은 그때까지만 기다린 것으로 센다', () => {
  const events = [...EVENTS.slice(0, 4), event('e9', 8, 'commented', { text: '다시', ask: {} })]
  const waiting = { ...task, status: 'needs_you' } as OpenTask
  const { issues } = buildDetail(waiting, 'e9', events, [], at(12))
  assert.deepEqual(issues.map((issue) => (issue as { minutes: number }).minutes), [3, 4])
})

test('맡긴 시각을 읽지 못한 워커는 시각을 지어내지 않고 따로 알린다', () => {
  const { workers, untimed, timeline } = buildDetail(task, null, [], [worker({ startedAt: null, endedAt: null })], at(1))
  assert.deepEqual([workers, untimed, timeline], [[], [{ id: 'ctx_1', title: '조사' }], []])
})

test('만들자마자 맡긴 워커는 생성 뒤에 온다', () => {
  const made = { ...EVENTS[0], at: T0 + 400 }
  const { timeline } = buildDetail(task, null, [made], [worker({ startedAt: T0, endedAt: null })], at(1))
  assert.equal(timeline[0].kind, 'made')
})

test('시작 기록 없이 끝난 단계는 걸린 시간을 모른다고 하고, 처음부터 끝나 있던 단계는 적지 않는다', () => {
  const events = [
    event('e1', 0, 'made', { status: 'in_progress', title: '제목', description: plan('[x] 이미 끝남', '[ ] 다음 (5분)') }),
    event('e2', 3, 'edited', { fields: { description: { to: plan('[x] 이미 끝남', '[x] 다음 (5분)') } } })
  ]
  const done = buildDetail(task, null, events, [], at(5)).timeline.filter(({ kind }) => kind === 'step_done')
  assert.deepEqual(done, [
    { kind: 'step_done', of: '다음#0', at: at(3), title: '다음', text: null, estimate: 5, minutes: null }
  ])
})

/** ctx_1 ← ctx_2 ← ctx_3 순서로 이어 맡긴 워커 */
function fakeWorkers() {
  const calls: string[] = []
  const before: Record<string, string | null> = { ctx_1: null, ctx_2: 'ctx_1', ctx_3: 'ctx_2' }
  const run = async (args: string[]) => {
    calls.push(args.join(' '))
    if (args[1] === 'task-list') {
      return {
        tasks: ['1', '2', '3'].map((n) => ({
          id: `task_${n}`,
          task_title: `일 ${n}`,
          result: n === '3' ? null : JSON.stringify({ subject: `보고 ${n}`, body: '전문' })
        }))
      }
    }
    const id = args[args.indexOf('--dispatch') + 1]
    if (!(id in before)) throw new Error('없음')
    const n = id.slice(4)
    const ended = n !== '3'
    return {
      dispatch: {
        id, runId: 'run_1', taskId: `task_${n}`, followUpOf: before[id],
        processIncarnation: 'structured:s1', hostScope: { kind: 'local' },
        createdAt: `2026-12-14 11:0${n}:00`, completedAt: ended ? `2026-12-14T11:0${n}:30.000Z` : null
      },
      worker: {
        state: ended ? 'succeeded' : 'ready',
        startOptions: { launch: { effective: { agent: 'claude' } }, runtime: { model: 'claude-opus-5-5' } }
      }
    }
  }
  return { run, calls }
}
const link = (ref: string, latest: string | null = null) => ({ kind: 'dispatch', ref, latest })

test('이어서 맡긴 일을 모두 찾고, 다른 작업에 연결된 일부터는 세지 않는다', async () => {
  const { run } = fakeWorkers()
  const read = createWorkerReader(run)
  const all = await read('u1', [link('ctx_1', 'ctx_3')], new Map([['ctx_1', new Set(['u1'])]]), [], true)
  assert.deepEqual(all.runs.map(({ id, title, outcome }) => [id, title, outcome]), [
    ['ctx_1', '일 1', 'succeeded'],
    ['ctx_2', '일 2', 'succeeded'],
    ['ctx_3', '일 3', 'running']
  ])
  assert.equal(all.runs[0].startedAt, Date.UTC(2026, 11, 14, 11, 1))
  assert.equal(all.runs[0].report?.subject, '보고 1')
  assert.equal(all.runs[0].sessionId, 's1')

  const owners = new Map([['ctx_1', new Set(['u1'])], ['ctx_2', new Set(['u2'])]])
  const first = await read('u1', [link('ctx_1', 'ctx_3')], owners, [], true)
  assert.deepEqual(first.runs.map(({ id }) => id), ['ctx_1'])
  const second = await read('u2', [link('ctx_2', 'ctx_3')], owners, [], true)
  assert.deepEqual(second.runs.map(({ id }) => id), ['ctx_2', 'ctx_3'])
})

test('찾지 못한 워커는 빼지 않고 모르는 채로 남긴다', async () => {
  const { run } = fakeWorkers()
  const { runs, unread } = await createWorkerReader(run)('u1', [{ ...link('ctx_9'), title: '지워진 일' }], new Map(), [], true)
  assert.equal(unread, true)
  assert.deepEqual([runs[0].title, runs[0].startedAt], ['지워진 일', null])
})

test('결과를 남기지 못하고 꺼진 워커는 멈춤, 시작 중이거나 쉬거나 확인할 수 없는 워커는 작업 중으로 본다', async () => {
  const { run } = fakeWorkers()
  const outcome = async (state: string, verdict?: string) => {
    const read = createWorkerReader(async (args) => {
      const answer = (await run(args)) as { worker: object }
      return args.includes('--dispatch')
        ? { ...answer, worker: { ...answer.worker, state }, projection: verdict && { liveness: { verdict } } }
        : answer
    })
    return (await read('u1', [link('ctx_3')], new Map(), [], true)).runs.map((one) => [one.outcome, one.endedAt])[0]
  }
  for (const state of ['start_unknown', 'stop_unknown', 'stopping', 'ready']) {
    assert.deepEqual(await outcome(state, 'exited'), ['stopped', null], state)
    for (const verdict of ['live', 'unverifiable', undefined]) assert.deepEqual(await outcome(state, verdict), ['running', null], `${state} ${verdict}`)
  }
  assert.deepEqual(await outcome('starting', 'exited'), ['running', null])
})

test('상자와 팝업은 같은 시각에 계산한 같은 값을 쓴다', async () => {
  const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
  const item = {
    uid: 'u1', number: 1, title: '작업', description: plan('[ ] 조사 (10분, 진행 중)'), status: 'in_progress',
    assignee: null, owner: { name: '팀장' }, question: null, wait: null, version: 1, lastEventId: 'e2',
    createdAt: T0, updatedAt: T0, closedAt: null, links: [link('ctx_1')]
  }
  const run = async (args: string[]) => {
    const line = args.join(' ')
    if (line === 'bot list') return { bots: [{ id: 'b1', name: '팀장' }] }
    if (line === 'agent list') return { agents: [] }
    if (line.startsWith('bot item list')) return { items: line.includes('done') ? [] : [item] }
    if (line.startsWith('bot item show')) return { events: EVENTS.slice(0, 2) }
    return { repos: [], workers: [] }
  }
  const board = await createBoardReader(run, known)(at(8))
  const seen = known.tasks.get('u1')
  assert.ok(seen)
  const detail = buildDetail(seen.task, null, seen.events, [], seen.readAt)
  assert.equal(detail.readAt, board.readAt)
  assert.deepEqual(detail.task, board.open[0])
  assert.deepEqual([...(known.owners.get('ctx_1') ?? [])], ['u1'])
})
