// @ts-check
import { assert, test } from 'orca/testing'
import { ageText, meters } from './usage.js'
/** @typedef {import('../src/protocol').Usage} Usage */

const NOW = new Date(2026, 11, 14, 20, 40).getTime() // 월요일
const TONIGHT = new Date(2026, 11, 14, 23, 50).getTime()
const TUESDAY = new Date(2026, 11, 15, 3, 0).getTime()

/** @param {Partial<Usage>} more @returns {Usage} */
const usage = (more) => ({
  updatedAt: NOW,
  failed: false,
  session: null,
  weekly: null,
  fableWeekly: null,
  extra: null,
  ...more
})
/** @param {number} used @param {number | null} [resetsAt] */
const session = (used, resetsAt = TONIGHT) =>
  meters(usage({ session: { used, resetsAt } }), NOW)[0]
/** @param {number | null} spent @param {number | null} limit */
const extra = (spent, limit) =>
  meters(usage({ extra: { spent, limit, currency: 'USD' } }), NOW).at(-1)

test('남은 비율과 풀리는 시각을 적는다', () => {
  assert.deepEqual(session(19), {
    name: '5시간', percent: 81, value: '81%', word: '', detail: '23:50에 풀림', level: ''
  })
  assert.equal(session(55, TUESDAY).detail, '화요일 03:00에 풀림')
  assert.equal(session(0, null).detail, '')
})

test('20% 이하와 10% 이하, 한도 도달을 글자와 색으로 구분한다', () => {
  /** @param {number} used */
  const at = (used) => {
    const { value, word, level } = session(used)
    return [value, word, level]
  }
  assert.deepEqual(at(79), ['21%', '', ''])
  assert.deepEqual(at(80), ['20%', '적게 남음', 'low'])
  assert.deepEqual(at(89), ['11%', '적게 남음', 'low'])
  assert.deepEqual(at(90), ['10%', '거의 없음', 'critical'])
  assert.deepEqual(at(99.6), ['<1%', '거의 없음', 'critical'])
  assert.deepEqual(at(100), ['0%', '', 'critical'])
  assert.equal(session(100).detail, '사용 한도 도달, 23:50에 풀림')
  assert.equal(session(100, null).detail, '사용 한도 도달')
})

test('풀리는 시각이 지난 옛 값과 없는 값은 숫자로 보이지 않는다', () => {
  const expired = session(100, NOW)
  assert.equal(expired.percent, null)
  assert.equal(expired.value, '-')
  assert.equal(expired.level, '')
  assert.equal(expired.detail, '20:40에 풀림, 새 값 기다리는 중')
  const [, weekly] = meters(usage({ session: { used: 1, resetsAt: null } }), NOW)
  assert.deepEqual([weekly.percent, weekly.detail], [null, '값 없음'])
})

test('추가 사용도 남은 양으로 그린다', () => {
  assert.deepEqual(extra(91.4, 100), {
    name: '추가 사용', percent: 8, value: '8%', word: '거의 없음', detail: '$100 중 $91.40 씀', level: 'critical'
  })
  assert.equal(extra(20, 100)?.level, '')
  assert.deepEqual([extra(120, 100)?.value, extra(120, 100)?.word], ['0%', '한도 도달'])
  // 한도나 쓴 금액을 모르면 비율을 지어내지 않는다.
  assert.deepEqual([extra(3, null)?.percent, extra(3, null)?.detail], [null, '$3 씀'])
  assert.deepEqual([extra(null, 100)?.percent, extra(null, 100)?.detail], [null, '한도 $100'])
  assert.equal(extra(null, null)?.detail, '켜짐')
})

test('있는 제한만 그린다', () => {
  const names = (/** @type {Partial<Usage>} */ more) => meters(usage(more), NOW).map(({ name }) => name)
  const limit = { used: 1, resetsAt: TUESDAY }
  assert.deepEqual(names({}), [])
  assert.deepEqual(names({ weekly: limit }), ['5시간', '주간'])
  assert.deepEqual(names({ weekly: limit, fableWeekly: limit }), ['5시간', '주간', 'Fable 주간'])
})

test('값이 5분 넘게 지났거나 읽지 못했으면 언제 값인지 알린다', () => {
  const age = (/** @type {Partial<Usage>} */ more) => ageText(usage(more), NOW)
  const old = NOW - 12 * 60_000
  assert.equal(age({}), '')
  assert.equal(age({ updatedAt: NOW - 4 * 60_000 }), '')
  assert.equal(age({ updatedAt: old }), '12분 전 값')
  assert.equal(age({ updatedAt: old, failed: true }), '새로 읽지 못함 · 12분 전 값')
  assert.equal(age({ updatedAt: null, failed: true }), '읽지 못함')
})
