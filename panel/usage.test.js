// @ts-check
import { assert, test } from 'orca/testing'
import { accountLabel, ageText, aiLines, emphasisOf, grade, groupColor, mergeAccounts, meters, providerSections, remoteNote, sameAccount, switchWarning, usageGroups } from './usage.js'
import { mailMark } from './format.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageLimit} UsageLimit */
/** @typedef {import('../src/protocol').Runner} Runner */
/** @typedef {import('../src/protocol').AiAccount} AiAccount */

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

// ── 0.9.3 AI 종류 + 계정으로 합친 칸. 0.9.15부터 mergeAccounts가 하며, 계정 목록이 없는 옛 판 값(ais만)도 읽는다 ──
const A = 'one@example.com'
const B = 'two@example.com'
/** @param {string} computer @param {'ok' | 'stale' | 'none' | 'offline'} state @param {number | null} at @param {Usage[]} ais @param {AiAccount[]} [accounts] */
const remote = (computer, state, at, ais, accounts) => ({ computer, state, at, report: at === null ? null : { failed: state !== 'ok', ais, ...(accounts ? { accounts } : {}) } })
const withLimit = (/** @type {Partial<Usage>} */ more, used = 40) => usage({ limits: [sessionLimit(used)], ...more })

test('0.9.3 같은 AI·계정은 어느 컴퓨터에서 받았든 한 칸이고, 더 새로운 값을 쓴다', () => {
  const local = { failed: false, ais: [withLimit({ account: A, updatedAt: NOW - 10 * 60_000 }, 30)] }
  const { cards } = mergeAccounts(local, [remote('윈도우', 'ok', NOW, [withLimit({ account: A, updatedAt: NOW - 60_000 }, 70)])], NOW)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].meters[0].percent, 30)
  assert.equal(cards[0].email, A)
  // 0.9.15 쓰는 컴퓨터마다 「사용 중」. 이 컴퓨터가 먼저
  assert.deepEqual(cards[0].used.map(({ computer, here }) => [computer, here]), [['이 컴퓨터', true], ['윈도우', false]])
  // 이 컴퓨터 값이 더 새로우면 그것을 쓴다
  const mine = mergeAccounts({ failed: false, ais: [withLimit({ account: A, updatedAt: NOW }, 10)] }, [remote('윈도우', 'ok', NOW, [withLimit({ account: A, updatedAt: NOW - 60_000 }, 70)])], NOW)
  assert.equal(mine.cards[0].meters[0].percent, 90)
  // 계정이 다르거나 AI가 다르면 따로
  const split = mergeAccounts({ failed: false, ais: [withLimit({ account: A }), withLimit({ account: B }), withLimit({ agent: 'codex', account: A })] }, [], NOW)
  assert.deepEqual(split.cards.map(({ name, email }) => `${name} ${email}`), [`Claude ${A}`, `Claude ${B}`, `Codex ${A}`])
})

test('0.9.15 공급자마다 섹션으로 나누고 섹션 안 칸 순서는 mergeAccounts 정렬 그대로다', () => {
  const { cards } = mergeAccounts(
    { failed: false, ais: [withLimit({ agent: 'codex', account: B }), withLimit({ account: B }), withLimit({ agent: 'codex', account: A }), withLimit({ account: A })] },
    [],
    NOW
  )
  const sections = providerSections(cards)
  assert.deepEqual(sections.map(({ agent, name, cards: mine }) => [agent, name, mine.map(({ email }) => email)]), [
    ['claude', 'Claude', [A, B]],
    ['codex', 'Codex', [A, B]]
  ])
  assert.deepEqual(providerSections([]), [])
})

test('0.9.3 계정을 모르는 값은 합치지 않고 받은 컴퓨터를 적는다', () => {
  const { cards } = mergeAccounts({ failed: false, ais: [withLimit({})] }, [remote('윈도우', 'ok', NOW, [withLimit({})]), remote('맥', 'ok', NOW, [withLimit({ account: A })])], NOW)
  assert.deepEqual(cards.map(({ email, from }) => email ?? from), ['이 컴퓨터', '윈도우', A])
  assert.equal(cards.filter(({ email }) => email === null).length, 2)
})

test('0.9.3 낡았거나 끊긴 컴퓨터의 값은 그 칸에만 언제 값인지 적고, 값이 없는 컴퓨터는 칸을 만들지 않는다', () => {
  const { cards, missing } = mergeAccounts(
    { failed: false, ais: [withLimit({ account: A })] },
    [remote('윈도우', 'stale', NOW - 50 * 60_000, [withLimit({ account: B, updatedAt: NOW - 50 * 60_000 })]), remote('맥', 'none', null, []), remote('서버', 'offline', null, [])],
    NOW
  )
  const byAccount = Object.fromEntries(cards.map((card) => [card.email, card]))
  assert.equal(byAccount[A].note, '')
  assert.equal(byAccount[A].old, false)
  assert.equal(byAccount[B].note, '50분 전 값 · 지금 값 모름')
  assert.equal(byAccount[B].old, true)
  assert.equal(byAccount[B].used[0].old, true)
  assert.deepEqual(missing, ['맥', '서버'])
  // 받은 숫자를 그대로 쓰고 지어내지 않는다
  assert.equal(byAccount[B].meters[0].percent, 60)
  assert.deepEqual(mergeAccounts(null, [remote('맥', 'none', null, [])], NOW).cards, [])
})

test('0.9.3 칸 색은 AI·계정으로 정해져 순서와 시각에 따라 바뀌지 않고, 같은 AI는 같은 계열이다', () => {
  assert.deepEqual(groupColor('claude', A), groupColor('claude', A))
  assert.notDeepEqual(groupColor('claude', A), groupColor('codex', A))
  const one = mergeAccounts({ failed: false, ais: [withLimit({ account: A }), withLimit({ account: B })] }, [], NOW).cards
  const two = mergeAccounts({ failed: false, ais: [withLimit({ account: B }), withLimit({ account: A })] }, [], NOW + 3_600_000).cards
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

// ── 0.9.15 모든 계정, 쓰는 컴퓨터, 전환. 예시 주소와 지어낸 id만 쓴다 ──
/** @param {Partial<AiAccount>} more @returns {AiAccount} */
const acct = (more) => ({
  agent: 'claude',
  id: null,
  email: A,
  org: null,
  provider: null,
  workspace: null,
  plan: null,
  system: false,
  active: false,
  needsSignIn: false,
  usage: null,
  ...more
})
/** @param {number} used @param {Partial<{ updatedAt: number, resetsAt: number | null }>} [more] */
const numbersOf = (used, more = {}) => ({ updatedAt: more.updatedAt ?? NOW, failed: false, limits: [sessionLimit(used, more.resetsAt === undefined ? TONIGHT : more.resetsAt)], extra: null })
/** @param {AiAccount[]} accounts */
const localOf = (accounts) => ({ failed: false, ais: [], accounts })

test('0.9.15 같은 계정인지는 Orca 규칙대로: 원본 id가 양쪽에 있으면 같아야 하고, 없으면 이메일로 본다', () => {
  assert.equal(sameAccount(acct({ email: 'One@Example.com' }), acct({})), true)
  assert.equal(sameAccount(acct({ org: 'o1' }), acct({ org: 'o2' })), false)
  assert.equal(sameAccount(acct({ org: 'o1' }), acct({ org: null })), true)
  assert.equal(sameAccount(acct({ agent: 'codex' }), acct({})), false)
  assert.equal(sameAccount(acct({ email: B }), acct({})), false)
  // 원본 id가 같으면 한쪽 이메일을 몰라도 같은 계정
  assert.equal(sameAccount(acct({ agent: 'codex', email: null, provider: 'p1' }), acct({ agent: 'codex', provider: 'p1' })), true)
  assert.equal(sameAccount(acct({ email: null }), acct({ email: null })), false)
})

test('0.9.15 쓰지 않는 계정도 보이고, 같은 계정은 한 칸에 쓰는 컴퓨터를 모두 적는다', () => {
  const local = localOf([
    acct({ id: 'c1', email: 'team@example.com', active: true, usage: numbersOf(40) }),
    acct({ id: 'c2', email: 'ultra@example.com', usage: numbersOf(10, { updatedAt: NOW - 3 * 60 * 60_000 }) }),
    acct({ id: 'system', email: 'me@example.com', system: true }),
    acct({ id: 'c3', email: 'old@example.com', needsSignIn: true })
  ])
  const mac = remote('맥', 'ok', NOW, [], [
    acct({ email: 'ultra@example.com', active: true, usage: numbersOf(20, { updatedAt: NOW - 60_000 }) }),
    acct({ email: 'lab@example.com', usage: numbersOf(5) }),
    acct({ email: 'busy@example.com', active: true })
  ])
  const { cards } = mergeAccounts(local, [mac], NOW)
  // 정렬: 이 컴퓨터 사용 중 → 다른 컴퓨터 사용 중 → 이메일. 0.9.17 값이 없는 칸(busy·me·old)은 같은 규칙으로 맨 아래
  assert.deepEqual(cards.map(({ email }) => email), ['team@example.com', 'ultra@example.com', 'lab@example.com', 'busy@example.com', 'me@example.com', 'old@example.com'])
  const by = Object.fromEntries(cards.map((card) => [card.email, card]))
  // 한 칸, 더 새로운 맥의 값, 이 컴퓨터에서 쓸 id
  assert.equal(by['ultra@example.com'].meters[0].percent, 80)
  assert.deepEqual(by['ultra@example.com'].used.map((/** @type {{ computer: string }} */ one) => one.computer), ['맥'])
  assert.deepEqual(by['ultra@example.com'].local, { id: 'c2', needsSignIn: false })
  // 0.9.16 계정마다 모든 컴퓨터를 한 줄씩: 쓰는 곳, 등록됐지만 쓰지 않는 곳, 등록되지 않은 곳
  const rows = (/** @type {string} */ email) => by[email].machines.map((/** @type {import('./usage.js').Machine} */ one) => [one.computer, one.state, one.reachable])
  assert.deepEqual(rows('ultra@example.com'), [['이 컴퓨터', 'idle', false], ['맥', 'using', true]])
  assert.deepEqual(rows('lab@example.com'), [['이 컴퓨터', 'absent', false], ['맥', 'idle', true]])
  assert.deepEqual(rows('team@example.com'), [['이 컴퓨터', 'using', false], ['맥', 'absent', true]])
  assert.deepEqual(by['lab@example.com'].local, null)
  assert.match(by['lab@example.com'].machines[0].note, /등록되지 않음/)
  // 다시 로그인해야 하는 계정은 까닭을 적는다
  assert.equal(by['old@example.com'].machines[0].note, '다시 로그인해야 씀')
  // 시스템 기본도 이메일을 보이고, 값이 없거나 다시 로그인해야 하면 까닭을 적는다
  assert.equal(by['me@example.com'].system, true)
  assert.equal(accountLabel(by['me@example.com']), '🔑 me@example.com(시스템 기본)')
  assert.equal(accountLabel(by['team@example.com']), `${mailMark('team@example.com')} team@example.com`)
  assert.match(by['me@example.com'].reason, /값 없음/)
  assert.match(by['old@example.com'].reason, /다시 로그인/)
  assert.equal(by['old@example.com'].local?.needsSignIn, true)
  assert.equal(by['team@example.com'].reason, '')
})

test('0.9.15 이 컴퓨터에 같은 계정이 관리 계정과 시스템 기본으로 둘이면 한 칸이고, 쓰는 것을 고른다', () => {
  const { cards } = mergeAccounts(localOf([acct({ id: 'c1', org: 'o1' }), acct({ id: 'system', org: 'o1', system: true, active: true })]), [], NOW)
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0].local, { id: 'system', needsSignIn: false })
  assert.equal(cards[0].system, true)
})

test('0.9.15 전환 경고: 지금 기간의 사용률이 기준 이상일 때만', () => {
  const [card] = mergeAccounts(localOf([acct({ id: 'c1', usage: numbersOf(97) })]), [], NOW).cards
  assert.match(String(switchWarning(card, 97, NOW)), /5시간 97% 사용으로 경고 기준\(97%\) 이상/)
  assert.equal(switchWarning(card, 98, NOW), null)
  const [passed] = mergeAccounts(localOf([acct({ id: 'c1', usage: numbersOf(99, { resetsAt: NOW - 60_000 }) })]), [], NOW).cards
  assert.equal(switchWarning(passed, 97, NOW), null)
  const [empty] = mergeAccounts(localOf([acct({ id: 'c1' })]), [], NOW).cards
  assert.equal(switchWarning(empty, 97, NOW), null)
  // 0.9.40 지난 값이면 언제 값인지 함께 적음
  const [old] = mergeAccounts(localOf([acct({ id: 'c1', usage: { ...numbersOf(97), updatedAt: NOW - 3 * 60 * 60_000 } })]), [], NOW).cards
  assert.match(String(switchWarning(old, 97, NOW)), /97% 사용\(3시간 전 값\)으로/)
})

test('0.9.41 접힌 칸의 사용량 한 줄과 사용량 소진', () => {
  /** @param {UsageLimit[]} limits */
  const cardFor = (limits) =>
    mergeAccounts(localOf([acct({ id: 'c1', usage: { updatedAt: NOW, failed: false, limits, extra: null } })]), [], NOW).cards[0]
  /** @param {UsageLimit['kind']} kind @param {string} name @param {number} used @param {number | null} [resetsAt] @returns {UsageLimit} */
  const limit = (kind, name, used, resetsAt = TONIGHT) => ({ kind, name, window: { used, resetsAt } })
  const full = cardFor([limit('session', '5시간', 100), limit('weekly', '주간', 64, TUESDAY)])
  assert.equal(full.summary, '5시간 0% 남음(23:50에 풀림) · 주간 36% 남음')
  assert.equal(full.spent, true)
  // 풀리는 시각이 지나면 소진이 아니고 그 기간은 요약에서 빠진다
  const passed = cardFor([limit('session', '5시간', 100, NOW - 60_000), limit('weekly', '주간', 64, TUESDAY)])
  assert.equal(passed.summary, '주간 36% 남음')
  assert.equal(passed.spent, false)
  // 모델별 한도만 찼으면 소진이 아니다
  assert.equal(cardFor([limit('weekly', '주간', 64), limit('model', 'Fable 주간', 100)]).spent, false)
  assert.equal(cardFor([limit('monthly', '월간', 100)]).spent, true)
  const [empty] = mergeAccounts(localOf([acct({ id: 'c1' })]), [], NOW).cards
  assert.deepEqual([empty.summary, empty.spent], ['', false])
})

test('0.9.3 남은 양이 적을 때의 강조 조건은 emphasisOf 하나에서 정한다', () => {
  assert.deepEqual([null, 100, 21, 20, 11, 10, 0].map(emphasisOf), ['', '', '', 'low', 'low', 'critical', 'critical'])
  assert.equal(session(85).level, 'low')
  assert.equal(session(95).level, 'critical')
  assert.equal(session(50).level, '')
})

test('0.9.16 값을 받지 못한 컴퓨터와 옛 판 컴퓨터도 줄이 있고 흐리게 까닭을 적는다', () => {
  const local = localOf([acct({ id: 'c1', email: 'team@example.com', active: true })])
  const off = remote('윈도우', 'offline', null, [])
  const old = remote('맥', 'ok', NOW, [])
  const { cards } = mergeAccounts(local, [off, old], NOW)
  const [here, mac, win] = cards[0].machines
  assert.deepEqual([here.computer, here.state], ['이 컴퓨터', 'using'])
  // 이름순: 맥, 윈도우
  assert.deepEqual([mac.computer, mac.state, mac.old, mac.reachable], ['맥', 'unknown', false, true])
  assert.match(mac.note, /옛 판/)
  assert.deepEqual([win.computer, win.state, win.old, win.reachable], ['윈도우', 'unknown', true, false])
  assert.ok(win.note)
  // 이 컴퓨터 값을 아직 읽지 않았으면 그 줄도 흐리게
  const unread = mergeAccounts(null, [remote('맥', 'ok', NOW, [], [acct({ email: 'team@example.com', active: true })])], NOW).cards[0].machines[0]
  assert.deepEqual([unread.state, unread.old, unread.note], ['unknown', true, '아직 읽지 않음'])
})

test('7일이 넘게 남은 풀림은 요일이 아니라 날짜로 적는다', () => {
  const tenDays = new Date(2026, 11, 24, 3, 0).getTime()
  assert.equal(meters(usage({ limits: [sessionLimit(10, tenDays)] }), NOW)[0].detail.split('에')[0], '12월 24일 03:00')
  assert.equal(meters(usage({ limits: [sessionLimit(10, TUESDAY)] }), NOW)[0].detail.split('에')[0], '화요일 03:00')
})

test('메일만, 원본 id만, 둘 다 아는 세 곳의 같은 계정은 순서와 관계없이 한 칸으로 합치고, 다른 조직은 합치지 않음', () => {
  const [mail, id, both] = [acct({ org: null }), acct({ email: null, org: 'o1' }), acct({ org: 'o1' })]
  for (const [a, b, c] of [[mail, id, both], [id, both, mail], [both, mail, id]]) {
    assert.equal(mergeAccounts(localOf([a]), [remote('나', 'ok', NOW, [], [b]), remote('다', 'ok', NOW, [], [c])], NOW).cards.length, 1)
  }
  assert.equal(mergeAccounts(localOf([both]), [remote('나', 'ok', NOW, [], [acct({ org: 'o2' })]), remote('다', 'ok', NOW, [], [mail])], NOW).cards.length, 2)
})
