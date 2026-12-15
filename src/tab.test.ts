import { assert, test } from 'orca/testing'
import { createCloseWatch, currentPlace, findPluginKey, goTo, openTab } from './tab'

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

/** 읽을 때마다 다음 화면을 내놓는 가짜 Orca. ''는 아무 작업 공간도 보이지 않는 빈 화면이다 */
function screens(...paths: string[]) {
  let at = 0
  return async () => {
    const path = paths[Math.min(at++, paths.length - 1)]
    return { worktrees: path ? [tree({ path })] : [] }
  }
}
const closeWatch = (run: ReturnType<typeof screens>, backs: string[]) =>
  createCloseWatch({
    run,
    tabFolder: FOLDER,
    back: async () => void backs.push('back'),
    stayAwake: async () => backs.push('awake'),
    wait: async () => undefined
  })

test('탭 폴더를 보다가 빈 화면이 되면 탭이 닫힌 것으로 보고 보던 곳으로 돌아간다', async () => {
  const backs: string[] = []
  await closeWatch(screens('/Users/me', '/Users/me', '/Users/me', '/Users/me', '', ''), backs).watch()
  assert.deepEqual(backs, ['awake', 'back'])
})

test('다른 곳으로 옮겨 가거나 빈 화면이 잠깐만 보이면 화면을 바꾸지 않는다', async () => {
  const backs: string[] = []
  // 사람이 다른 작업 공간을 고름: 그만둔다.
  await closeWatch(screens('/Users/me', '/work/app'), backs).watch()
  // 화면을 옮기는 사이 잠깐 빈 화면: 다시 보니 다른 곳이면 두고 그만둔다.
  await closeWatch(screens('/Users/me', '', '/work/app'), backs).watch()
  // 탭 폴더를 본 적 없이 빈 화면: 탭이 닫힌 것인지 알 수 없어 두고, 다른 곳으로 가면 그만둔다.
  await closeWatch(screens('', '', '/work/app'), backs).watch()
  assert.deepEqual(backs, [])
})

test('새로 지켜보면 앞서 지켜보던 것은 화면을 바꾸지 않고 그만둔다', async () => {
  const backs: string[] = []
  let release: () => void = () => undefined
  const watch = createCloseWatch({
    run: screens('/Users/me', ''),
    tabFolder: FOLDER,
    back: async () => void backs.push('back'),
    stayAwake: async () => undefined,
    wait: () => new Promise<void>((resolve) => (release = resolve))
  })
  const first = watch.watch()
  watch.stop()
  release()
  await first
  assert.deepEqual(backs, [])
})

test('타임라인 탭을 연 뒤 사이드바를 작업 현황 패널로 다시 연다', async () => {
  const calls: string[] = []
  const run = async (args: string[]) => {
    calls.push(args.join(' '))
    return { plugins: [{ pluginKey: 'me.hossam-orcaboard' }] }
  }
  await openTab(run, '/tab/current.hossam-work-timeline')
  assert.deepEqual(calls.slice(1), [
    'plugin open me.hossam-orcaboard --editor /tab/current.hossam-work-timeline',
    'plugin open me.hossam-orcaboard --panel board'
  ])
})
