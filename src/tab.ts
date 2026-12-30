// 플러그인 목록에서 실행 중인 자기 항목을 찾고(작업 현황을 다시 열 때와 자동 업데이트), 화면과 웹 페이지를 Orca 브라우저 탭에 연다.
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RunOrca } from './cli'
import { tr } from '../panel/i18n.js'

// 이 플러그인이 실행되는 폴더(src의 위). 설치본은 Orca의 plugins/<이름>/<내용 해시>/ 폴더다.
const ROOT = fileURLToPath(new URL('..', import.meta.url))

export type ListedPlugin = { pluginKey: string; source?: { contentHash?: string | null; reference?: string | null } }

const trimSlash = (path: string) => path.replace(/[\\/]+$/, '')

/**
 * 실행 중인 이 플러그인의 이름(pluginKey). 설치 방법에 따라 앞부분이 다르고(폴더는 local, GitHub는 저장소 주인)
 * 옛 설치본이 꺼진 채 남아 있을 수 있으므로, 이름 대신 지금 실행 중인 폴더로 자기 항목을 찾는다.
 * 설치본은 폴더 이름이 내용 해시이고, 개발 모드는 원본 폴더에서 바로 돈다
 */
export async function findPluginKey(runOrca: RunOrca, root = ROOT): Promise<string> {
  const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: ListedPlugin[] }
  const me = findSelf(plugins, root)
  if (!me) throw new Error(tr`실행 중인 Hossam OrcaBoard 플러그인을 플러그인 목록에서 찾지 못했습니다`)
  return me.pluginKey
}

/** 플러그인 목록에서 지금 실행 중인 폴더(root)의 항목. 자동 업데이트도 이것으로 설치 출처를 본다(0.9.0) */
export function findSelf<T extends ListedPlugin>(plugins: T[], root = ROOT): T | undefined {
  const here = trimSlash(root)
  const hash = basename(here)
  return (
    plugins.find(({ source }) => source?.contentHash === hash) ??
    plugins.find(({ source }) => source?.reference != null && trimSlash(source.reference) === here)
  )
}

/** 지금 보고 있는 작업 공간. environment는 페어링된 컴퓨터의 작업 공간일 때 그 연결의 id다 */
export type Viewed = { worktree: string; environment: string | null }

/** 0.9.62 페어링된 컴퓨터의 작업 공간은 worktree ps에 없어 창이 보이는 것을 본다. 보고 있는 작업 공간이 없으면 던진다 */
export async function readViewed(runOrca: RunOrca): Promise<Viewed> {
  const { worktrees } = (await runOrca(['worktree', 'ps', '--limit', '500'])) as { worktrees: { worktreeId: string; isActive: boolean }[] }
  const id = worktrees.find(({ isActive }) => isActive)?.worktreeId
  // 봇의 홈 같은 묶음 폴더는 id가 이미 folder:로 시작하는 선택자다
  if (id) return { worktree: id.startsWith('folder:') ? id : `id:${id}`, environment: null }
  const { windows } = (await runOrca(['window', 'list'])) as {
    windows: { view?: { activeWorkspace?: { hostId: string; workspaceKey: string } | null } }[]
  }
  const away = windows.map(({ view }) => view?.activeWorkspace).find((active) => active?.hostId.startsWith('runtime:'))
  if (!away) throw new Error('보고 있는 작업 공간이 없음')
  return { worktree: away.workspaceKey.replace(/^worktree:/, 'id:'), environment: away.hostId.slice('runtime:'.length) }
}

/**
 * 지금 보고 있는 작업 공간에 브라우저 탭을 새로 앞으로 보이게 연다. 플러그인 API에는 탭을 여는 기능이 없어 CLI를 쓴다.
 * 페어링된 컴퓨터의 작업 공간에는 인터넷 주소만 연다. 거기서는 127.0.0.1이 그 컴퓨터로 이어져 이 컴퓨터의 화면 서버에 닿지 않는다(src/door.ts).
 * open-url은 그 컴퓨터가 보던 탭을 바꾸지 않고 페어링된 쪽에 탭을 띄운다
 */
async function openTab(runOrca: RunOrca, url: string, viewed: Promise<Viewed>) {
  const { worktree, environment } = await viewed
  if (!environment) return runOrca(['tab', 'create', '--url', url, '--worktree', worktree, '--focus'])
  if (!url.startsWith('https:')) throw new Error('다른 컴퓨터의 작업 공간에서는 이 컴퓨터의 화면 서버에 닿지 않음')
  return runOrca(['open-url', '--url', url, '--worktree', worktree, '--environment', environment])
}

/**
 * 0.9.59 로컬 화면을, 0.9.61부터 도움말과 GitHub 페이지도 Orca 브라우저 탭에 열고, 열지 못하면 시스템 기본 브라우저에 연다. 둘 다 못 열면 던진다.
 * 답이 늦은 명령이 뒤늦게 주소를 쓸 수 있으므로 기본 브라우저에는 새 한 번짜리 주소를 준다
 */
export async function openLocal(link: () => string, { runOrca, openUrl, openBoard, log }: {
  runOrca: RunOrca
  openUrl: (url: string) => Promise<void>
  /** 탭을 열며 오른쪽 사이드바가 바뀌어도 이 플러그인의 패널을 다시 보인다 */
  openBoard: () => Promise<void>
  log: (text: string) => void
}, viewed = readViewed(runOrca)) {
  try {
    await openTab(runOrca, link(), viewed)
  } catch (error) {
    log(`Orca 탭을 열지 못해 기본 브라우저로 엶: ${error}`)
    return openUrl(link())
  }
  await openBoard().catch((error) => log(`패널을 다시 보이지 못함: ${error}`))
}
