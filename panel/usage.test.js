// @ts-check
import { assert, test } from 'orca/testing'
import { ageText, aiLines, emphasisOf, grade, groupColor, mergeUsage, meters, remoteNote, usageGroups } from './usage.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageLimit} UsageLimit */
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
  account: null,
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

test('풀리는 시각이 지난 옛 값은 숫자로 보이지 않고, 값이 없는 기간은 고리째 뺀다', () => {
  const expired = session(100, NOW)
  assert.equal(expired.percent, null)
  assert.equal(expired.value, '-')
  assert.equal(expired.detail, '20:40에 풀림, 새 값 기다리는 중')
  // Orca가 값을 주지 않은 기간(예: 5시간 한도가 없는 요금제의 session: null)은 「확인 불가」로 두지 않고 뺀다.
  assert.deepEqual(meters(usage({ limits: [sessionLimit(null)] }), NOW), [])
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
  // 한도도 쓴 금액도 모르면 읽은 값이 없어 뺀다.
  assert.equal(extra(null, null), undefined)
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
    '[Claude] claude-opus-5-5 / 중간',
    '5시간 남은 5% · 사용량 많음(95% 사용) · 계정 기준'
  ])
  // 실제 실행값이 없어 설정값을 보이면 그렇다고 적는다.
  assert.deepEqual(aiLines(ai([runner({ effort: null, configured: true })]), null, NOW), ['[Claude] claude-opus-5-5 (설정값)'])
})

test('0.8.2: 알 수 없는 값은 자리 채움 글 없이 그 줄이나 칸을 뺀다', () => {
  // 일하는 워커가 없거나 워커를 읽지 못함: AI 줄 자체가 없다
  assert.deepEqual(aiLines(ai([]), report([CLAUDE]), NOW), [])
  assert.deepEqual(aiLines({ computer: null, runners: [], unread: true }, null, NOW), [])
  // 다른 컴퓨터의 작업에는 이 컴퓨터의 사용량을 붙이지 않는다.
  assert.deepEqual(aiLines(ai([runner({})], '윈도우'), report([CLAUDE]), NOW), ['[Claude] claude-opus-5-5 / 중간'])
  // 단기 값이 없는 AI, 사용량 자료가 없는 AI, 아직 읽지 않은 사용량: 사용량 줄만 뺀다
  assert.equal(aiLines(ai([runner({ agent: 'codex' })]), report([CLAUDE, CODEX]), NOW).length, 1)
  assert.equal(aiLines(ai([runner({ agent: 'gemini' })]), report([CLAUDE]), NOW).length, 1)
  assert.equal(aiLines(ai([runner({})]), null, NOW).length, 1)
  // 대화 작업은 Orca가 AI 이름만 알려 준다.
  assert.deepEqual(aiLines(ai([runner({ model: null, effort: null })]), null, NOW), ['[Claude]'])
  // 아무것도 모르면 줄이 없다
  assert.deepEqual(aiLines(ai([runner({ agent: null, model: null, effort: null })]), null, NOW), [])
  for (const line of aiLines(ai([runner({ model: null })]), null, NOW)) assert.ok(!/확인 불가|알 수 없|없음/.test(line), line)
})

test('여러 AI의 사용량을 AI마다 묶고, 한 AI의 빠진 기간은 그 칸만 뺀다', () => {
  const groups = usageGroups(report([CLAUDE, CODEX]), NOW)
  assert.deepEqual(groups.map(({ name }) => name), ['Claude', 'Codex'])
  assert.deepEqual(groups[1].meters.map(({ name, percent }) => [name, percent]), [['주간', 89]])
  assert.equal(groups[1].meters[0].detail, '화요일 03:00에 풀림, 계정 기준')
})

test('읽은 값이 하나도 없는 AI는 묶음째 뺀다', () => {
  // 고를 기간이 하나도 없는 AI(예: Orca가 buckets로만 주는 Copilot)와 기간마다 값이 없는 AI
  const copilot = usage({ agent: 'copilot', limits: [] })
  const empty = usage({ agent: 'gemini', limits: [sessionLimit(null), { name: '주간', kind: 'weekly', window: null }] })
  assert.deepEqual(usageGroups(report([CLAUDE, copilot, empty]), NOW).map(({ name }) => name), ['Claude'])
  // 아무 자료도 없으면 묶음도 없다.
  assert.deepEqual(usageGroups({ failed: true, ais: [] }, NOW), [])
})

// 0.9.2 다른 컴퓨터에서 받은 사용량
/** @param {'ok' | 'stale' | 'none' | 'offline'} state @param {number | null} at @param {Usage[]} [ais] */
const remoteOf = (state, at, ais = [CLAUDE]) => ({ computer: '윈도우', state, at, report: at === null ? null : { failed: state !== 'ok', ais } })

test('다른 컴퓨터 작업에는 그 컴퓨터에서 받은 지금 값만 붙이고 이 컴퓨터 값은 붙이지 않는다', () => {
  const card = ai([runner({})], '윈도우')
  const line = '5시간 남은 5% · 사용량 많음(95% 사용) · 계정 기준'
  assert.deepEqual(aiLines(card, report([CODEX]), NOW, new Map([['윈도우', remoteOf('ok', NOW)]])), ['[Claude] claude-opus-5-5 / 중간', line])
  // 낡았거나 끊긴 값, 받은 적 없는 컴퓨터, 다른 컴퓨터의 값: 사용량 줄을 뺀다
  for (const state of /** @type {const} */ (['stale', 'offline'])) {
    assert.equal(aiLines(card, report([CLAUDE]), NOW, new Map([['윈도우', remoteOf(state, NOW - 60 * 60_000)]])).length, 1)
  }
  assert.equal(aiLines(card, report([CLAUDE]), NOW, new Map([['윈도우', remoteOf('none', null)]])).length, 1)
  assert.equal(aiLines(card, report([CLAUDE]), NOW, new Map([['맥', remoteOf('ok', NOW)]])).length, 1)
  // 이 컴퓨터 작업은 그대로 이 컴퓨터 값을 쓴다
  assert.deepEqual(aiLines(ai([runner({})]), report([CLAUDE]), NOW, new Map([['윈도우', remoteOf('ok', NOW, [CODEX])]])), ['[Claude] claude-opus-5-5 / 중간', line])
})

test('다른 컴퓨터 사용량 칸은 받은 시각을 적고, 받지 못했으면 지어내지 않는다', () => {
  assert.equal(remoteNote(remoteOf('ok', NOW - 3 * 60_000), NOW), '3분 전 값')
  assert.equal(remoteNote(remoteOf('stale', NOW - 50 * 60_000), NOW), '50분 전 값 · 지금 값 모름')
  assert.equal(remoteNote(remoteOf('offline', NOW - 20 * 60_000), NOW), '연결 안 됨 · 20분 전 값')
  assert.equal(remoteNote(remoteOf('offline', null), NOW), '연결 안 됨')
  assert.equal(remoteNote(remoteOf('none', null), NOW), '받은 사용량 없음')
})

// ── 0.9.3 AI 종류 + 계정으로 합친 칸 ──
const A = 'one@example.com'
const B = 'two@example.com'
/** @param {string} computer @param {'ok' | 'stale' | 'none' | 'offline'} state @param {number | null} at @param {Usage[]} ais */
const remote = (computer, state, at, ais) => ({ computer, state, at, report: at === null ? null : { failed: state !== 'ok', ais } })
const withLimit = (/** @type {Partial<Usage>} */ more, used = 40) => usage({ limits: [sessionLimit(used)], ...more })

test('0.9.3 같은 AI·계정은 어느 컴퓨터에서 받았든 한 칸이고, 더 새로운 값을 쓴다', () => {
  const local = { failed: false, ais: [withLimit({ account: A, updatedAt: NOW - 10 * 60_000 }, 30)] }
  const { cards } = mergeUsage(local, [remote('윈도우', 'ok', NOW, [withLimit({ account: A, updatedAt: NOW - 60_000 }, 70)])], NOW)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].meters[0].percent, 30)
  assert.equal(cards[0].account, A)
  // 이 컴퓨터 값이 더 새로우면 그것을 쓴다
  const mine = mergeUsage({ failed: false, ais: [withLimit({ account: A, updatedAt: NOW }, 10)] }, [remote('윈도우', 'ok', NOW, [withLimit({ account: A, updatedAt: NOW - 60_000 }, 70)])], NOW)
  assert.equal(mine.cards[0].meters[0].percent, 90)
  // 계정이 다르거나 AI가 다르면 따로
  const split = mergeUsage({ failed: false, ais: [withLimit({ account: A }), withLimit({ account: B }), withLimit({ agent: 'codex', account: A })] }, [], NOW)
  assert.deepEqual(split.cards.map(({ name, account }) => `${name} ${account}`), [`Claude ${A}`, `Claude ${B}`, `Codex ${A}`])
})

test('0.9.3 계정을 모르는 값은 합치지 않고 받은 컴퓨터를 적는다', () => {
  const { cards } = mergeUsage({ failed: false, ais: [withLimit({})] }, [remote('윈도우', 'ok', NOW, [withLimit({})]), remote('맥', 'ok', NOW, [withLimit({ account: A })])], NOW)
  assert.deepEqual(cards.map(({ account, from }) => account ?? from), [A, '윈도우', '이 컴퓨터'])
  assert.equal(cards.filter(({ account }) => account === null).length, 2)
})

test('0.9.3 낡았거나 끊긴 컴퓨터의 값은 그 칸에만 언제 값인지 적고, 값이 없는 컴퓨터는 칸을 만들지 않는다', () => {
  const { cards, missing } = mergeUsage(
    { failed: false, ais: [withLimit({ account: A })] },
    [remote('윈도우', 'stale', NOW - 50 * 60_000, [withLimit({ account: B, updatedAt: NOW - 50 * 60_000 })]), remote('맥', 'none', null, []), remote('서버', 'offline', null, [])],
    NOW
  )
  const byAccount = Object.fromEntries(cards.map((card) => [card.account, card]))
  assert.equal(byAccount[A].note, '')
  assert.equal(byAccount[A].old, false)
  assert.equal(byAccount[B].note, '50분 전 값 · 지금 값 모름')
  assert.equal(byAccount[B].old, true)
  assert.deepEqual(missing, ['맥', '서버'])
  // 받은 숫자를 그대로 쓰고 지어내지 않는다
  assert.equal(byAccount[B].meters[0].percent, 60)
  assert.deepEqual(mergeUsage(null, [remote('맥', 'none', null, [])], NOW).cards, [])
})

test('0.9.3 칸 색은 AI·계정으로 정해져 순서와 시각에 따라 바뀌지 않고, 같은 AI는 같은 계열이다', () => {
  assert.deepEqual(groupColor('claude', A), groupColor('claude', A))
  assert.notDeepEqual(groupColor('claude', A), groupColor('codex', A))
  const one = mergeUsage({ failed: false, ais: [withLimit({ account: A }), withLimit({ account: B })] }, [], NOW).cards
  const two = mergeUsage({ failed: false, ais: [withLimit({ account: B }), withLimit({ account: A })] }, [], NOW + 3_600_000).cards
  assert.deepEqual(one.map(({ color }) => color), two.map(({ color }) => color))
  // 같은 AI는 기본 색상에서 28도 안쪽(같은 계열)
  const hue = (/** @type {string} */ text) => Number(/hsl\((\d+)/.exec(text)?.[1])
  for (const who of [A, B, '@윈도우', 'x', 'y', 'z']) {
    const d = Math.abs(((hue(groupColor('codex', who).light) - 160 + 540) % 360) - 180)
    assert.ok(d <= 28, who)
  }
  // 밝은 화면과 어두운 화면 값을 함께 준다
  assert.match(groupColor('gemini', A).dark, /^hsl\(/)
})

test('0.9.3 남은 양이 적을 때의 강조 조건은 emphasisOf 하나에서 정한다', () => {
  assert.deepEqual([null, 100, 21, 20, 11, 10, 0].map(emphasisOf), ['', '', '', 'low', 'low', 'critical', 'critical'])
  assert.equal(session(85).level, 'low')
  assert.equal(session(95).level, 'critical')
  assert.equal(session(50).level, '')
})
