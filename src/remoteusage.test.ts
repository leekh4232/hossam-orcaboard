import { assert, test } from 'orca/testing'
import type { AiAccount, Usage, UsageReport } from './protocol'
import {
  createLogCache,
  createRemoteUsage,
  createUsagePublisher,
  lastUsage,
  parseUsageLine,
  USAGE_BEAT_MS,
  USAGE_MIN_MS,
  USAGE_STALE_MS,
  USAGE_TAG,
  usageLineOf
} from './remoteusage'

const NOW = Date.UTC(2026, 11, 14, 12, 0)
const MIN = 60_000

const claude = (used: number, more: Partial<Usage> = {}): Usage => ({
  agent: 'claude',
  updatedAt: NOW,
  failed: false,
  limits: [
    { name: '5시간', kind: 'session', window: { used, resetsAt: NOW + 60 * MIN } },
    { name: '주간', kind: 'weekly', window: { used: 10, resetsAt: NOW + 3 * 24 * 60 * MIN } }
  ],
  extra: null,
  account: 'user@example.com',
  ...more
})

test('사용량 한 줄은 정해 둔 값만 담고 검사를 통과한다', () => {
  const line = usageLineOf({ at: NOW, ais: [claude(40)] })
  assert.ok(line.startsWith(USAGE_TAG))
  assert.ok(line.length < 8192)
  assert.deepEqual(parseUsageLine(line), { at: NOW, ais: [claude(40)] })
  // 토큰처럼 정해 두지 않은 칸은 받는 쪽에서도 버린다
  const extra = JSON.parse(line.slice(USAGE_TAG.length))
  extra.ais[0].token = 'secret'
  assert.equal(JSON.stringify(parseUsageLine(USAGE_TAG + JSON.stringify(extra))).includes('secret'), false)
})

test('0.9.31 컴퓨터 이름: 줄에 담아 받고, 이상한 이름은 그 칸만 버린다', () => {
  assert.deepEqual(parseUsageLine(usageLineOf({ at: NOW, ais: [claude(1)], name: 'Mac Studio' })), { at: NOW, ais: [claude(1)], name: 'Mac Studio' })
  const named = (name: unknown) => parseUsageLine(USAGE_TAG + JSON.stringify({ at: NOW, ais: [claude(1)], name }))
  assert.deepEqual(named('<b>'), { at: NOW, ais: [claude(1)] })
  assert.deepEqual(named('x'.repeat(64)), { at: NOW, ais: [claude(1)] })
})

test('원격에서 온 이상한 값은 그 줄을 버린다', () => {
  const bad = (ais: unknown, at: unknown = NOW) => parseUsageLine(USAGE_TAG + JSON.stringify({ at, ais }))
  assert.equal(bad([{ ...claude(1), agent: 'Claude<script>' }]), null)
  assert.equal(bad([{ ...claude(1), account: 'a b<c>' }]), null)
  assert.equal(bad([{ ...claude(1), account: 'x'.repeat(255) }]), null)
  assert.equal(bad([claude(-1)]), null)
  assert.equal(bad([claude(20_000)]), null)
  assert.equal(bad([{ ...claude(1), extra: { spent: 1, limit: 2, currency: 'won' } }]), null)
  assert.equal(bad(new Array(9).fill(claude(1))), null)
  assert.equal(bad([claude(1)], 'soon'), null)
  assert.equal(parseUsageLine(USAGE_TAG + '{'), null)
  assert.equal(parseUsageLine(USAGE_TAG + 'x'.repeat(8200)), null)
  assert.equal(parseUsageLine('orcaboard-avatar/1 {}'), null)
  // 마지막으로 맞는 줄을 쓴다. 그림 줄과 섞여 있어도 된다
  const lines = [
    { line: usageLineOf({ at: NOW - 5 * MIN, ais: [claude(1)] }) },
    { line: 'orcaboard-avatar/1 {"id":"x"}' },
    { line: usageLineOf({ at: NOW, ais: [claude(2)] }) },
    { line: USAGE_TAG + 'broken' }
  ]
  assert.equal(lastUsage(lines)?.at, NOW)
})

function publisher(reports: UsageReport[], own: string[] = [], share = () => true) {
  let now = NOW
  const logged: string[] = []
  let i = 0
  const pub = createUsagePublisher({
    read: async () => reports[Math.min(i++, reports.length - 1)],
    ownLines: async () => [...own, ...logged],
    log: (line) => void logged.push(line),
    now: () => now,
    share: async () => share()
  })
  return { pub, logged, advance: (ms: number) => void (now += ms) }
}

test('바뀌었을 때만, 10분에 한 번을 넘기지 않고 남기며, 바뀌지 않아도 30분마다 한 번 남긴다', async () => {
  const report = (used: number): UsageReport => ({ failed: false, ais: [claude(used)] })
  const { pub, logged, advance } = publisher([report(10), report(11), report(12), report(12), report(12), report(12)])
  assert.equal(await pub.publish(true), true)
  // 1분 뒤 바뀜: 10분이 안 되어 남기지 않는다
  advance(MIN)
  assert.equal(await pub.publish(false), false)
  // 10분 뒤 바뀜: 남긴다
  advance(USAGE_MIN_MS)
  assert.equal(await pub.publish(false), true)
  // 바뀌지 않음: 30분 전에는 남기지 않는다
  advance(USAGE_MIN_MS)
  assert.equal(await pub.publish(false), false)
  advance(USAGE_BEAT_MS)
  assert.equal(await pub.publish(false), true)
  assert.equal(logged.length, 3)
  // Orca가 값을 받은 시각만 바뀐 것은 바뀐 것으로 치지 않는다
  const same = publisher([report(10), { failed: false, ais: [claude(10, { updatedAt: NOW + 20 * MIN })] }])
  await same.pub.publish(true)
  same.advance(USAGE_MIN_MS + MIN)
  assert.equal(await same.pub.publish(false), false)
})

test('읽은 사용량이 없으면 남기지 않고, 자기 기록에서 줄이 밀려났으면 다시 남긴다', async () => {
  const empty = publisher([{ failed: true, ais: [] }])
  assert.equal(await empty.pub.publish(true), false)
  assert.equal(empty.logged.length, 0)
  // 다시 켠 뒤: 자기 기록에 2분 전 줄이 남아 있으면 기다린다
  const kept = publisher([{ failed: false, ais: [claude(5)] }], [usageLineOf({ at: NOW - 2 * MIN, ais: [claude(5)] })])
  assert.equal(await kept.pub.publish(true), false)
  // 자기 기록이 비었으면 바로 남긴다
  const gone = publisher([{ failed: false, ais: [claude(5)] }])
  assert.equal(await gone.pub.publish(true), true)
})

test('컴퓨터마다 받은 값과 받은 시각을 알리고, 지어내지 않는다', async () => {
  let now = NOW
  const logs = new Map<string, unknown>([
    ['win', { lines: [{ line: usageLineOf({ at: NOW - 2 * MIN, ais: [claude(30)] }) }] }],
    ['old', { lines: [{ line: 'orcaboard-avatar/1 {}' }] }]
  ])
  const read = createRemoteUsage({
    servers: async () => [
      { name: 'windows', on: 'win' },
      { name: 'old-box', on: 'old' },
      { name: 'gone', on: 'gone' }
    ],
    logs: async (on) => {
      if (!logs.has(on)) throw new Error('연결 안 됨')
      return logs.get(on)
    },
    computerName: (name) => (name === 'windows' ? '윈도우' : name),
    now: () => now
  })
  const first = await read()
  assert.deepEqual(first.map(({ computer, state, at }) => [computer, state, at]), [
    ['윈도우', 'ok', NOW - 2 * MIN],
    ['old-box', 'none', null],
    ['gone', 'offline', null]
  ])
  assert.equal(first[0].report?.ais[0].limits[0].window?.used, 30)
  assert.equal(first[1].report, null)
  // 끊기면 앞서 받은 값을 받은 시각과 함께 두고 지금 값으로 치지 않는다
  logs.delete('win')
  const cut = (await read())[0]
  assert.equal(cut.state, 'offline')
  assert.equal(cut.at, NOW - 2 * MIN)
  assert.equal(cut.report?.failed, true)
  // 줄이 밀려나 비어도 앞서 받은 값을 두고, 오래되면 낡은 값으로 알린다
  logs.set('win', { lines: [] })
  now += USAGE_STALE_MS
  const stale = (await read())[0]
  assert.equal(stale.state, 'stale')
  assert.equal(stale.at, NOW - 2 * MIN)
  // 서버 목록을 읽지 못하면 빈 목록
  const none = createRemoteUsage({ servers: async () => Promise.reject(new Error('x')), logs: async () => null, computerName: String, now: () => NOW })
  assert.deepEqual(await none(), [])
})

test('그림과 사용량은 서버마다 기록을 한 번만 읽는다', async () => {
  let now = NOW
  const calls: string[] = []
  const cache = createLogCache(
    async (on) => {
      calls.push(on)
      if (on === 'bad') throw new Error('x')
      return { lines: [] }
    },
    () => now,
    45_000,
    60_000
  )
  await cache('win')
  await cache('win')
  await cache('bad').catch(() => undefined)
  await cache('bad').catch(() => undefined)
  assert.deepEqual(calls, ['win', 'bad'])
  now += 46_000
  await cache('win')
  await cache('bad').catch(() => undefined)
  assert.deepEqual(calls, ['win', 'bad', 'win'])
  now += 15_000
  await cache('bad').catch(() => undefined)
  assert.deepEqual(calls, ['win', 'bad', 'win', 'bad'])
})

// 0.9.15 계정 목록. 예시 주소와 지어낸 id만 쓴다
const account = (more: Partial<AiAccount> = {}): AiAccount => ({
  agent: 'claude',
  id: null,
  email: 'spare@example.com',
  org: 'org-b',
  provider: null,
  workspace: null,
  plan: null,
  system: false,
  active: false,
  needsSignIn: false,
  usage: { updatedAt: NOW, failed: false, limits: claude(30).limits, extra: null },
  ...more
})

test('계정 목록을 계정 id와 함께 남기고(0.9.16), 받는 쪽은 검사한다', async () => {
  const { pub, logged } = publisher([{ failed: false, ais: [claude(40)], accounts: [account({ id: 'local-id' }), account({ id: 'system', system: true, active: true, email: 'me@example.com', plan: 'Personal (Pro)' })] }])
  assert.equal(await pub.publish(true), true)
  const got = parseUsageLine(logged[0])
  assert.deepEqual(got?.accounts, [account({ id: 'local-id' }), account({ id: 'system', system: true, active: true, email: 'me@example.com', plan: 'Personal (Pro)' })])
  // 계정 목록이 틀리면 그것만 버리고 ais는 쓴다
  const bad = (accounts: unknown) => parseUsageLine(USAGE_TAG + JSON.stringify({ at: NOW, ais: [claude(1)], accounts }))
  for (const wrong of [[{ ...account(), email: 'a b' }], [{ ...account(), org: 'x'.repeat(81) }], [{ ...account(), active: 'yes' }], [{ ...account(), id: 'a b' }], [{ ...account(), id: 'x'.repeat(65) }], [{ ...account(), usage: { failed: false } }], new Array(25).fill(account({ usage: null }))]) {
    const parsed = bad(wrong)
    assert.deepEqual(parsed?.ais, [claude(1)])
    assert.equal(parsed?.accounts, undefined)
  }
})

test('옛 판과 섞여도 읽는다: 계정 목록이 없는 줄은 ais만, 계정 목록이 든 줄의 모르는 키는 버린다', async () => {
  const old = usageLineOf({ at: NOW, ais: [claude(10)] })
  assert.deepEqual(parseUsageLine(old), { at: NOW, ais: [claude(10)] })
  const read = createRemoteUsage({
    servers: async () => [{ name: 'old', on: 'old' }, { name: 'new', on: 'new' }],
    logs: async (on) => ({ lines: [{ line: on === 'old' ? old : usageLineOf({ at: NOW, ais: [claude(10)], accounts: [account()] }) }] }),
    computerName: (name) => name,
    now: () => NOW
  })
  const [oldOne, newOne] = await read()
  assert.equal(oldOne.report?.accounts, undefined)
  assert.deepEqual(newOne.report?.accounts, [account()])
  // 새 판 줄을 옛 판 검사(계정 목록을 모름)로 읽어도 ais는 그대로다: 모르는 키는 건너뛴다
  const extra = JSON.parse(usageLineOf({ at: NOW, ais: [claude(10)], accounts: [account({ ...{ token: 'secret' } } as Partial<AiAccount>)] }).slice(USAGE_TAG.length))
  assert.equal(JSON.stringify(parseUsageLine(USAGE_TAG + JSON.stringify(extra))).includes('secret'), false)
})

test('줄이 길면 쓰지 않는 계정의 사용량부터 빼고, 그래도 길면 계정 목록을 뺀다', async () => {
  const many = (n: number, plan: string | null) => Array.from({ length: n }, (_, i) => account({ email: `user${i}@example.com`, org: `org-${'x'.repeat(70)}-${i}`, plan }))
  const short = publisher([{ failed: false, ais: [claude(40)], accounts: many(20, null) }])
  await short.pub.publish(true)
  const parsed = parseUsageLine(short.logged[0])
  assert.ok(short.logged[0].length <= 8000)
  assert.equal(parsed?.accounts?.length, 20)
  assert.ok(parsed?.accounts?.every((one) => one.usage === null))
  const huge = publisher([{ failed: false, ais: [claude(40)], accounts: many(24, 'x'.repeat(40)).map((one) => ({ ...one, active: true })) }])
  await huge.pub.publish(true)
  assert.ok(huge.logged[0].length <= 8000)
  assert.equal(parseUsageLine(huge.logged[0])?.accounts, undefined)
})

test("메일이나 이름에 '와 &가 있어도 그 컴퓨터의 사용량을 받는다", () => {
  const mail = "o'neil&co@example.com"
  const one = { agent: 'claude', id: 'c1', email: mail, org: null, provider: null, workspace: "Kim's & Co", plan: "Kim's plan", system: false, active: false, needsSignIn: false, usage: null }
  const sent = parseUsageLine(usageLineOf({ at: NOW, ais: [claude(1, { account: mail })], accounts: [{ ...one, workspace: 'w&1' }], name: "Kwangho's Mac" }))
  assert.equal(sent?.ais[0].account, mail)
  assert.equal(sent?.accounts?.[0].email, mail)
  assert.equal(sent?.name, "Kwangho's Mac")
})

test('기억해 둔 메일을 읽지 못하면 덮어쓰지 않는다', async () => {
  let writes = 0
  const system: AiAccount = { agent: 'claude', id: 'system', email: 'user@example.com', org: null, provider: null, workspace: null, plan: null, system: true, active: true, needsSignIn: false, usage: null }
  const read = createRemoteUsage({
    servers: async () => [{ name: 'win', on: 'win' }],
    logs: async () => ({ lines: [{ line: usageLineOf({ at: NOW, ais: [claude(1)], accounts: [system] }) }] }),
    computerName: (name) => name,
    now: () => NOW,
    storage: { get: async () => Promise.reject(new Error('읽기 실패')), set: async () => void writes++ }
  })
  assert.equal((await read())[0].state, 'ok')
  assert.equal(writes, 0)
})

test('0.9.55 공유를 끄면 계정 정보를 남기지 않고, 전에 남긴 것이 있으면 빈 줄 하나로 가린다', async () => {
  const report: UsageReport = { failed: false, ais: [claude(10)] }
  // 처음부터 꺼져 있으면 아무 줄도 남기지 않는다
  const off = publisher([report], [], () => false)
  await off.pub.publish(true)
  assert.deepEqual(off.logged, [])
  let on = true
  const { pub, logged, advance } = publisher([report], [], () => on)
  await pub.publish(true)
  assert.equal(lastUsage(logged.map((line) => ({ line })))?.ais.length, 1)
  on = false
  for (let i = 0; i < 3; i++) {
    advance(USAGE_BEAT_MS)
    await pub.publish(true)
  }
  assert.equal(logged.length, 2)
  assert.deepEqual(lastUsage(logged.map((line) => ({ line })))?.ais, [])
  assert.ok(!logged[1].includes('@'))
  on = true
  await pub.publish(true)
  assert.equal(lastUsage(logged.map((line) => ({ line })))?.ais.length, 1)
})
