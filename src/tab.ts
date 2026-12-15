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

/**
 * 타임라인을 가운데 편집기 탭에 열고 오른쪽 사이드바는 작업 현황에 둔다.
 * 편집기를 열면 파일이 있는 작업 공간으로 옮겨 가는데, Orca(1.4.310 렌더러)는 작업 공간이 바뀌면 사이드바를
 * 그 작업 공간에서 마지막에 본 탭이나 첫 탭(파일 탐색기)으로 고른다. 패널을 다시 열면 그 고름보다 앞선다.
 */
export async function openTab(runOrca: RunOrca, tabFile: string): Promise<void> {
  const key = await findPluginKey(runOrca)
  await runOrca(['plugin', 'open', key, '--editor', tabFile])
  await runOrca(['plugin', 'open', key, '--panel', 'board'])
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
  if (inTabFolder(active.path, tabFolder)) return 'tab'
  // 묶음 폴더 작업 공간은 CLI로 열 수 없다.
  return active.worktreeId.startsWith('folder:') ? null : { kind: 'workspace', id: active.worktreeId }
}

/** 작업 공간이 탭 파일을 담은 폴더인가 */
function inTabFolder(path: string, tabFolder: string): boolean {
  return tabFolder.startsWith(path) && /[\\/]/.test(tabFolder[path.length])
}

export async function goTo(place: Place, runOrca: RunOrca, openUrl: (url: string) => Promise<void>) {
  if (place.kind === 'bot') await openUrl(`orca://bot/${place.botId}`)
  else await runOrca(['worktree', 'activate', '--worktree', `id:${place.id}`])
}

const EVERY = 3000
/** 탭을 오래 열어 두면 CLI를 띄우는 간격을 늘린다 */
const LONG = 10 * 60_000
const EVERY_LONG = 6000
/** Orca는 5분 동안 요청이 없는 worker를 멈추므로 네 번 읽을 때마다 가벼운 요청을 건다 */
const AWAKE_EVERY = 4
/** 빈 화면이 화면을 옮기는 사이 잠깐 보인 것인지 가릴 틈 */
const SETTLE = 2000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * 타임라인 탭을 닫으면 열기 전에 보던 곳으로 돌아간다.
 * Orca는 탭을 닫은 것을 알리지 않고, 닫힌 탭의 요청도 끊지 않는다. 탭을 닫으면 아무 작업 공간도 보이지 않는
 * 빈 화면이 되므로, 탭을 연 뒤 보는 곳을 읽다가 탭 폴더에서 빈 화면으로 바뀌면 닫힌 것으로 본다.
 * 다른 작업 공간으로 옮겨 가면 사람이 고른 화면이라 그만둔다.
 */
export function createCloseWatch({
  run,
  tabFolder,
  back,
  stayAwake,
  wait = sleep,
  now = Date.now
}: {
  run: RunOrca
  tabFolder: string
  /** 돌아갈 곳을 모르면 아무것도 하지 않는다 */
  back: () => Promise<void>
  stayAwake: () => Promise<unknown>
  wait?: (ms: number) => Promise<void>
  now?: () => number
}) {
  let current: object | null = null

  async function where(): Promise<'none' | 'tab' | 'other'> {
    const { worktrees } = (await run(['worktree', 'ps'])) as { worktrees: Worktree[] }
    const active = worktrees.find(({ isActive }) => isActive)
    if (!active) return 'none'
    return inTabFolder(active.path, tabFolder) ? 'tab' : 'other'
  }

  return {
    /** 탭을 연 뒤 부른다. 앞서 지켜보던 것은 그만둔다 */
    async watch(): Promise<void> {
      const mine = {}
      current = mine
      const since = now()
      let onTab = false
      for (let turn = 1; ; turn++) {
        await wait(now() - since < LONG ? EVERY : EVERY_LONG)
        if (current !== mine) return
        if (turn % AWAKE_EVERY === 0) await stayAwake().catch(() => undefined)
        // 잠깐 읽지 못한 것은 다음에 다시 본다.
        const seen = await where().catch(() => null)
        if (current !== mine) return
        if (seen === 'other') break
        if (seen === 'tab') onTab = true
        if (seen !== 'none' || !onTab) continue
        await wait(SETTLE)
        if (current !== mine) return
        if ((await where().catch(() => null)) === 'none') await back()
        break
      }
      if (current === mine) current = null
    },
    stop(): void {
      current = null
    }
  }
}
