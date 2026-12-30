import { assert, test } from 'orca/testing'
import { findPluginKey, openLocal } from './tab'

test('실행 중인 폴더로 자기 이름을 찾는다. 꺼진 옛 설치본이 먼저 나와도 고르지 않는다', async () => {
  const plugins = [
    { pluginKey: 'leekh4232.hossam-orcaboard', source: { kind: 'github', contentHash: null } },
    { pluginKey: 'local.hossam-orcaboard', source: { kind: 'local-path', reference: '/src/board', contentHash: 'e191' } }
  ]
  const list = async () => ({ plugins })
  assert.equal(await findPluginKey(list, '/orca/plugins/local.hossam-orcaboard/e191/'), 'local.hossam-orcaboard')
  // 개발 모드는 원본 폴더에서 바로 돈다
  assert.equal(await findPluginKey(list, '/src/board/'), 'local.hossam-orcaboard')
  await assert.rejects(findPluginKey(list, '/somewhere/else/'))
})

/** openLocal을 돌리고 부른 일을 차례로 적는다. fails에 든 말로 시작하는 일은 실패한다 */
async function openWith(fails: string[], worktreeId = 'r::/b', remoteHost?: string, site = 'http://x', workspaceKey = 'folder:79ad') {
  const calls: string[] = []
  const call = async (line: string) => {
    calls.push(line)
    if (fails.some((start) => line.startsWith(start))) throw new Error(line)
  }
  let links = 0
  const opening = openLocal(() => `${site}/${++links}`, {
    runOrca: async (args) => {
      await call(args.join(' '))
      if (args[0] === 'window') return { windows: [{ view: { activeWorkspace: remoteHost ? { hostId: remoteHost, workspaceKey } : null } }] }
      return { worktrees: [{ worktreeId: 'r::/a', isActive: false }, { worktreeId, isActive: remoteHost === undefined }] }
    },
    openUrl: (url) => call(`browser ${url}`),
    openBoard: () => call('board'),
    showFloating: () => call('floating'),
    log: () => undefined
  })
  const error = await opening.then(() => null, (reason: Error) => reason.message)
  return { calls, error }
}

test('로컬 화면은 지금 보는 작업 공간에 Orca 탭으로 앞으로 보이게 열고 패널을 다시 보인다', async () => {
  const calls = ['worktree ps --limit 500', 'tab create --url http://x/1 --worktree id:r::/b --focus', 'board']
  assert.deepEqual(await openWith([]), { calls, error: null })
  // 패널을 다시 보이지 못해도 화면은 열렸다
  assert.deepEqual(await openWith(['board']), { calls, error: null })
  // 묶음 폴더는 id를 그대로 쓴다
  assert.equal((await openWith([], 'folder:79ad')).calls[1], 'tab create --url http://x/1 --worktree folder:79ad --focus')
})

test('Orca 탭을 열지 못하면 새 주소로 기본 브라우저에 열고, 둘 다 못 열 때만 던진다', async () => {
  const fallback = await openWith(['tab create'])
  assert.equal(fallback.calls.at(-1), 'browser http://x/2')
  assert.equal(fallback.error, null)
  assert.deepEqual((await openWith(['worktree ps'])).calls, ['worktree ps --limit 500', 'browser http://x/2'])
  assert.equal((await openWith(['tab create', 'browser'])).error, 'browser http://x/2')
})

test('페어링된 컴퓨터의 작업 공간을 보고 있으면 이 컴퓨터의 떠 있는 작업 공간에 열고 펼친다', async () => {
  const create = 'tab create --url http://x/1 --worktree global-floating-terminal --focus'
  const calls = ['worktree ps --limit 500', 'window list', create, 'floating', 'board']
  assert.deepEqual(await openWith([], 'r::/b', 'runtime:0e5e'), { calls, error: null })
  // 이미 펼쳐져 있으면 펼치기가 거절되지만 탭은 보인다
  assert.deepEqual(await openWith(['floating'], 'r::/b', 'runtime:0e5e'), { calls, error: null })
  // 떠 있는 작업 공간이 꺼져 있거나 보고 있는 작업 공간이 없으면 기본 브라우저
  assert.equal((await openWith(['tab create'], 'r::/b', 'runtime:0e5e')).calls.at(-1), 'browser http://x/2')
  assert.deepEqual((await openWith([], 'r::/b', '')).calls, ['worktree ps --limit 500', 'window list', 'browser http://x/2'])
})

test('페어링된 컴퓨터의 작업 공간을 보고 있으면 인터넷 주소는 그 작업 공간에 새 탭으로 연다', async () => {
  const open = 'open-url --url https://x/1 --worktree folder:79ad --environment 0e5e'
  assert.deepEqual(await openWith([], 'r::/b', 'runtime:0e5e', 'https://x'), { calls: ['worktree ps --limit 500', 'window list', open, 'board'], error: null })
  assert.equal((await openWith([], 'r::/b', 'runtime:0e5e', 'https://x', 'worktree:r::/c')).calls[2], 'open-url --url https://x/1 --worktree id:r::/c --environment 0e5e')
  // 연결이 끊겼거나 그 컴퓨터가 열지 못하면 기본 브라우저
  assert.equal((await openWith(['open-url'], 'r::/b', 'runtime:0e5e', 'https://x')).calls.at(-1), 'browser https://x/2')
})
