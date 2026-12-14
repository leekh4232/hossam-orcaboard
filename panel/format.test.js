// @ts-check
import { assert, test } from 'orca/testing'
import { duration, etaText, range, summary } from './format.js'
/** @typedef {import('../src/protocol').OpenTask} OpenTask */

const NOW = new Date(2026, 11, 14, 16, 22).getTime()

/** @param {Partial<OpenTask>} more @returns {OpenTask} */
const task = (more) => ({
  id: '1',
  title: '작업',
  status: 'in_progress',
  who: '팀장(맥)',
  steps: [],
  eta: { kind: 'unknown' },
  lateMinutes: null,
  minutes: 1,
  waitsOn: null,
  question: null,
  askedAt: null,
  ...more
})

test('시간과 시각 범위를 적는다', () => {
  assert.equal(duration(0.2), '1분 미만')
  assert.equal(duration(60), '1시간')
  assert.equal(duration(95), '1시간 35분')
  assert.equal(range(40, 60, NOW), '17:00~17:25')
  assert.equal(range(1, 2, NOW), '16:22~16:25') // 이미 지난 시각으로 시작하지 않음
  assert.equal(range(440, 480, NOW), '23:40~내일 00:25')
})

test('상태에 맞는 종료 문구를 고른다', () => {
  const eta = /** @type {const} */ ({ kind: 'range', low: 48, high: 72 })
  assert.deepEqual(etaText(task({ eta }), NOW), ['예상 종료', '17:10~17:35'])
  assert.deepEqual(etaText(task({ eta, status: 'needs_you' }), NOW), ['', '답하시면 약 1시간 뒤 완료'])
  assert.deepEqual(etaText(task({ eta, status: 'planned' }), NOW), ['', '시작하면 약 1시간'])
  assert.deepEqual(etaText(task({}), NOW), ['', '예상 시각 없음'])
})

test('단계가 없는 항목은 전체 진행률에서 빼고 그 수를 센다', () => {
  const steps = /** @type {OpenTask['steps']} */ ([
    { name: '가', state: 'done' },
    { name: '나', state: 'now' },
    { name: '다', state: 'left' }
  ])
  const eta = /** @type {const} */ ({ kind: 'range', low: 8, high: 12 })
  const open = [task({ steps, eta }), task({}), task({ status: 'needs_you' })]
  const all = summary({ readAt: NOW, open, done: [], offline: [] })
  assert.equal(all.percent, 33)
  assert.equal(all.withoutSteps, 2)
  assert.equal(all.rest.length, 2)
  assert.equal(all.asking.length, 1)
  assert.equal(all.untimed, 2)
  assert.equal(all.end, '16:30~16:35')
  assert.equal(summary({ readAt: NOW, open: [task({})], done: [], offline: [] }).percent, null)
})
