// 계정 로그인. CLI와 계정 목록은 가짜로 대신해 실제 계정을 건드리지 않는다
import { assert, test } from 'orca/testing'
import { createSignIn, type SignInState } from './signin'
import type { AiAccount, UsageReport } from './protocol'

const account = (id: string): AiAccount => ({ agent: 'codex', id, email: `${id}@example.com`, org: null, provider: null, workspace: null, plan: null, system: false, active: id === 'old', needsSignIn: false, usage: null })
const report = (...ids: string[]): UsageReport => ({ failed: false, ais: [], accounts: ids.map(account) })
const FAILED: UsageReport = { failed: true, ais: [] }

/** reads: 계정 목록을 읽을 때마다 차례로 줄 답 */
async function signIn(reads: UsageReport[]) {
  const states: SignInState[] = []
  const flow = createSignIn({
    run: async (args) => {
      const head = args.slice(0, 2).join(' ')
      if (head === 'worktree ps') return { worktrees: [{ hostId: 'local', path: '/w', address: { worktree: 'w' } }] }
      if (head === 'terminal create') return { terminal: { handle: 't' } }
      return { wait: { satisfied: true } }
    },
    read: async () => reads.shift() ?? FAILED,
    busy: { run: (work) => work() },
    changed: (state) => void states.push(state),
    now: () => 0,
    sleep: async () => undefined,
    platform: 'darwin'
  })
  await flow.start('codex', null)
  while (!states.at(-1)?.result) await new Promise((resolve) => setTimeout(resolve, 0))
  return states.at(-1)?.result
}

test('로그인 뒤 목록을 한 번 못 읽으면 다시 읽어 결과를 가린다', async () => {
  assert.equal((await signIn([report('old'), FAILED, report('old', 'new')]))?.ok, true)
})

test('로그인 뒤 목록을 끝내 못 읽으면 실패라고 단정하지 않는다', async () => {
  const result = await signIn([report('old'), FAILED, FAILED])
  assert.equal(result?.ok, false)
  assert.match(result?.text ?? '', /로그인됐는지 확인하지 못했습니다/)
  assert.ok(!/마치지 못했습니다|빠졌습니다/.test(result?.text ?? ''))
})
