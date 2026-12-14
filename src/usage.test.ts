import { assert, test } from 'orca/testing'
import { createUsageReader } from './usage'

const READ = new Date(2026, 11, 14, 20, 40).getTime()
const RESET = new Date(2026, 11, 15, 0, 9, 59, 533).getTime()

/** `orca account list`의 모양. 화면에 보내면 안 되는 값도 함께 넣는다 */
function accounts(claude: Record<string, unknown> | null) {
  return {
    claude: { accounts: [{ id: 'secret-id', email: 'secret@example.com' }] },
    rateLimits: {
      claude: claude && {
        provider: 'claude',
        session: { usedPercent: 19, windowMinutes: 300, resetsAt: RESET, resetDescription: 'secret' },
        weekly: { usedPercent: 55, windowMinutes: 10080, resetsAt: null },
        fableWeekly: null,
        monthly: null,
        extraUsage: { enabled: true, spent: 91.4, spendLimit: 100, spentPercent: 91, currencyCode: 'USD' },
        updatedAt: READ,
        error: null,
        status: 'ok',
        planType: 'secret',
        usageMetadata: { readingAccount: { accountId: 'secret-id' } },
        ...claude
      }
    }
  }
}
const USAGE = {
  updatedAt: READ,
  failed: false,
  session: { used: 19, resetsAt: new Date(2026, 11, 15, 0, 10).getTime() },
  weekly: { used: 55, resetsAt: null },
  fableWeekly: null,
  extra: { spent: 91.4, limit: 100, currency: 'USD' }
}

test('필요한 숫자만 보내고 계정 정보는 보내지 않는다', async () => {
  const calls: string[] = []
  const usage = await createUsageReader(async (args) => {
    calls.push(args.join(' '))
    return accounts({})
  })()
  assert.deepEqual(usage, USAGE)
  assert.ok(!JSON.stringify(usage).includes('secret'))
  assert.deepEqual(calls, ['account list'])
})

test('꺼진 추가 사용은 빼고, 모양이 다른 값은 없는 값으로 본다', async () => {
  const usage = await createUsageReader(async () =>
    accounts({ session: { usedPercent: 'secret' }, extraUsage: { enabled: false, spent: 1 } })
  )()
  assert.deepEqual(usage, { ...USAGE, session: null, extra: null })
})

test('Claude를 쓰지 않는 컴퓨터에는 보낼 것이 없다', async () => {
  const none = { session: null, weekly: null, extraUsage: null }
  for (const claude of [
    null,
    { ...none, status: 'unavailable', error: 'x' },
    { ...none, status: 'fetching', updatedAt: 0 },
    { ...none, status: 'error', usageMetadata: { failureKind: 'missing-credentials' } }
  ]) {
    assert.equal(await createUsageReader(async () => accounts(claude))(), null)
  }
})

test('Orca가 새 값을 받지 못하면 남은 값과 실패를 함께 알리고, 오류 글은 보내지 않는다', async () => {
  const kept = await createUsageReader(async () =>
    accounts({ status: 'error', error: 'secret@example.com' })
  )()
  assert.deepEqual(kept, { ...USAGE, failed: true })
})

test('명령이 실패하면 마지막 값을 실패와 함께 보낸다', async () => {
  let answer: () => unknown = () => {
    throw new Error('secret')
  }
  const read = createUsageReader(async () => answer())
  const empty = { updatedAt: null, failed: true, session: null, weekly: null, fableWeekly: null, extra: null }
  assert.deepEqual(await read(), empty)
  const fail = answer
  answer = () => accounts({})
  await read()
  answer = fail
  assert.deepEqual(await read(), { ...USAGE, failed: true })
  // Claude를 쓰지 않는 컴퓨터로 알고 있으면 한 번 실패했다고 자리를 차지하지 않는다.
  answer = () => accounts(null)
  await read()
  answer = fail
  assert.equal(await read(), null)
})
