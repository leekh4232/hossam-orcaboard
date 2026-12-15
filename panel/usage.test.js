// @ts-check
import { assert, test } from 'orca/testing'
import { ageText, aiLines, grade, meters, usageGroups } from './usage.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageLimit} UsageLimit */
/** @typedef {import('../src/protocol').Board} Board */
/** @typedef {import('../src/protocol').Runner} Runner */

const NOW = new Date(2026, 11, 14, 20, 40).getTime() // 월요일
const TONIGHT = new Date(2026, 11, 14, 23, 50).getTime()
const TUESDAY = new Date(2026, 11, 15, 3, 0).getTime()

/** @param {Partial<Usage>} more @returns {Usage} */
const usage = (more) => ({
  agent: 'claude',
  updatedAt: NOW,
  failed: false,
  limits: [],
  extra: null,
  ...more
})
/** @param {number | null} used @param {number | null} [resetsAt] @returns {UsageLimit} */
const sessionLimit = (used, resetsAt = TONIGHT) => ({
  name: '5시간',
  kind: 'session',
  window: used === null ? null : { used, resetsAt }
})
/** @param {number} used @param {number | null} [resetsAt] */
const session = (used, resetsAt = TONIGHT) =>
  meters(usage({ limits: [sessionLimit(used, resetsAt)] }), NOW)[0]
/** @param {number | null} spent @param {number | null} limit */
const extra = (spent, limit) =>
  meters(usage({ extra: { spent, limit, currency: 'USD' } }), NOW).at(-1)

test('사용량 등급은 쓴 비율로 매기고, 경계값은 위쪽 등급에 넣는다', () => {
  assert.equal(grade(49), '적음')
  assert.equal(grade(50), '중간')
  assert.equal(grade(79), '중간')
  assert.equal(grade(80), '많음')
  assert.equal(grade(null), '확인 불가')
})

test('남은 비율과 쓴 비율을 글자로 나누어 적는다', () => {
  assert.deepEqual(session(19), {
    name: '5시간',
    percent: 81,
    value: '81%',
    word: '사용량 적음(19% 사용)',
    detail: '23:50에 풀림, 계정 기준',
    level: ''
  })
  assert.equal(session(95).word, '사용량 많음(95% 사용)')
  assert.equal(session(55, TUESDAY).detail, '화요일 03:00에 풀림, 계정 기준')
  assert.equal(session(0, null).detail, '계정 기준')
})

test('20% 이하와 10% 이하는 색으로, 한도 도달은 글자로 구분한다', () => {
  /** @param {number} used */
  const at = (used) => {
    const { value, level } = session(used)
    return [value, level]
  }
  assert.deepEqual(at(79), ['21%', ''])
  assert.deepEqual(at(80), ['20%', 'low'])
  assert.deepEqual(at(90), ['10%', 'critical'])
  assert.deepEqual(at(99.6), ['<1%', 'critical'])
  assert.deepEqual(at(100), ['0%', 'critical'])
  assert.equal(session(100).detail, '사용 한도 도달, 23:50에 풀림, 계정 기준')
})

test('풀리는 시각이 지난 옛 값과 없는 값은 숫자로 보이지 않는다', () => {
  const expired = session(100, NOW)
  assert.equal(expired.percent, null)
  assert.equal(expired.value, '-')
  assert.equal(expired.detail, '20:40에 풀림, 새 값 기다리는 중')
  const [missing] = meters(usage({ limits: [sessionLimit(null)] }), NOW)
  assert.deepEqual([missing.percent, missing.detail], [null, '계정 기준'])
})

test('모델만의 제한은 계정 기준이라고 적지 않는다', () => {
  /** @type {UsageLimit} */
  const fable = { name: 'Fable 주간', kind: 'model', window: { used: 21, resetsAt: TUESDAY } }
  assert.equal(meters(usage({ limits: [fable] }), NOW)[0].detail, '화요일 03:00에 풀림, Fable 모델만')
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

test('값이 5분 넘게 지났거나 읽지 못했으면 언제 값인지 알린다', () => {
  const age = (/** @type {Partial<Usage>} */ more) => ageText(usage(more), NOW)
  const old = NOW - 12 * 60_000
  assert.equal(age({}), '')
  assert.equal(age({ updatedAt: NOW - 4 * 60_000 }), '')
  assert.equal(age({ updatedAt: old }), '12분 전 값')
  assert.equal(age({ updatedAt: old, failed: true }), '새로 읽지 못함 · 12분 전 값')
  assert.equal(age({ updatedAt: null, failed: true }), '읽지 못함')
})

/** @param {Partial<Runner>} more @returns {Runner} */
const runner = (more) => ({ agent: 'claude', model: 'claude-opus-5-5', effort: 'medium', configured: false, ...more })
/** @param {Runner[]} runners @param {string | null} [computer] */
const ai = (runners, computer = null) => ({ computer, runners, unread: false })
/** @param {Usage[]} ais */
const report = (ais) => ({ failed: false, ais })
const CLAUDE = usage({ limits: [sessionLimit(95), { name: '주간', kind: 'weekly', window: { used: 10, resetsAt: TUESDAY } }] })
const CODEX = usage({ agent: 'codex', limits: [sessionLimit(null), { name: '주간', kind: 'weekly', window: { used: 11, resetsAt: TUESDAY } }] })

test('카드에 일하는 AI와 그 AI의 단기 사용량을 계정 기준으로 적는다', () => {
  assert.deepEqual(aiLines(ai([runner({})]), report([CLAUDE]), NOW), [
    'AI Claude · 모델 claude-opus-5-5 · 추론 강도 중간',
    '5시간 남은 5% · 사용량 많음(95% 사용) · 계정 기준'
  ])
  // 실제 실행값이 없어 설정값을 보이면 그렇다고 적는다.
  assert.equal(aiLines(ai([runner({ effort: null, configured: true })]), null, NOW)[0],
    'AI Claude · 모델 claude-opus-5-5 · 추론 강도 확인 불가 (설정값)')
})

test('자료가 없으면 지어내지 않고 확인 불가로 적는다', () => {
  assert.deepEqual(aiLines(ai([]), report([CLAUDE]), NOW), ['AI 확인 불가(일하는 워커 없음)'])
  assert.deepEqual(aiLines({ computer: null, runners: [], unread: true }, null, NOW), ['AI 확인 불가(워커를 읽지 못함)'])
  // 다른 컴퓨터의 작업에는 이 컴퓨터의 사용량을 붙이지 않는다.
  assert.equal(aiLines(ai([runner({})], '윈도우'), report([CLAUDE]), NOW)[1], '사용량 확인 불가(윈도우 컴퓨터의 값을 읽지 못함)')
  // 단기 값이 없는 AI, 사용량 자료가 없는 AI, 아직 읽지 않은 사용량
  assert.equal(aiLines(ai([runner({ agent: 'codex' })]), report([CLAUDE, CODEX]), NOW)[1], '사용량 확인 불가')
  assert.equal(aiLines(ai([runner({ agent: 'gemini' })]), report([CLAUDE]), NOW)[1], '사용량 확인 불가')
  assert.equal(aiLines(ai([runner({})]), null, NOW)[1], '사용량 확인 불가')
  // 대화 작업은 Orca가 AI 이름만 알려 준다.
  assert.equal(aiLines(ai([runner({ model: null, effort: null })]), null, NOW)[0], 'AI Claude · 모델 확인 불가 · 추론 강도 확인 불가')
})

/** @param {Runner[]} runners @param {string | null} [computer] @returns {Board} */
const boardWith = (runners, computer = null) => ({
  readAt: NOW,
  open: [],
  waitingChats: [],
  workingChats: [
    { id: 'c', title: '일', labels: { bot: '팀장', botId: null, projects: [] }, answerAt: { kind: 'chat' }, ai: ai(runners, computer) }
  ],
  chatsUnread: [],
  done: [],
  offline: []
})

test('여러 AI의 사용량을 AI마다 묶고, 한 AI의 빠진 기간은 그 칸만 확인 불가로 둔다', () => {
  const groups = usageGroups(report([CLAUDE, CODEX]), null)
  assert.deepEqual(groups.map(({ name }) => name), ['Claude', 'Codex'])
  const codex = meters(/** @type {Usage} */ (groups[1].usage), NOW)
  assert.deepEqual(codex.map(({ name, percent }) => [name, percent]), [['5시간', null], ['주간', 89]])
  assert.equal(codex[0].detail, '계정 기준')
})

test('이 컴퓨터에서 일하는데 사용량 자료가 없는 AI는 빈 묶음으로 보인다', () => {
  const groups = usageGroups(report([CLAUDE]), boardWith([runner({ agent: 'gemini' })]))
  assert.deepEqual(groups.map(({ name, usage }) => [name, usage === null]), [['Claude', false], ['Gemini', true]])
  // 다른 컴퓨터의 AI는 이 컴퓨터의 사용량 칸에 넣지 않는다.
  assert.equal(usageGroups(report([]), boardWith([runner({ agent: 'gemini' })], '윈도우')).length, 0)
  // 아무 자료도 없으면 묶음도 없다.
  assert.deepEqual(usageGroups({ failed: true, ais: [] }, null), [])
})
