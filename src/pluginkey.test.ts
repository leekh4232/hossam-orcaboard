import { assert, test } from 'orca/testing'
import { createKeyOn, isOwnKey } from './pluginkey'

test('설치 방법이 다른 컴퓨터의 key를 찾고, 읽지 못하면 자기 key를 쓴다', async () => {
  const lists: Record<string, unknown> = {
    same: { plugins: [{ pluginKey: 'local.hossam-orcaboard', status: 'running' }, { pluginKey: 'me.hossam-orcaboard', status: 'disabled' }] },
    other: { plugins: [{ pluginKey: 'a.other', status: 'running' }, { pluginKey: 'x.hossam-orcaboard', status: 'disabled' }, { pluginKey: 'local.hossam-orcaboard', status: 'running' }] },
    none: { plugins: [] }
  }
  let calls = 0
  const run = async (args: string[]) => {
    calls++
    const answer = lists[args.at(-1)!]
    if (!answer) throw new Error('끊김')
    return answer
  }
  const keyOn = createKeyOn(run as never, 'me.hossam-orcaboard', () => 0)
  assert.equal(await keyOn('same'), 'me.hossam-orcaboard')
  assert.equal(await keyOn('other'), 'local.hossam-orcaboard')
  assert.equal(await keyOn('none'), 'me.hossam-orcaboard')
  assert.equal(await keyOn('off'), 'me.hossam-orcaboard')
  const before = calls
  await keyOn('same')
  assert.equal(calls, before)
  assert.ok(isOwnKey('local.hossam-orcaboard') && !isOwnKey('a.other') && !isOwnKey('a.b.hossam-orcaboard'))
})
