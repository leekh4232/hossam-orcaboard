// 작업 타임라인을 가운데 편집기 탭에 연다. 편집기는 파일이 있어야 열리므로 파일 하나를 계속 다시 쓴다.
import type { RunOrca } from './cli'

/** 화면을 옮기기 전에 보고 있던 곳. 명령과 주소에 넣을 값이라 읽은 그대로만 쓴다 */
export type Place = { kind: 'bot'; botId: string } | { kind: 'workspace'; id: string }

/** 설치 방법에 따라 앞부분이 다르다(폴더는 local, GitHub는 저장소 주인) */
export async function findPluginKey(runOrca: RunOrca): Promise<string> {
  const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: { pluginKey: string }[] }
  const key = plugins.find(({ pluginKey }) => pluginKey.endsWith('.hossam-orcaboard'))?.pluginKey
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

/** 탭이 걸어 두는 요청의 최대 길이. Orca가 받아 주는 최대(120초)보다 짧아야 시간 초과로 끊기지 않는다 */
const HOLD = 100_000
/** 탭이 닫힌 것인지 다시 그려진 것인지 가릴 틈. 다시 그려진 탭은 곧 요청을 다시 건다 */
const SETTLE = 2000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * 타임라인 탭을 닫으면 열기 전에 보던 곳으로 돌아간다.
 * Orca는 탭을 닫은 것을 알리지 않아, 탭이 걸어 둔 요청이 끊기는 것으로 안다(탭이 닫히면 Orca가 그 탭의 요청을 끊는다).
 * 끊긴 뒤에도 탭 폴더의 작업 공간을 보고 있을 때만 옮긴다. 다른 곳으로 갔으면 사람이 고른 화면이라 두고,
 * 탭이 곧 요청을 다시 걸면 닫힌 것이 아니라 다시 그려진 것이라 둔다.
 */
export function createCloseWatch({
  run,
  tabFolder,
  back,
  wait = sleep,
  hold = HOLD
}: {
  run: RunOrca
  tabFolder: string
  /** 돌아갈 곳을 모르면 아무것도 하지 않는다 */
  back: () => Promise<void>
  wait?: (ms: number) => Promise<void>
  hold?: number
}) {
  let holding = 0
  return async function watch(signal: AbortSignal): Promise<null> {
    holding++
    const closed = await new Promise<boolean>((resolve) => {
      if (signal.aborted) return resolve(true)
      const timer = setTimeout(() => resolve(false), hold)
      signal.addEventListener('abort', () => (clearTimeout(timer), resolve(true)), { once: true })
    })
    holding--
    if (!closed) return null
    await wait(SETTLE)
    if (holding) return null
    if ((await currentPlace(run, tabFolder).catch(() => null)) === 'tab') await back()
    return null
  }
}
