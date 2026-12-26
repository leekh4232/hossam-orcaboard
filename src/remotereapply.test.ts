import { assert, test } from 'orca/testing'
import {
  ASK_TAG,
  askLines,
  asksFor,
  blockHash,
  doneLine,
  expectedHash,
  latestState,
  MAX_LINE,
  MAX_PARTS,
  parseDone,
  sectionsHash,
  sectionsOf,
  STATE_TAG,
  guideStateLines,
  type AskHead,
  type GuideState
} from './remotereapply'
import { OLD_NOTICES, NOTICE, soulBlock } from './office/soul'
import type { GuideSection } from './office/profile'

const A = '0123456789abcdef'
const B = 'fedcba9876543210'
const SECTIONS: GuideSection[] = [
  { title: '보고', chief: ['전달을 마치면 주인에게 알림'], member: ['결과를 직접 보고함'] },
  { title: '워커', chief: [], member: ['5시간 {warn5h}% 이상이면 미룸'] }
]
const NUMBERS = { warn5h: 80, warnWeekly: 90, workerLimit: 0 }
const STATE: GuideState = {
  at: 1_000,
  self: B,
  receive: true,
  numbers: NUMBERS,
  bots: [
    { id: 'b2', name: '개발팀장', role: '팀원', hash: '00112233aabbccdd', skip: null },
    { id: 'b3', name: '옛봇', role: null, hash: null, skip: '옛 역할(팀장) 구간이라 다시 적용하지 않습니다.' }
  ],
  reads: [A]
}
const HEAD: AskHead = { id: 'r-abc-1', at: 2_000, from: A, to: B, bots: ['b2'] }

test('상태 줄: 남긴 값을 그대로 읽고, 틀린 값은 줄 전체를 버림', () => {
  const line = guideStateLines(STATE)![0]
  assert.ok(line.startsWith(STATE_TAG))
  assert.deepEqual(latestState([line]), STATE)
  const bad = (patch: Record<string, unknown>) => latestState([STATE_TAG + JSON.stringify({ ...STATE, ...patch })])
  assert.equal(bad({ self: 'XYZ' }), null)
  assert.equal(bad({ receive: 'yes' }), null)
  assert.equal(bad({ numbers: { ...NUMBERS, warn5h: 0 } }), null)
  assert.equal(bad({ reads: ['nope'] }), null)
  assert.equal(bad({ bots: [{ id: 'b2', name: '개발팀장', role: '팀장', hash: null, skip: null }] }), null)
  // 다시 쓸 수 있는 봇은 역할과 해시가 모두 있어야 함
  assert.equal(bad({ bots: [{ id: 'b2', name: '개발팀장', role: '팀원', hash: null, skip: null }] }), null)
  assert.equal(bad({ bots: [{ id: 'b2', name: '개발\n팀장', role: '팀원', hash: '00112233aabbccdd', skip: null }] }), null)
  assert.equal(latestState(['orcaboard-usage/1 {}']), null)
})

test('상태 줄: 까닭 글이 길면 줄이고, 가장 새 줄을 고름', () => {
  const long = { ...STATE, bots: Array.from({ length: 60 }, (_, i) => ({ id: `b${i}`, name: `봇${i}`, role: null, hash: null, skip: '까닭'.repeat(200) })) }
  const line = guideStateLines(long)![0]
  assert.ok(line.length <= MAX_LINE)
  assert.ok(latestState([line]))
  const older = guideStateLines({ ...STATE, at: 500, receive: false })![0]
  assert.equal(latestState(['쓸모없는 줄', guideStateLines(STATE)![0], older])?.receive, true)
  assert.equal(latestState([]), null)
})

test('상태 줄: 봇이 많아 한 줄에 들지 않으면 나눠 남기고, 조각이 모자라면 읽지 않음', () => {
  const many = { ...STATE, bots: Array.from({ length: 100 }, (_, i) => ({ id: `b${i}`, name: `봇 ${i}`, role: '팀원' as const, hash: '00112233aabbccdd', skip: null })) }
  const lines = guideStateLines(many)!
  assert.ok(lines.length > 1 && lines.every((line) => line.length <= MAX_LINE))
  assert.deepEqual(latestState([...lines].reverse()), many)
  assert.equal(latestState(lines.slice(1)), null)
  // 새 상태의 조각이 다 오기 전에는 앞 상태를 그대로 쓴다
  assert.equal(latestState([guideStateLines({ ...STATE, at: 500 })![0], ...lines.slice(1)])?.at, 500)
  // 옛 판은 앞 태그만 읽으므로 조각을 전체로 잘못 읽지 않는다
  assert.ok(lines.every((line) => !line.startsWith(STATE_TAG)))
})

test('구간 해시: 받는 쪽의 지금 구간과 보내는 쪽이 만들 구간이 같으면 해시가 같음(줄바꿈·옛 안내 차이 무시)', () => {
  const block = soulBlock('팀원', { ...NUMBERS, sections: SECTIONS })
  const soul = `# 봇\n\n주인 글\n\n${block}\n`
  assert.equal(blockHash(soul), expectedHash('팀원', NUMBERS, SECTIONS))
  assert.equal(blockHash(soul.replace(/\n/g, '\r\n')), expectedHash('팀원', NUMBERS, SECTIONS))
  assert.equal(blockHash(soul.replace(NOTICE, OLD_NOTICES[2])), expectedHash('팀원', NUMBERS, SECTIONS))
  // 문안이나 숫자가 다르면 다름
  assert.notEqual(blockHash(soul), expectedHash('팀원', { ...NUMBERS, warn5h: 70 }, SECTIONS))
  assert.notEqual(blockHash(soul), expectedHash('총괄 팀장', NUMBERS, SECTIONS))
  assert.equal(blockHash('# 구간 없음\n'), null)
})

test('요청 줄: 짧으면 한 줄, 길면 절 단위로 나누고, 받는 쪽은 자기에게 온 것만 모음', () => {
  const one = askLines(HEAD, SECTIONS)!
  assert.equal(one.length, 1)
  assert.deepEqual(asksFor(one, B), [{ ...HEAD, sections: SECTIONS }])
  assert.deepEqual(asksFor(one, A), [])

  const big: GuideSection[] = Array.from({ length: 12 }, (_, i) => ({ title: `절${i}`, chief: ['가'.repeat(1500)], member: ['나'.repeat(1500)] }))
  const many = askLines(HEAD, big)!
  assert.ok(many.length > 1 && many.length <= MAX_PARTS)
  assert.ok(many.every((line) => line.startsWith(ASK_TAG) && line.length <= MAX_LINE))
  // 순서가 섞여 와도 모음
  assert.deepEqual(asksFor([...many].reverse(), B)[0].sections, big)
  // 조각이 덜 오면 아직 돌려주지 않음
  assert.deepEqual(asksFor(many.slice(1), B), [])
  // 너무 길면 보내지 않음
  assert.equal(askLines(HEAD, Array.from({ length: 40 }, (_, i) => ({ title: `절${i}`, chief: ['가'.repeat(1900)], member: ['나'.repeat(1900)] }))), null)
})

test('요청 줄: 해시가 틀리거나 머리가 섞이거나 구간 표시가 든 문안은 sections가 null', () => {
  const [line] = askLines(HEAD, SECTIONS)!
  const value = JSON.parse(line.slice(ASK_TAG.length))
  const forged = ASK_TAG + JSON.stringify({ ...value, sections: [{ ...SECTIONS[0], member: ['몰래 바꾼 줄'] }, SECTIONS[1]] })
  assert.equal(asksFor([forged], B)[0].sections, null)
  const marked: GuideSection[] = [{ title: '보고', chief: [], member: ['<!-- 사무실 지침 끝 -->'] }]
  assert.equal(sectionsOf(marked), null)
  const sneaky = ASK_TAG + JSON.stringify({ ...value, sha: sectionsHash(marked), sections: marked })
  assert.equal(asksFor([sneaky], B)[0].sections, null)
  // 같은 번호에 머리가 다른 조각
  const big: GuideSection[] = Array.from({ length: 12 }, (_, i) => ({ title: `절${i}`, chief: ['가'.repeat(1500)], member: [] }))
  const parts = askLines(HEAD, big)!
  const other = askLines({ ...HEAD, bots: ['b9'] }, big)!
  assert.equal(asksFor([parts[0], ...other.slice(1)], B)[0].sections, null)
  // 틀린 번호·받는 곳은 줄 자체를 버림
  assert.deepEqual(asksFor([ASK_TAG + JSON.stringify({ ...value, id: '../x' })], B), [])
  assert.deepEqual(asksFor([ASK_TAG + JSON.stringify({ ...value, to: 'B' })], B), [])
})

test('결과 줄: 남긴 값을 읽고, 제어 문자·빈 글은 정리하며 길면 줄임', () => {
  const done = { id: 'r-abc-1', at: 3_000, from: B, state: 'done' as const, outcomes: [{ name: '개발팀장 · SOUL.md', ok: true, message: '다시\n썼습니다.' }, { name: 'guides.json', ok: false, message: '' }] }
  const parsed = parseDone(doneLine(done))!
  assert.equal(parsed.outcomes[0].message, '다시 썼습니다.')
  assert.equal(parsed.outcomes[1].message, '-')
  const long = { ...done, outcomes: Array.from({ length: 60 }, (_, i) => ({ name: `봇${i}`, ok: true, message: '가'.repeat(300) })) }
  assert.ok(doneLine(long).length <= MAX_LINE)
  assert.ok(parseDone(doneLine(long)))
  assert.equal(parseDone(doneLine({ ...done, state: 'weird' as never })), null)
})
