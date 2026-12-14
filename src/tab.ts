// 작업 타임라인을 가운데 편집기 탭에 연다. 편집기는 파일이 있어야 열리므로 파일 하나를 계속 다시 쓴다.
import type { RunOrca } from './cli'

/** 화면을 옮기기 전에 보고 있던 곳. 명령과 주소에 넣을 값이라 읽은 그대로만 쓴다 */
export type Place = { kind: 'bot'; botId: string } | { kind: 'workspace'; id: string }

/** 설치 방법에 따라 앞부분이 다르다(폴더는 local, GitHub는 저장소 주인) */
export async function findPluginKey(runOrca: RunOrca): Promise<string> {
  const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: { pluginKey: string }[] }
  const key = plugins.find(({ pluginKey }) => pluginKey.endsWith('.hossam-work-board'))?.pluginKey
  if (!key) throw new Error('작업 현황 플러그인을 찾지 못했습니다')
  return key
}

type Worktree = { worktreeId: string; path: string; isActive: boolean; botHome?: boolean; bot?: string | null }

/** 지금 보고 있는 작업 공간. 돌아갈 방법이 없는 곳이면 null */
export async function currentPlace(runOrca: RunOrca, tabFolder: string): Promise<Place | null | 'tab'> {
  const { worktrees } = (await runOrca(['worktree', 'ps'])) as { worktrees: Worktree[] }
  const active = worktrees.find(({ isActive }) => isActive)
  if (!active) return null
  if (active.botHome) {
    const { bots } = (await runOrca(['bot', 'list'])) as { bots: { id: string; name: string; server?: unknown }[] }
    const mine = bots.filter(({ name, server }) => name === active.bot && !server)
    return mine.length === 1 ? { kind: 'bot', botId: mine[0].id } : null
  }
  if (tabFolder.startsWith(active.path) && /[\\/]/.test(tabFolder[active.path.length])) return 'tab'
  // 묶음 폴더 작업 공간은 CLI로 열 수 없다.
  return active.worktreeId.startsWith('folder:') ? null : { kind: 'workspace', id: active.worktreeId }
}

export async function goTo(place: Place, runOrca: RunOrca, openUrl: (url: string) => Promise<void>) {
  if (place.kind === 'bot') await openUrl(`orca://bot/${place.botId}`)
  else await runOrca(['worktree', 'activate', '--worktree', `id:${place.id}`])
}
