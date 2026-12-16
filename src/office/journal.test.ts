import { assert, test } from 'orca/testing'
import { createRun } from './cli'
import { perform, type Target } from './journal'

const TARGET: Target = { repoId: 'r1', name: 'a', path: '/home/me/workspace/a', home: '~/workspace/a', kind: 'git', hidden: true }

function fakeRun() {
  const calls: string[][] = []
  const run = createRun(async (args) => {
    calls.push(args)
    if (args[0] === 'project' && args[1] === 'setups') return { setups: [{ id: 'r1', repoId: 'r1', hostId: 'local' }] }
    if (args[0] === 'repo' && args[1] === 'add') return { repo: { id: 'r2' } }
    return {}
  })
  return { run, calls }
}

const opts = { verified: true, source: 'panel' as const, now: 1000, id: 'j1' }

test('숨김 결과(숨김 ↔ 해제)', async () => {
  const { run, calls } = fakeRun()
  const entry = await perform(run, 'hide', { ...TARGET, hidden: false }, opts)
  assert.equal(entry.ok, true)
  assert.deepEqual(calls, [['repo', 'hide', '--repo', 'id:r1']])
  assert.deepEqual([entry.before.hidden, entry.after.hidden], [false, true])
})

test('등록 해제는 setup을 찾아 --force로, 검증 표시가 없으면 실패 기록', async () => {
  const { run, calls } = fakeRun()
  const entry = await perform(run, 'unregister', TARGET, opts)
  assert.equal(entry.ok, true)
  assert.deepEqual(calls.at(-1), ['project', 'setup-delete', '--setup', 'r1', '--force'])
  assert.deepEqual(entry.after, { hidden: false, registered: false })

  const refused = await perform(fakeRun().run, 'unregister', TARGET, { ...opts, verified: false })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /0단계 검증/)
})
