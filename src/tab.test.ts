import { assert, test } from 'orca/testing'
import { activeWorktree, findPluginKey, openBrowserTab, showBrowserTab } from './tab'

const tree = (worktreeId: string, isActive = true) => ({ worktreeId, path: '/work', isActive })

/** 명령을 적어 두는 가짜 Orca. answer가 Error를 돌려주면 그 명령은 실패한다 */
function fakeOrca(answer: (line: string) => unknown) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    const result = answer(line)
    if (result instanceof Error) throw result
    return result
  }
  return { run, calls }
}

test('지금 보는 작업 공간을 선택자로 바꾼다. 묶음 폴더는 id 그대로 쓴다', async () => {
  const at = (worktrees: unknown[]) => activeWorktree(fakeOrca(() => ({ worktrees })).run)
  assert.equal(await at([tree('r::/a', false), tree('r::/b')]), 'id:r::/b')
  assert.equal(await at([tree('folder:79ad')]), 'folder:79ad')
  assert.equal(await at([]), null)
})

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

test('대시보드는 지금 보는 작업 공간에 브라우저 탭으로 열고 앞으로 보인다', async () => {
  const { run, calls } = fakeOrca((line) =>
    line === 'worktree ps' ? { worktrees: [tree('folder:79ad')] } : { browserPageId: 'page-1' }
  )
  const tab = await openBrowserTab(run, 'http://127.0.0.1:5/t/timeline/index.html?id=u1')
  assert.deepEqual(tab, { page: 'page-1', worktree: 'folder:79ad' })
  assert.deepEqual(calls, [
    'worktree ps',
    'tab create --url http://127.0.0.1:5/t/timeline/index.html?id=u1 --worktree folder:79ad --focus'
  ])
})

test('작업 공간을 지정해 열지 못하면 Orca가 지금 보이는 곳을 고르게 한다', async () => {
  const { run, calls } = fakeOrca((line) =>
    line === 'worktree ps'
      ? { worktrees: [tree('folder:79ad')] }
      : line.includes('--worktree')
        ? new Error('worktree not found')
        : { browserPageId: 'page-2' }
  )
  assert.deepEqual(await openBrowserTab(run, 'http://x/'), { page: 'page-2', worktree: null })
  assert.equal(calls.at(-1), 'tab create --url http://x/ --focus')
})

test('이미 연 탭은 지금 보는 작업 공간에 남아 있을 때만 앞으로 보인다', async () => {
  const tab = { page: 'page-1', worktree: 'id:r::/a' }
  const orca = (active: string, pages: string[]) =>
    fakeOrca((line) =>
      line === 'worktree ps'
        ? { worktrees: [tree(active)] }
        : line.startsWith('tab list')
          ? { tabs: pages.map((browserPageId) => ({ browserPageId })) }
          : { switched: 0 }
    )
  const here = orca('r::/a', ['page-1'])
  assert.equal(await showBrowserTab(here.run, tab), true)
  assert.equal(here.calls.at(-1), 'tab switch --page page-1 --worktree id:r::/a --focus')
  // 다른 작업 공간을 보고 있음: Orca가 그 탭을 앞으로 가져오지 않는다.
  const elsewhere = orca('r::/b', ['page-1'])
  assert.equal(await showBrowserTab(elsewhere.run, tab), false)
  assert.ok(!elsewhere.calls.some((line) => line.startsWith('tab switch')))
  // 사람이 탭을 닫음
  const closed = orca('r::/a', [])
  assert.equal(await showBrowserTab(closed.run, tab), false)
})
