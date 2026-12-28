// @ts-check
import { assert, test } from 'orca/testing'
import { clusters, costParts, dollars, forecast, ganttRows, groups, modelText, spendingNotes, ticks, timeScale, tokenText, verdict, workerEnd, workingCount } from './format.js'

const MIN = 60_000
const T0 = new Date(2026, 11, 14, 9, 0).getTime()
const at = (/** @type {number} */ minute) => T0 + minute * MIN
/** @param {Record<string, unknown>} more @returns {any} */
const detail = (more = {}) => ({
  readAt: at(20),
  task: { status: 'in_progress', eta: { kind: 'range', low: 40, high: 60 } },
  closedAt: null,
  startedAt: T0,
  waits: [],
  spans: [{ name: '구현', estimate: 40, from: T0, to: null, end: 'now', minutes: 20 }],
  left: [{ name: '시험', estimate: 20 }],
  workers: [],
  issues: [],
  timeline: [{ kind: 'made', at: T0, title: '제목', text: null }],
  workersUnread: false,
  ...more
})

test('남은 단계를 예상 종료 범위의 가운데에서 끝나게 놓는다', () => {
  const ahead = forecast(detail())
  assert.deepEqual(ahead, {
    from: at(60),
    to: at(80),
    running: [at(45)],
    left: [{ from: at(45), to: at(70) }]
  })
  assert.equal(forecast(detail({ task: { status: 'needs_you', eta: { kind: 'range', low: 1, high: 2 } } })), null)
  assert.equal(forecast(detail({ task: { status: 'in_progress', eta: { kind: 'unknown' } } })), null)
})

test('한 시간 넘는 공백만 접고, 일하는 워커가 있으면 접지 않는다', () => {
  const timeline = [T0, at(10), at(500)].map((time) => ({ kind: 'comment', at: time, title: '', text: null, by: '봇' }))
  const quiet = detail({ readAt: at(510), spans: [], timeline })
  const scale = timeScale(quiet, at(510))
  assert.deepEqual(scale.folds.map(({ from, to }) => [from, to]), [[at(15), at(495)]])
  assert.equal(scale.x(T0), 0)
  assert.equal(scale.x(at(510)), 100)
  // 접힌 구간은 남은 폭의 5%만 쓴다.
  assert.ok(scale.x(at(495)) - scale.x(at(15)) < 5)
  const busy = { ...quiet, workers: [{ title: '', from: at(10), to: at(499), outcome: 'succeeded' }] }
  assert.deepEqual(timeScale(busy, at(510)).folds, [])
})

test('눈금은 지금과 시작을 먼저 놓고 겹치는 것을 뺀다', () => {
  const scale = timeScale(detail(), at(80))
  const marks = ticks(scale, at(20), 8)
  assert.deepEqual(marks.map(({ label }) => label), ['09:00', '09:10', '지금', '09:30', '09:40', '09:50', '10:00', '10:10'])
  const closed = ticks(timeScale(detail({ readAt: at(73) }), at(73)), at(73), 8)
  assert.equal(closed[closed.length - 1].label, '10:13')
})

test('끝난 작업은 끝난 때에 표시하고, 끝난 뒤의 댓글도 축 안에 둔다', () => {
  const timeline = [T0, at(200)].map((time) => ({ kind: 'comment', at: time, title: '', text: null, by: '봇' }))
  const closed = detail({ readAt: at(20), closedAt: at(20), spans: [], left: [], timeline })
  const scale = timeScale(closed, at(20))
  assert.deepEqual(scale.folds.map(({ from, to }) => [from, to]), [[at(25), at(195)]])
  assert.ok(scale.x(at(20)) < scale.x(at(195)))
  assert.equal(scale.x(at(200)), 100)
  assert.deepEqual(ticks(scale, at(20), 8, '끝남').filter(({ now }) => now).map(({ label }) => label), ['끝남'])
  // 뒤에 달린 것이 없으면 끝난 때가 축의 끝이다.
  assert.equal(timeScale({ ...closed, timeline: timeline.slice(0, 1) }, at(20)).end, at(20))
})

/** @param {string} kind @param {number} minute @param {Record<string, unknown>} [more] */
const entry = (kind, minute, more = {}) => ({ kind, at: at(minute), title: kind, text: null, ...more })

test('간트차트: 시작과 끝을 속한 일로 짝짓고, 짝이 없으면 막대를 지어내지 않는다', () => {
  const timeline = [
    entry('made', 0), entry('step_start', 0, { of: '구현#0', estimate: 40 }),
    // 제목과 시작 시각이 같아도 id로 나눈다
    entry('worker_start', 1, { of: 'a', title: '조사' }), entry('worker_start', 1, { of: 'b', title: '조사' }),
    entry('question', 2, { of: 'q1', open: false }), entry('question', 3, { of: 'q2', open: false }),
    entry('worker_end', 4, { of: 'b', title: '조사', outcome: 'failed', minutes: 3, result: null }),
    entry('answer', 5, { of: 'q1', by: '사용자' }), entry('step_done', 6, { of: '정리#0', estimate: null, minutes: null }), entry('comment', 7, { by: '봇' })
  ]
  const workers = [
    { id: 'a', title: '조사', from: at(1), to: null, outcome: 'running' },
    { id: 'b', title: '조사', from: at(1), to: at(4), outcome: 'failed' },
    { id: 'c', title: '끊김', from: at(8), to: null, outcome: 'stopped' }
  ]
  const spans = [{ key: '구현#0', name: '구현', estimate: 40, from: T0, to: null, end: 'now', minutes: 20 }]
  const { rows, rest } = ganttRows(detail({ timeline, workers, spans }))
  assert.deepEqual(rows.map(({ title, from, to, tone, entries }) => [title, (from - T0) / MIN, to && (to - T0) / MIN, tone, entries.length]), [
    ['구현', 0, 20, 'now', 1],
    ['조사', 1, 20, 'now', 1],
    ['조사', 1, 4, 'bad', 2],
    ['question', 2, 5, 'done', 2],
    ['question', 3, null, 'off', 1],
    ['step_done', 6, null, 'done', 1],
    ['끊김', 8, null, 'off', 0]
  ])
  assert.deepEqual(rest.map(({ kind }) => kind), ['made', 'comment'])
  // 모든 기록이 한 번씩 어딘가에 있다
  assert.equal(rows.reduce((sum, { entries }) => sum + entries.length, rest.length), timeline.length)
})

test('간트차트: 워커 하나의 대시보드는 사람을 기다리면 확인 필요로 보인다', () => {
  const workers = [{ id: 'a', title: '일', from: T0, to: null, outcome: 'running' }]
  const of = (/** @type {string} */ state) => ganttRows(detail({ spans: [], timeline: [], workers, loose: { kind: 'worker', state, outcome: null } })).rows[0]
  assert.deepEqual([of('check').tone, of('check').word, of('idle').tone, of('idle').word], ['warn', '확인 필요', 'now', '쉬는 중'])
})

test('가까운 기록은 한 점으로 묶는다', () => {
  /** @type {any[]} */
  const list = [0, 1, 5].map((minute) => entry('comment', minute))
  assert.deepEqual(clusters(list, (time) => (time - T0) / MIN, 2).map(({ length }) => length), [2, 1])
})

test('여러 날에 걸친 축은 눈금에 날짜를 적는다', () => {
  const quiet = detail({ readAt: at(1500), spans: [], workers: [{ from: T0, to: null, outcome: 'running' }] })
  const labels = ticks(timeScale(quiet, at(1500)), at(1500), 8).map(({ label }) => label)
  assert.deepEqual([labels[0], labels[labels.length - 1]], ['12/14 09:00', '12/15 10:00'])
})

test('끝난 시각을 모르는 워커의 막대는 지금까지 자라지 않는다', () => {
  /** @type {any[]} */
  const [lost, busy] = ['stopped', 'running'].map((outcome) => ({ from: at(1), to: null, outcome }))
  assert.deepEqual([workerEnd(lost, at(9)), workerEnd(busy, at(9))], [at(1), at(9)])
  const timeline = [T0, at(500)].map((time) => ({ kind: 'comment', at: time, title: '', text: null, by: '봇' }))
  assert.equal(timeScale(detail({ readAt: at(510), spans: [], timeline, workers: [lost] }), at(510)).folds.length, 1)
})

test('1분 안의 기록을 묶고 중요한 것을 앞에 세운다', () => {
  /** @type {any[]} */
  const timeline = [
    { kind: 'status', at: T0 }, { kind: 'worker_end', at: T0 + 30_000 }, { kind: 'comment', at: at(2) }
  ]
  assert.deepEqual(groups(timeline).map(({ top, list }) => [top.kind, list.length]), [['worker_end', 2], ['comment', 1]])
})

test('답을 받은 질문은 확인할 것으로 세지 않는다', () => {
  const answered = { kind: 'question', open: false }
  assert.deepEqual(verdict(detail({ issues: [answered] })), { ok: true, text: '실패·지연 없음' })
  const found = verdict(detail({ issues: [answered, { kind: 'question', open: true }, { kind: 'worker_failed' }, { kind: 'step_late' }] }))
  assert.deepEqual(found, { ok: false, text: '답할 질문 1개, 실패한 워커 1개, 예상 넘긴 단계 1개' })
  assert.equal(verdict(detail({ workersUnread: true })).ok, false)
})

test('요금을 모르는 모델은 0으로 세지 않고 빠졌다고 알린다', () => {
  const tokens = { input: 1, write5m: 2, write1h: 3, read: 4, output: 5 }
  const known = { name: 'A', tokens, cost: { input: 0.1, write5m: 0.2, write1h: 0.3, read: 0.4, output: 1 } }
  const unknown = { name: 'B', tokens, cost: null }
  const base = { workers: 3, missing: [], partial: 0, unread: 0, shared: 0, pricedOn: '' }
  const both = costParts({ ...base, models: [known, unknown] })
  assert.equal(both.tokens, 30)
  assert.equal(both.total?.toFixed(2), '2.00')
  assert.equal(costParts({ ...base, models: [unknown] }).total, null)
  assert.deepEqual(spendingNotes({ ...base, models: [known] }), [])
  const notes = spendingNotes({ ...base, missing: [{ title: '', reason: '다른 컴퓨터의 워커' }], partial: 1, unread: 2, shared: 1, models: [unknown] })
  assert.equal(notes.length, 5)
  assert.match(notes.join(' '), /대화 기록 2곳을 읽지 못해/)
  assert.match(notes[0], /3개 중 1개.*다른 컴퓨터의 워커 1개/)
})

test('아주 적은 요금과 큰 토큰 수를 짧게 적는다', () => {
  assert.deepEqual([0, 0.004, 4.537].map(dollars), ['$0', '$0.01 미만', '$4.54'])
  assert.deepEqual(['claude-opus-5-5', 'claude-fable-5', 'gpt-x'].map(modelText), ['Claude Opus 5.5', 'Claude Fable 5', 'gpt-x'])
  assert.deepEqual([9999, 7_259_335].map(tokenText), ['9,999', '726만'])
})

test('「진행 중」 수에는 시작 전·외부 대기·결정 필요를 넣지 않는다', () => {
  const tasks = /** @type {any[]} */ ([
    { status: 'in_progress' },
    { status: 'in_progress', lateMinutes: 5 },
    { status: 'needs_you', answered: true },
    { status: 'needs_you' },
    { status: 'planned' },
    { status: 'waiting' }
  ])
  assert.equal(workingCount(tasks), 3)
})
