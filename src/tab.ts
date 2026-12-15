// 대시보드를 Orca 내장 브라우저 탭에 연다. 플러그인 API에는 브라우저 탭을 여는 기능이 없어 CLI(`orca tab`)를 쓴다.
import type { RunOrca } from './cli'

/** 설치 방법에 따라 앞부분이 다르다(폴더는 local, GitHub는 저장소 주인) */
export async function findPluginKey(runOrca: RunOrca): Promise<string> {
  const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: { pluginKey: string }[] }
  const key = plugins.find(({ pluginKey }) => pluginKey.endsWith('.hossam-orcaboard'))?.pluginKey
  if (!key) throw new Error('작업 현황 플러그인을 찾지 못했습니다')
  return key
}

/** 연 브라우저 탭. worktree는 탭을 연 작업 공간의 선택자이고, 모르면 null */
export type BrowserTab = { page: string; worktree: string | null }

type Worktree = { worktreeId: string; isActive: boolean }

/** 지금 보고 있는 작업 공간의 선택자. 아무 작업 공간도 보이지 않으면 null */
export async function activeWorktree(runOrca: RunOrca): Promise<string | null> {
  const { worktrees } = (await runOrca(['worktree', 'ps'])) as { worktrees: Worktree[] }
  const active = worktrees.find(({ isActive }) => isActive)
  if (!active) return null
  // 봇의 홈 같은 묶음 폴더 작업 공간은 id가 이미 folder:로 시작하는 선택자다.
  return active.worktreeId.startsWith('folder:') ? active.worktreeId : `id:${active.worktreeId}`
}

/**
 * 지금 보는 작업 공간에 브라우저 탭을 새로 열고 앞으로 보인다. 작업 공간을 옮기지 않으므로 탭을 닫으면 보던 화면이 그대로 남는다.
 * 작업 공간을 이름으로 지정하지 못하면 Orca가 지금 보이는 곳을 고르게 한다.
 */
export async function openBrowserTab(runOrca: RunOrca, url: string): Promise<BrowserTab> {
  const worktree = await activeWorktree(runOrca).catch(() => null)
  const create = (where: string | null) =>
    runOrca(['tab', 'create', '--url', url, ...(where ? ['--worktree', where] : []), '--focus']) as Promise<{
      browserPageId?: string
    }>
  let made: { browserPageId?: string }
  let at = worktree
  try {
    made = await create(worktree)
  } catch (error) {
    if (!worktree) throw error
    made = await create(null)
    at = null
  }
  if (!made.browserPageId) throw new Error('브라우저 탭을 열었지만 탭 id를 받지 못했습니다')
  return { page: made.browserPageId, worktree: at }
}

/**
 * 이미 연 대시보드 탭을 앞으로 보인다. Orca는 다른 작업 공간의 탭을 앞으로 가져오지 않으므로,
 * 탭이 지금 보는 작업 공간에 없거나 닫혔으면 false를 돌려준다
 */
export async function showBrowserTab(runOrca: RunOrca, tab: BrowserTab): Promise<boolean> {
  if ((await activeWorktree(runOrca)) !== tab.worktree) return false
  const { tabs } = (await runOrca(['tab', 'list', '--worktree', 'all'])) as { tabs: { browserPageId: string }[] }
  if (!tabs.some(({ browserPageId }) => browserPageId === tab.page)) return false
  await runOrca(['tab', 'switch', '--page', tab.page, ...(tab.worktree ? ['--worktree', tab.worktree] : []), '--focus'])
  return true
}
