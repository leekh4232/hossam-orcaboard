import { assert, test } from 'orca/testing'
import type { AiAccount } from './protocol'
import { createUsageMemory, USAGE_MEMORY_KEY } from './usagememory'

const NOW = Date.UTC(2026, 11, 23, 3, 0, 0)
const HOUR = 60 * 60_000
const USAGE: NonNullable<AiAccount['usage']> = {
  updatedAt: NOW,
  failed: false,
  limits: [
    { name: '5시간', kind: 'session', window: { used: 40, resetsAt: null } },
    { name: '주간', kind: 'weekly', window: { used: 70, resetsAt: NOW + 48 * HOUR } }
  ],
  extra: null
}
const account = (more: Partial<AiAccount> = {}): AiAccount => ({ agent: 'claude', id: 'c1', email: 'user@example.com', org: 'org-1', provider: null, workspace: null, active: true, system: false, usage: USAGE, ...more }) as AiAccount

function memoryAt() {
  const saved = new Map<string, unknown>()
  const clock = { now: NOW }
  const open = () => createUsageMemory({ get: async (key) => saved.get(key) ?? null, set: async (key, value) => void saved.set(key, structuredClone(value)) }, () => clock.now)
  return { saved, clock, open }
}

test('0.9.40 계정 사용량 기억: 빠진 값을 다시 켠 뒤에도 읽은 시각과 함께 채우고, 이메일은 저장하지 않음', async () => {
  const { saved, clock, open } = memoryAt()
  assert.deepEqual(await open().fill([account()], ['claude']), [account()])
  assert.ok(!JSON.stringify(saved.get(USAGE_MEMORY_KEY)).includes('user@example.com'))
  clock.now = NOW + 3 * HOUR
  const [kept] = await open().fill([account({ active: false, usage: null })], ['claude'])
  assert.deepEqual(kept.usage, USAGE)
  // 풀리는 시각을 모르는 5시간 기간은 5시간이 지나면 비움
  clock.now = NOW + 6 * HOUR
  const [later] = await open().fill([account({ usage: null })], ['claude'])
  assert.deepEqual(later.usage?.limits.map((l) => l.window?.used ?? null), [null, 70])
})

test('0.9.40 계정 사용량 기억: 새 값이 오면 바꾸고, 다른 계정으로 바뀌었거나 등록을 뺀 계정은 채우지 않음', async () => {
  const { open } = memoryAt()
  const memory = open()
  await memory.fill([account()], ['claude'])
  const fresh = { ...USAGE, updatedAt: NOW + HOUR, limits: [{ name: '주간', kind: 'weekly' as const, window: { used: 75, resetsAt: null } }] }
  await memory.fill([account({ usage: fresh })], ['claude'])
  assert.deepEqual((await memory.fill([account({ usage: null })], ['claude']))[0].usage, fresh)
  assert.equal((await memory.fill([account({ usage: null, org: 'org-2' })], ['claude']))[0].usage, null)
  await memory.fill([], ['claude'])
  assert.equal((await memory.fill([account({ usage: null })], ['claude']))[0].usage, null)
})

test('저장소를 읽지 못하면 기억을 덮어쓰지 않고 다음에 다시 읽는다', async () => {
  const { saved, clock, open } = memoryAt()
  await open().fill([account()], ['claude'])
  const before = structuredClone(saved.get(USAGE_MEMORY_KEY))
  let broken = true
  const memory = createUsageMemory(
    {
      get: async (key) => {
        if (broken) throw new Error('읽기 실패')
        return saved.get(key)
      },
      set: async (key, value) => void saved.set(key, structuredClone(value))
    },
    () => clock.now
  )
  assert.deepEqual(await memory.fill([account({ usage: null })], ['claude']), [account({ usage: null })])
  assert.deepEqual(saved.get(USAGE_MEMORY_KEY), before)
  broken = false
  assert.equal((await memory.fill([account({ usage: null })], ['claude']))[0].usage?.limits[1].window?.used, 70)
})
