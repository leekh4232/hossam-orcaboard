// @ts-check
import { assert, test } from 'orca/testing'
import { usageNotes, windowText } from './usage.js'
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

test('남은 비율과 풀리는 시각을 적는다', () => {
  assert.deepEqual(windowText({ used: 19, resetsAt: TONIGHT }, NOW), {
    left: '81% 남음',
    detail: '23:50에 풀림',
    level: ''
  })
  assert.equal(windowText({ used: 55, resetsAt: TUESDAY }, NOW).detail, '화요일 03:00에 풀림')
  assert.equal(windowText({ used: 0, resetsAt: null }, NOW).detail, '')
})

test('20% 이하와 10% 이하, 한도 도달을 글자와 색으로 구분한다', () => {
  /** @param {number} used */
  const at = (used) => windowText({ used, resetsAt: TONIGHT }, NOW)
  assert.equal(at(79).level, '')
  assert.deepEqual(at(80), { left: '20% 남음', detail: '적게 남음 · 23:50에 풀림', level: 'low' })
  assert.equal(at(89).level, 'low')
  assert.deepEqual(at(90), { left: '10% 남음', detail: '거의 없음 · 23:50에 풀림', level: 'critical' })
  assert.equal(at(99.6).left, '1% 미만 남음')
  assert.deepEqual(at(100), { left: '0% 남음', detail: '사용 한도 도달, 23:50에 풀림', level: 'critical' })
  assert.equal(windowText({ used: 100, resetsAt: null }, NOW).detail, '사용 한도 도달')
})

test('풀리는 시각이 지난 옛 값과 없는 값은 숫자로 보이지 않는다', () => {
  assert.deepEqual(windowText({ used: 100, resetsAt: NOW }, NOW), {
    left: '-',
    detail: '20:40에 풀림, 새 값 기다리는 중',
    level: ''
  })
  assert.deepEqual(windowText(null, NOW), { left: '-', detail: '값 없음', level: '' })
})

test('값이 5분 넘게 지났거나 읽지 못했으면 언제 값인지 알린다', () => {
  assert.equal(usageNotes(usage({}), NOW).age, '')
  assert.equal(usageNotes(usage({ updatedAt: NOW - 4 * 60_000 }), NOW).age, '')
  assert.equal(usageNotes(usage({ updatedAt: NOW - 12 * 60_000 }), NOW).age, '12분 전 값')
  assert.equal(
    usageNotes(usage({ updatedAt: NOW - 12 * 60_000, failed: true }), NOW).age,
    '새로 읽지 못함 · 12분 전 값'
  )
  assert.equal(usageNotes(usage({ updatedAt: null, failed: true }), NOW).age, '읽지 못함')
})

test('Fable 주간 제한과 추가 사용은 있을 때만 적는다', () => {
  assert.deepEqual(usageNotes(usage({}), NOW).more, [])
  const { more } = usageNotes(
    usage({
      fableWeekly: { used: 85, resetsAt: TUESDAY },
      extra: { spent: 91.4, limit: 100, currency: 'USD' }
    }),
    NOW
  )
  assert.deepEqual(more, [
    { text: 'Fable 주간 15% 남음(적게 남음 · 화요일 03:00에 풀림)', level: 'low' },
    { text: '추가 사용 켜짐: 한도 $100.00 중 $91.40 씀', level: '' }
  ])
  const open = usageNotes(usage({ extra: { spent: 3, limit: null, currency: 'USD' } }), NOW).more
  assert.deepEqual(open, [{ text: '추가 사용 켜짐: $3.00 씀', level: '' }])
})
