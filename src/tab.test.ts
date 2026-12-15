import { assert, test } from 'orca/testing'
import { createCloseWatch, currentPlace, findPluginKey, goTo } from './tab'

const FOLDER = '/Users/me/.orca/hossam-orcaboard'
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
  const key = await findPluginKey(async () => ({ plugins: [{ pluginKey: 'a.b' }, { pluginKey: 'me.hossam-orcaboard' }] }))
  assert.equal(key, 'me.hossam-orcaboard')
})

test('탭이 닫혀 요청이 끊기면 탭 폴더를 보고 있을 때만 보던 곳으로 돌아간다', async () => {
  let at = '/Users/me'
  let backs = 0
  let settle: () => void = () => undefined
  const watch = createCloseWatch({
    run: async () => ({ worktrees: [tree({ path: at })] }),
    tabFolder: FOLDER,
    back: async () => void backs++,
    wait: () => new Promise<void>((resolve) => (settle = resolve)),
    hold: 60_000
  })
  const close = () => {
    const stop = new AbortController()
    return { done: watch(stop.signal), stop: () => stop.abort() }
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

  // 탭을 닫음: 탭 폴더의 빈 작업 공간이 남아 있으면 돌아간다.
  const first = close()
  first.stop()
  await tick()
  settle()
  await first.done
  assert.equal(backs, 1)

  // 탭이 다시 그려짐: 끊긴 뒤 곧 다시 걸면 옮기지 않는다.
  const again = close()
  again.stop()
  await tick()
  const redrawn = close()
  settle()
  await again.done
  assert.equal(backs, 1)
  redrawn.stop()
  await tick()

  // 다른 곳으로 옮겨 가 탭이 가려짐: 사람이 고른 화면이라 두고, 돌아갈 곳을 몰라도 두기만 한다.
  at = '/work/app'
  settle()
  await redrawn.done
  assert.equal(backs, 1)
})

test('끊기지 않은 요청은 시간이 되면 끝나 탭이 다시 건다', async () => {
  let backs = 0
  const watch = createCloseWatch({
    run: orca([tree({ path: '/Users/me' })]),
    tabFolder: FOLDER,
    back: async () => void backs++,
    hold: 5
  })
  assert.equal(await watch(new AbortController().signal), null)
  assert.equal(backs, 0)
})
