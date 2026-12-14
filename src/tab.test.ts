import { assert, test } from 'orca/testing'
import { currentPlace, findPluginKey, goTo } from './tab'

const FOLDER = '/Users/me/.orca/hossam-work-board'
const tree = (more: Record<string, unknown>) => ({ worktreeId: 'r::/work/app', path: '/work/app', isActive: true, ...more })
const orca = (worktrees: unknown[], bots: unknown[] = []) => async (args: string[]) =>
  args[0] === 'bot' ? { bots } : { worktrees }

test('보던 곳이 작업 공간이면 그 id로, 봇의 홈이면 봇으로 돌아간다', async () => {
  assert.deepEqual(await currentPlace(orca([tree({ isActive: false }), tree({ worktreeId: 'r::/b', path: '/b' })]), FOLDER), {
    kind: 'workspace',
    id: 'r::/b'
  })
  const home = [tree({ botHome: true, bot: '팀장' })]
  const bots = [{ id: 'b9', name: '팀장', server: { name: 'windows' } }, { id: 'b1', name: '팀장' }]
  assert.deepEqual(await currentPlace(orca(home, bots), FOLDER), { kind: 'bot', botId: 'b1' })
  // 이름만으로 하나를 고를 수 없으면 짐작하지 않는다.
  assert.equal(await currentPlace(orca(home, [...bots, { id: 'b2', name: '팀장' }]), FOLDER), null)
})

test('탭이 열린 작업 공간과 돌아갈 수 없는 곳을 가린다', async () => {
  assert.equal(await currentPlace(orca([tree({ path: '/Users/me' })]), FOLDER), 'tab')
  assert.equal(await currentPlace(orca([tree({ path: '/Users/m' })]), FOLDER) === 'tab', false)
  assert.equal(await currentPlace(orca([tree({ worktreeId: 'folder:1' })]), FOLDER), null)
  assert.equal(await currentPlace(orca([]), FOLDER), null)
})

test('읽은 id만 명령과 주소에 넣는다', async () => {
  const calls: string[] = []
  const run = async (args: string[]) => void calls.push(args.join(' '))
  const openUrl = async (url: string) => void calls.push(url)
  await goTo({ kind: 'bot', botId: 'b1' }, run, openUrl)
  await goTo({ kind: 'workspace', id: 'r::/b' }, run, openUrl)
  assert.deepEqual(calls, ['orca://bot/b1', 'worktree activate --worktree id:r::/b'])
  const key = await findPluginKey(async () => ({ plugins: [{ pluginKey: 'a.b' }, { pluginKey: 'me.hossam-work-board' }] }))
  assert.equal(key, 'me.hossam-work-board')
})
