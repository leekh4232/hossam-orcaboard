import { assert, test } from 'orca/testing'
import { accountOf, createUsageReader } from './usage'

const READ = new Date(2026, 11, 14, 20, 40).getTime()
const RESET = new Date(2026, 11, 15, 0, 9, 59, 533).getTime()

/** `orca account list`의 모양. 화면에 보내면 안 되는 값도 함께 넣는다 */
function accounts(claude: Record<string, unknown> | null) {
  return {
    claude: { accounts: [{ id: 'secret-id', email: 'user@example.com', organizationUuid: 'secret-org' }] },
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
  agent: 'claude',
  updatedAt: READ,
  failed: false,
  limits: [
    { name: '5시간', kind: 'session', window: { used: 19, resetsAt: new Date(2026, 11, 15, 0, 10).getTime() } },
    { name: '주간', kind: 'weekly', window: { used: 55, resetsAt: null } }
  ],
  extra: { spent: 91.4, limit: 100, currency: 'USD' },
  account: 'user@example.com'
}
const CODEX = {
  provider: 'codex',
  session: null,
  weekly: { usedPercent: 11, windowMinutes: 10080, resetsAt: null },
  monthly: null,
  updatedAt: READ,
  error: null,
  status: 'ok',
  usageMetadata: { readingAccount: { accountId: 'secret-id' } }
}
const report = (...ais: unknown[]) => ({ failed: false, ais })

// 0.9.0: 숫자를 읽은 계정의 이메일은 보낸다(주인 요청). 계정 id·조직·요금제 같은 다른 값은 여전히 보내지 않는다
test('필요한 숫자와 그 숫자를 읽은 계정의 이메일만 보낸다', async () => {
  const calls: string[] = []
  const usage = await createUsageReader(async (args) => {
    calls.push(args.join(' '))
    return accounts({})
  })()
  assert.deepEqual(usage, report(USAGE))
  assert.ok(!JSON.stringify(usage).includes('secret'))
  assert.deepEqual(calls, ['account list'])
})

test('꺼진 추가 사용은 빼고, 모양이 다른 값은 없는 값으로 본다', async () => {
  const usage = await createUsageReader(async () =>
    accounts({ session: { usedPercent: 'secret' }, extraUsage: { enabled: false, spent: 1 } })
  )()
  const limits = [{ ...USAGE.limits[0], window: null }, USAGE.limits[1]]
  assert.deepEqual(usage, report({ ...USAGE, limits, extra: null }))
})

test('여러 AI를 따로 보내고, 한 AI에 없는 기간은 그 칸만 비운다', async () => {
  const fable = { usedPercent: 21, windowMinutes: 10080, resetsAt: null }
  const answer = accounts({ fableWeekly: fable })
  const usage = await createUsageReader(async () => ({
    ...answer,
    rateLimits: { ...answer.rateLimits, codex: CODEX, gemini: { session: null, status: 'unavailable' } }
  }))()
  const claude = { ...USAGE, limits: [...USAGE.limits, { name: 'Fable 주간', kind: 'model', window: { used: 21, resetsAt: null } }] }
  const codex = {
    agent: 'codex',
    updatedAt: READ,
    failed: false,
    limits: [
      { name: '5시간', kind: 'session', window: null },
      { name: '주간', kind: 'weekly', window: { used: 11, resetsAt: null } }
    ],
    extra: null,
    // codex 계정 목록이 없어 숫자를 읽은 계정을 알 수 없다: 짐작하지 않고 비운다
    account: null
  }
  assert.deepEqual(usage, report(claude, codex))
})

test('쓰지 않는 AI는 보내지 않고, 아무 AI도 없으면 빈 목록이다', async () => {
  const none = { session: null, weekly: null, extraUsage: null }
  for (const claude of [
    null,
    { ...none, status: 'unavailable', error: 'x' },
    { ...none, status: 'fetching', updatedAt: 0 },
    { ...none, status: 'error', usageMetadata: { failureKind: 'missing-credentials' } }
  ]) {
    assert.deepEqual(await createUsageReader(async () => accounts(claude))(), report())
  }
})

test('Orca가 새 값을 받지 못하면 남은 값과 실패를 함께 알리고, 오류 글은 보내지 않는다', async () => {
  const kept = await createUsageReader(async () =>
    accounts({ status: 'error', error: 'secret@example.com' })
  )()
  assert.deepEqual(kept, report({ ...USAGE, failed: true }))
})

test('명령이 실패하면 마지막 값을 실패와 함께 보낸다', async () => {
  let answer: () => unknown = () => {
    throw new Error('secret')
  }
  const read = createUsageReader(async () => answer())
  assert.deepEqual(await read(), { failed: true, ais: [] })
  const fail = answer
  answer = () => accounts({})
  await read()
  answer = fail
  assert.deepEqual(await read(), { failed: true, ais: [{ ...USAGE, failed: true }] })
  // 쓰는 AI가 없는 컴퓨터로 알고 있으면 실패해도 빈 목록이다.
  answer = () => accounts(null)
  await read()
  answer = fail
  assert.deepEqual(await read(), { failed: true, ais: [] })
})

// 0.9.0 사용량 옆 계정. 실제 이메일 대신 예시 주소만 쓴다
test('계정: 숫자를 읽은 계정이 먼저이고, 없으면 실행 환경별 활성 계정, 그다음 시스템 기본 계정', () => {
  const codex = (meta: unknown, more: Record<string, unknown> = {}) => ({
    codex: {
      accounts: [
        { id: 'a1', email: 'first@example.com' },
        { id: 'a2', email: 'active@example.com' }
      ],
      activeAccountId: 'a2',
      activeAccountIdsByRuntime: { host: 'a2', wsl: {} },
      systemDefault: { email: 'system@example.com' },
      ...more
    },
    rateLimits: { codex: { status: 'ok', usageMetadata: meta } }
  })
  // 목록의 첫 계정이 아니라 활성 계정
  assert.equal(accountOf(codex(undefined), 'codex'), 'active@example.com')
  // 숫자를 읽은 계정이 다르면 그 계정
  assert.equal(accountOf(codex({ readingAccount: { accountId: 'a1' } }), 'codex'), 'first@example.com')
  // 숫자를 시스템 기본 자격 증명으로 읽었으면 시스템 기본 계정
  assert.equal(accountOf(codex({ readingAccount: { accountId: null } }), 'codex'), 'system@example.com')
  // 읽은 계정을 목록에서 찾지 못하면 비움
  assert.equal(accountOf(codex({ readingAccount: { accountId: 'gone' } }), 'codex'), null)
  // 실행 환경별 값이 activeAccountId보다 먼저
  assert.equal(accountOf(codex(undefined, { activeAccountId: 'a1', activeAccountIdsByRuntime: { host: 'a2' } }), 'codex'), 'active@example.com')
  // 활성 계정이 없으면 시스템 기본(Claude는 systemDefaultEmail)
  const claude = { claude: { accounts: [{ id: 'c1', email: 'listed@example.com' }], activeAccountId: null, systemDefaultEmail: 'user@example.com' }, rateLimits: { claude: { status: 'ok' } } }
  assert.equal(accountOf(claude, 'claude'), 'user@example.com')
  // 아무것도 모르면 비움
  assert.equal(accountOf({ rateLimits: { gemini: { status: 'ok' } } }, 'gemini'), null)
  assert.equal(accountOf({ claude: { accounts: [] } }, 'claude'), null)
})
