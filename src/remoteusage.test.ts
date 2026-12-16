import { assert, test } from 'orca/testing'
import type { Usage, UsageReport } from './protocol'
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

function publisher(reports: UsageReport[], own: string[] = []) {
  let now = NOW
  const logged: string[] = []
  let i = 0
  const pub = createUsagePublisher({
    read: async () => reports[Math.min(i++, reports.length - 1)],
    ownLines: async () => [...own, ...logged],
    log: (line) => void logged.push(line),
    now: () => now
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
