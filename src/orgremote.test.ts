import { assert, test } from 'orca/testing'
import { latestOrgState, ORG_ASK_TAG, orgSetOf, orgStateLines, packetsFor, packLines, parseAskBody, type OrgAskBody, type OrgState } from './orgremote'
import { MAX_LINE } from './remotereapply'

const A = '0123456789abcdef'
const B = 'fedcba9876543210'
const HASH = '00112233aabbccdd'
const HEAD = { id: 'o-0123456789abcdef', at: 1_000, from: A, to: B }
const STATE: OrgState = { at: 1_000, self: B, receive: true, guides: false, bots: [{ id: 'b2', role: null, hash: HASH, model: null, effort: 'high' }], reads: [A] }

test('0.9.40 조직 상태 줄: 남긴 값을 그대로 읽고 가장 새 줄을 고르며, 틀린 줄은 버림', () => {
  const newer = { ...STATE, at: 2_000, receive: false }
  assert.deepEqual(latestOrgState([orgStateLines(newer)![0], orgStateLines(STATE)![0], 'orcaboard-org/1 {']), newer)
  assert.equal(latestOrgState([orgStateLines({ ...STATE, self: 'x' })![0], orgStateLines({ ...STATE, bots: [{ ...STATE.bots[0], hash: '?' }] })![0]]), null)
})

test('조직 상태 줄: 봇이 100개여도 나눠 남긴 줄을 모아 모두 읽음', () => {
  const many = { ...STATE, bots: Array.from({ length: 100 }, (_, i) => ({ ...STATE.bots[0], id: `b${i}` })) }
  const lines = orgStateLines(many)!
  assert.ok(lines.length > 1 && lines.every((line) => line.length <= MAX_LINE))
  assert.deepEqual(latestOrgState(lines), many)
})

test('0.9.40 조직 요청 줄: 긴 글도 조각으로 나눠 그대로 받고, 모자라면 기다리고, 바뀌었거나 다른 설치의 것이면 받지 않음', () => {
  const soul = '따옴표 " 역슬래시 \\ 줄\n'.repeat(1_000)
  const body: OrgAskBody = { kind: 'set', bot: 'b2', base: { hash: HASH, model: null, effort: null }, set: { role: null, purpose: null, soul, model: null, effort: null } }
  const lines = packLines(ORG_ASK_TAG, HEAD, body)!
  assert.ok(lines.length > 1 && lines.every((line) => line.length <= MAX_LINE))
  const [packet] = packetsFor([...lines].reverse(), ORG_ASK_TAG, A, B)
  assert.deepEqual(parseAskBody(packet.value), body)
  assert.deepEqual(packetsFor(lines.slice(1), ORG_ASK_TAG, A, B), [])
  assert.deepEqual(packetsFor(lines, ORG_ASK_TAG, B, A), [])
  const forged = [lines[0].replace('따옴표', '바꾼글'), ...lines.slice(1)]
  assert.equal(packetsFor(forged, ORG_ASK_TAG, A, B)[0].value, null)
  assert.equal(packLines(ORG_ASK_TAG, HEAD, { ...body, set: { ...body.set, soul: 'x'.repeat(60_000) } }), null)
})

test('0.9.40 조직 설정 값: 총괄 팀장·주석·제어 문자·빈 요청은 받지 않음', () => {
  assert.deepEqual(orgSetOf({ role: 'none' }), { role: 'none', purpose: null, soul: null, model: null, effort: null })
  for (const bad of [null, {}, { role: '총괄 팀장' }, { purpose: '# 제목' }, { purpose: 'a <!-- b' }, { purpose: '두\n줄' }, { soul: 'a\u0000b' }, { model: 'a b;c' }]) assert.throws(() => orgSetOf(bad))
})
