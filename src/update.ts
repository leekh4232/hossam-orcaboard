// 자동 업데이트(0.9.0). 새 버전이면 Orca 공식 명령 `orca plugin update <플러그인 key>`로 설치한다. 설치 폴더를 직접 덮어쓰지 않는다.
// - GitHub의 최신 릴리스는 플러그인이 켜질 때(Orca 실행) 한 번과 주인이 「업데이트 확인」을 누를 때 묻는다.
//   자동 업데이트를 켠 컴퓨터는 켜 둔 동안에도 CHECK_EVERY_MS마다 묻는다(0.9.51). 0.9.2~0.9.50은 켤 때만 물어 며칠씩 켜 두면 새 버전을 받지 못했다
// - 승인 지문(--approve)은 절대 넣지 않는다. 새 권한이 필요한 버전은 Orca가 approval_required로 거절하고 지금 버전을 그대로 둔다
// - 설치 명령은 워커와 떨어진 프로세스(detached)로 띄운다. 설치가 끝나면 Orca가 이 워커를 새 버전으로 다시 켜는데,
//   그때 명령이 함께 꺼지지 않게 하려는 것이다. 설치 자체는 Orca 본체가 내려받아 확인한 뒤 한 번에 바꾼다
// - 백업·복원·설정 쓰기가 진행 중이면 끝날 때까지 미루고(busy.ts), 설치하는 동안에는 새 일을 받지 않는다
// - 폴더 설치는 Orca가 원본 폴더를 다시 복사할 뿐이라 GitHub의 새 버전을 받지 못한다. 안내만 한다
// - 개발판(dev load)은 업데이트하지 않는다
import { spawn } from 'node:child_process'
import { mkdir, open, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Busy } from './busy'
import { orcaCommand, type RunOrca } from './cli'
import { DATA_DIR_NAME } from './office/datadir'
import { findSelf, type ListedPlugin } from './tab'
import { tr, words } from '../panel/i18n.js'

export const REPOSITORY = 'leekh4232/hossam-orcaboard'
const RELEASES_URL = `https://github.com/${REPOSITORY}/releases`
export const STATE_KEY = 'update'
/** 자동 업데이트를 켰을 때 켜 둔 동안 새 버전을 묻는 간격 */
export const CHECK_EVERY_MS = 6 * 3_600_000
/** 실패한 버전을 저절로 다시 시도하기까지의 첫 간격(retryAfter) */
export const RETRY_BASE_MS = 6 * 3_600_000
/** 작업이 끝나기를 이만큼 기다려도 끝나지 않으면 설치하지 않고 「업데이트 확인」을 누르라고 알린다 */
export const BUSY_LIMIT_MS = 6 * 3_600_000
/** 켠 직후에는 Orca와 다른 시작 작업이 바쁘므로 조금 뒤에 확인한다 */
export const FIRST_CHECK_MS = 60_000
/** 작업이 끝나기를 기다리며 다시 보는 간격 */
export const BUSY_WAIT_MS = 30_000
/** 설치를 시작한 뒤 새 버전으로 켜지지 않은 채 이만큼 지나면 실패로 본다 */
export const PENDING_STALE_MS = 30 * 60_000
/** 설치 명령이 이만큼 지나도 끝나지 않으면 잠금을 풀고 실패로 적는다 */
export const INSTALL_LIMIT_MS = 10 * 60_000
/** 설치했다는 답을 받고도 워커가 다시 켜지지 않으면 이만큼 뒤에 잠금을 푼다 */
const RESTART_WAIT_MS = 2 * 60_000

/** 실패한 같은 버전을 저절로 다시 시도하기까지 기다리는 시간. 6시간, 12시간, 24시간, 그 뒤로는 48시간. 누르면 바로 다시 시도함 */
export function retryAfter(count: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, count - 1), 48 * 3_600_000)
}

/** 'v0.10.2'·'0.9.0' 꼴의 버전 비교. a가 새것이면 양수. 숫자가 아닌 꼬리(-beta 등)는 무시한다 */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.trim().replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => Number.parseInt(n, 10) || 0)
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

export type InstallKind = 'git' | 'catalog' | 'folder' | 'dev' | 'unknown'
export type Install = { kind: InstallKind; pluginKey: string | null }

/** `orca plugin list`에서 실행 중인 이 플러그인을 찾아 설치 출처를 가린다 */
export function installOf(plugins: (ListedPlugin & { isDev?: boolean; source?: { kind?: string } })[], root: string): Install {
  const me = findSelf(plugins, root)
  if (!me) return { kind: 'unknown', pluginKey: installedKey(root) }
  if (me.isDev) return { kind: 'dev', pluginKey: me.pluginKey }
  const kind = me.source?.kind
  return {
    kind: kind === 'git' ? 'git' : kind === 'catalog' ? 'catalog' : kind === 'local-path' ? 'folder' : 'unknown',
    pluginKey: me.pluginKey
  }
}

/** 설치본은 <사용자 자료>/plugins/<플러그인 key>/<내용 해시>/에서 돈다. 그 밖(개발판)이면 null */
export function installedKey(root: string): string | null {
  const here = root.replace(/[\\/]+$/, '')
  const keyDir = dirname(here)
  return basename(dirname(keyDir)) === 'plugins' ? basename(keyDir) : null
}

/**
 * 설치 명령의 인자. 플러그인 key 하나만 받고 --approve는 어떤 경우에도 만들지 않는다.
 * 승인은 주인이 터미널에서 Orca가 보여 준 권한 목록을 보고 직접 한다
 */
export function updateArgs(pluginKey: string): string[] {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(pluginKey)) throw new Error(tr`플러그인 key가 올바르지 않습니다: ${pluginKey}`)
  return ['plugin', 'update', pluginKey, '--json']
}

export type UpdateRun = { code: number | null; text: string }
export type RunOutcome =
  | { kind: 'installed'; version: string | null }
  | { kind: 'approval'; message: string }
  | { kind: 'failed'; message: string }

/** 설치 명령의 결과(종료 코드와 --json 출력)를 가린다. 종료 코드 3과 approval_*는 승인 필요 */
export function parseRun(run: UpdateRun, current: string): RunOutcome {
  let answer: { ok?: boolean; result?: { version?: string; manifest?: { version?: string } }; error?: { code?: string; message?: string } } | null = null
  try {
    answer = JSON.parse(run.text.trim().split('\n').filter(Boolean).pop() ?? '')
  } catch {
    try {
      answer = JSON.parse(run.text)
    } catch {}
  }
  const code = answer?.error?.code ?? ''
  if (run.code === 3 || code === 'approval_required' || code === 'approval_stale') {
    return { kind: 'approval', message: tr`새 권한이 필요한 버전이라 설치하지 않았습니다.` }
  }
  if (run.code === 0 && answer?.ok !== false) {
    const version = answer?.result?.version ?? answer?.result?.manifest?.version ?? null
    if (version && compareVersions(version, current) <= 0) {
      return { kind: 'failed', message: tr`Orca가 새 버전을 찾지 못했습니다(받은 버전 ${version}).` }
    }
    return { kind: 'installed', version }
  }
  const reason = answer?.error?.message ?? (run.text.trim().slice(0, 300) || (run.code === null ? tr`설치 명령을 실행하지 못했습니다.` : tr`종료 코드 ${run.code}`))
  return { kind: 'failed', message: reason }
}

export type Status = 'checking' | 'latest' | 'available' | 'waiting' | 'installing' | 'installed' | 'approval' | 'failed' | 'manual' | 'dev' | 'offline'

export type UpdateState = {
  version: 1
  status: Status
  latest: string | null
  checkedAt: number
  message: string
  install: InstallKind
  pluginKey: string | null
  /** 승인이 필요해 설치하지 않은 버전. 직접 누르거나 더 새 버전이 나오기 전에는 다시 시도하지 않음 */
  approval: string | null
  /** 버전별 실패 수와 마지막 실패 시각 */
  failures: Record<string, { count: number; at: number }>
  /** 설치를 시작했는데 아직 새 버전으로 켜지지 않은 것 */
  pending: { from: string; to: string; at: number } | null
  /** 마지막으로 켜진 버전. 다르면 업데이트된 것이라 알림과 기록을 한 번 남김 */
  ran: string | null
  /** 이미 알린 것(`<종류>:<버전>`). 같은 알림은 한 번만 */
  notified: string[]
}

export function emptyState(): UpdateState {
  return { version: 1, status: 'checking', latest: null, checkedAt: 0, message: '', install: 'unknown', pluginKey: null, approval: null, failures: {}, pending: null, ran: null, notified: [] }
}

function readState(value: unknown): UpdateState {
  const v = value as Partial<UpdateState> | null
  if (!v || v.version !== 1) return emptyState()
  return { ...emptyState(), ...v, failures: v.failures ?? {}, notified: Array.isArray(v.notified) ? v.notified.slice(-20) : [] }
}

/** 패널과 대시보드가 그리는 값 */
export type AppInfo = {
  name: string
  version: string
  status: Status
  /** 버전 옆 짧은 상태 */
  label: string
  /** 누르면 펼치는 설명 한두 문장 */
  detail: string
  latest: string | null
  /** 폴더 설치를 GitHub 설치로 바꾸는 명령(폴더 설치일 때만) */
  guide: string[] | null
  auto: boolean
  /** 같은 컴퓨터에 이 플러그인이 둘 이상 켜져 있을 때의 알림(없으면 null) */
  duplicate: string | null
}

const LABEL: Record<Status, string> = words({
  checking: '확인 중',
  latest: '최신',
  available: '새 버전 있음',
  waiting: '설치 대기',
  installing: '설치 중',
  installed: '설치함',
  approval: '승인 필요',
  failed: '실패',
  manual: '수동 설치',
  dev: '개발판',
  offline: '확인 실패'
})

/** 폴더 설치를 GitHub 설치로 바꾸는 명령. 옛 것을 끄고, 새로 설치하고(승인은 주인이), 잘 돌면 옛 것을 지운다 */
export function folderGuide(pluginKey: string | null): string[] {
  const key = pluginKey ?? 'local.hossam-orcaboard'
  return [
    `orca plugin disable ${key}`,
    `orca plugin install ${REPOSITORY}`,
    tr`orca plugin install ${REPOSITORY} --approve <Orca가 보여 준 지문>`,
    `orca plugin uninstall ${key}`
  ]
}

export function appInfo(manifest: { name: string; version: string }, state: UpdateState, auto: boolean, duplicate: string | null = null): AppInfo {
  const v = (x: string | null) => (x ? `v${x.replace(/^v/i, '')}` : '')
  const key = state.pluginKey ?? tr`<플러그인 key>`
  const latestNewer = state.latest !== null && compareVersions(state.latest, manifest.version) > 0
  let detail = state.message
  switch (state.status) {
    case 'latest':
      detail = state.latest === null && state.checkedAt ? tr`공개된 릴리스를 찾지 못했습니다. 지금 버전을 그대로 씁니다.` : tr`최신 버전입니다.`
      break
    case 'available':
      detail =
        state.install === 'folder'
          ? tr`새 버전 ${v(state.latest)}이 있습니다. 폴더로 설치해 자동으로 받을 수 없습니다. 아래 명령으로 GitHub 설치로 바꾸면 「업데이트 확인」으로 올릴 수 있습니다.`
          : !auto
            ? tr`새 버전 ${v(state.latest)}이 있습니다. 자동 업데이트가 꺼져 있어(기본) 설치하지 않았습니다. 오른쪽 위 「업데이트 확인」을 누르거나 터미널에서 orca plugin update ${key}로 올릴 수 있습니다.`
            : tr`새 버전 ${v(state.latest)}이 있습니다. ${state.message}`
      break
    case 'manual':
      detail = tr`폴더로 설치해 자동으로 받을 수 없습니다. 아래 명령으로 GitHub 설치로 바꾸면 「업데이트 확인」으로 올릴 수 있습니다.`
      break
    case 'dev':
      detail = tr`개발판(dev load)은 자동 업데이트하지 않습니다.${latestNewer ? tr` 최신 릴리스는 ${v(state.latest)}입니다.` : ''}`
      break
    case 'approval':
      detail = tr`${v(state.latest)}은 새 권한이 필요해 설치하지 않았습니다. 지금 버전을 그대로 씁니다. 터미널에서 orca plugin update ${key}를 실행해 늘어나는 권한을 보고 직접 승인해 주세요.`
      break
    case 'failed': {
      const f = state.latest ? state.failures[state.latest] : undefined
      const next = f ? new Date(f.at + retryAfter(f.count)) : null
      const when = next ? tr`${next.getMonth() + 1}월 ${next.getDate()}일 ${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}` : ''
      detail = tr`${v(state.latest)} 설치에 실패해 지금 버전을 그대로 씁니다. ${state.message}${when && auto ? tr` ${when} 뒤에 다시 시도합니다.` : ''} 「업데이트 확인」을 누르면 지금 다시 시도합니다.`
      break
    }
    case 'waiting':
      detail = tr`백업·복원 같은 작업이 끝나면 ${v(state.latest)}을 설치합니다.`
      break
    case 'installing':
      detail = tr`${v(state.latest)}을 설치하는 중입니다.`
      break
    case 'installed':
      detail = tr`${v(state.latest)}을 설치했습니다. Orca가 새 버전으로 다시 켭니다.${state.message ? ` ${state.message}` : ''}`
      break
    case 'offline':
      detail = tr`최신 릴리스를 확인하지 못했습니다. ${state.message || tr`GitHub에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 눌러 주세요.`}`
      break
    case 'checking':
      detail = tr`최신 릴리스를 확인하는 중입니다.`
      break
  }
  return {
    name: manifest.name,
    version: manifest.version,
    status: state.status,
    label: state.status === 'manual' && latestNewer ? LABEL.available : LABEL[state.status],
    detail,
    latest: state.latest,
    guide: state.install === 'folder' ? folderGuide(state.pluginKey) : null,
    auto,
    duplicate
  }
}

export type UpdaterDeps = {
  manifest: { name: string; version: string }
  storage: { get(key: string): Promise<unknown>; set(key: string, value: never): Promise<unknown> }
  /** 자동 업데이트 설정(0.9.4부터 기본 꺼짐, 읽지 못하면 꺼짐) */
  autoEnabled: () => Promise<boolean>
  now: () => number
  /** 최신 릴리스 버전. 릴리스가 없으면 null, 네트워크가 없으면 throw */
  fetchLatest: () => Promise<string | null>
  readInstall: () => Promise<Install>
  /** 설치 명령을 워커와 떨어진 프로세스로 실행하고 끝나면 결과를 줌 */
  spawnUpdate: (pluginKey: string) => Promise<UpdateRun>
  busy: Busy
  notify: (title: string, body: string) => Promise<unknown>
  post: (info: AppInfo) => void
  log: (message: string) => void
  sleep: (ms: number) => Promise<void>
  /** 저절로 확인할 때 쓰는 타이머(시험은 가짜 시계). 없으면 setTimeout */
  later?: (run: () => void, ms: number) => () => void
  /** 같은 컴퓨터에 이 플러그인이 둘 켜졌을 때 자동 설치를 맡았는지와 알림(없으면 늘 맡음) */
  instance?: { active(): boolean; note(): string | null }
}

export type Updater = {
  info(): Promise<AppInfo>
  /** manual: 주인이 눌렀음. 실패·승인 필요로 쉬던 버전도 다시 시도함(승인 지문은 여전히 넣지 않음) */
  check(manual: boolean): Promise<AppInfo>
  /** 켤 때 한 번: 지난 업데이트 결과를 정리하고, firstCheck면 조금 뒤 확인함. 자동 업데이트가 켜져 있으면 그 뒤로도 CHECK_EVERY_MS마다 확인함 */
  start(firstCheck: boolean): Promise<void>
  stop(): void
}

export function createUpdater(deps: UpdaterDeps): Updater {
  const { manifest } = deps
  let running: { manual: boolean; result: Promise<AppInfo> } | null = null
  let cancelNext: (() => void) | null = null
  let stopped = false
  const later =
    deps.later ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms) as unknown as { unref?: () => void }
      timer.unref?.()
      return () => clearTimeout(timer as unknown as ReturnType<typeof setTimeout>)
    })

  const load = async () => readState(await deps.storage.get(STATE_KEY))
  const save = async (state: UpdateState) => {
    await deps.storage.set(STATE_KEY, state as never)
    deps.post(appInfo(manifest, state, await deps.autoEnabled().catch(() => false), deps.instance?.note() ?? null))
  }
  const info = async () => appInfo(manifest, await load(), await deps.autoEnabled().catch(() => false), deps.instance?.note() ?? null)

  /** 같은 알림은 한 번만 */
  const notifyOnce = async (state: UpdateState, key: string, title: string, body: string) => {
    if (state.notified.includes(key)) return
    state.notified = [...state.notified, key].slice(-20)
    await deps.notify(title, body).catch((error) => deps.log(`알림 실패: ${error}`))
  }

  async function install(state: UpdateState, latest: string, key: string) {
    // 중간에 끊기면 안 되는 일이 끝날 때까지 기다린다. 기다리는 동안 GitHub에 다시 묻지 않고 잠금만 다시 본다.
    // 6시간이 지나도 끝나지 않으면 설치하지 않고 그렇다고 알린다(다음 확인은 켤 때나 누를 때)
    const until = deps.now() + BUSY_LIMIT_MS
    while (!deps.busy.lock()) {
      if (state.status !== 'waiting') {
        state.status = 'waiting'
        state.message = ''
        await save(state)
      }
      if (deps.now() >= until) {
        state.status = 'available'
        state.message = tr`백업·복원 같은 작업이 끝나지 않아 설치하지 않았습니다. 작업이 끝난 뒤 「업데이트 확인」을 누르면 설치합니다.`
        await save(state)
        return
      }
      await deps.sleep(BUSY_WAIT_MS)
    }
    state.status = 'installing'
    state.message = ''
    state.pending = { from: manifest.version, to: latest, at: deps.now() }
    await save(state)
    let run: UpdateRun
    let cancelLimit = () => {}
    try {
      run = await Promise.race([
        deps.spawnUpdate(key),
        new Promise<UpdateRun>((resolve) => {
          cancelLimit = later(() => resolve({ code: null, text: tr`설치 명령이 ${INSTALL_LIMIT_MS / 60_000}분 안에 끝나지 않았습니다.` }), INSTALL_LIMIT_MS)
        })
      ])
    } catch (error) {
      run = { code: null, text: error instanceof Error ? error.message : String(error) }
    }
    cancelLimit()
    const outcome = parseRun(run, manifest.version)
    if (outcome.kind === 'installed') {
      // Orca가 곧 새 버전으로 다시 켠다. 켜지지 않으면 잠금만 풀고 기록은 새 버전이 켜질 때 남긴다
      state.status = 'installed'
      await save(state)
      const timer = setTimeout(() => deps.busy.unlock(), RESTART_WAIT_MS) as unknown as { unref?: () => void }
      timer.unref?.()
      return
    }
    deps.busy.unlock()
    state.pending = null
    if (outcome.kind === 'approval') {
      state.status = 'approval'
      state.approval = latest
      state.message = outcome.message
      await notifyOnce(
        state,
        `approval:${latest}`,
        tr`Hossam OrcaBoard v${latest}: 승인 필요`,
        tr`새 권한이 필요해 설치하지 않았습니다. 지금 버전(v${manifest.version})을 그대로 씁니다. 터미널에서 orca plugin update ${key}를 실행해 권한을 보고 직접 승인해 주세요.`
      )
    } else {
      const before = state.failures[latest]?.count ?? 0
      state.failures = { ...state.failures, [latest]: { count: before + 1, at: deps.now() } }
      state.status = 'failed'
      state.message = outcome.message
      deps.log(`업데이트 v${latest} 실패: ${outcome.message}`)
    }
    await save(state)
  }

  async function checkNow(manual: boolean): Promise<AppInfo> {
    const state = await load()
    if (manual) {
      state.status = 'checking'
      await save(state)
    }
    const found = await deps.readInstall().catch((): Install => ({ kind: 'unknown', pluginKey: null }))
    state.install = found.kind
    state.pluginKey = found.pluginKey ?? state.pluginKey
    let latest: string | null
    try {
      latest = await deps.fetchLatest()
    } catch (error) {
      // 네트워크가 없으면 조용히 다음 차례로 넘긴다. 직접 눌렀을 때만 알린다
      deps.log(`최신 릴리스 확인 실패: ${error}`)
      if (manual) {
        state.status = 'offline'
        state.message = error instanceof GitHubRefused ? error.message : ''
        await save(state)
      }
      return info()
    }
    state.latest = latest ? latest.replace(/^v/i, '') : null
    state.checkedAt = deps.now()
    const newer = state.latest !== null && compareVersions(state.latest, manifest.version) > 0
    const auto = await deps.autoEnabled().catch(() => false)
    if (!newer) {
      state.status = found.kind === 'folder' ? 'manual' : found.kind === 'dev' ? 'dev' : 'latest'
      state.message = ''
      await save(state)
      return info()
    }
    const target = state.latest as string
    const tell = (why: string) =>
      notifyOnce(state, `available:${target}`, tr`Hossam OrcaBoard v${target}이 나왔습니다`, tr`지금 v${manifest.version}. ${why}`)
    if (found.kind === 'dev') {
      state.status = 'dev'
    } else if (found.kind === 'folder') {
      state.status = 'available'
      await tell(tr`폴더로 설치해 자동으로 받을 수 없습니다. Hossam OrcaBoard 패널 위의 버전을 누르면 바꾸는 방법이 나옵니다.`)
    } else if (found.kind === 'unknown' || !found.pluginKey) {
      state.status = 'available'
      state.message = tr`설치 출처를 알 수 없어 자동으로 설치하지 않았습니다.`
      await tell(state.message)
    } else if (!manual && state.pending?.to === target && deps.now() - state.pending.at < PENDING_STALE_MS) {
      // 설치를 시작했는데 아직 새 버전으로 켜지지 않았다(다시 켜지는 중). 켤 때의 확인이 설치를 되풀이하지 않게 한다
      state.status = 'installed'
      state.message = tr`아직 새 버전으로 다시 켜지지 않아 설치를 되풀이하지 않았습니다.`
    } else if (!auto && !manual) {
      // 0.9.2: 자동 업데이트를 꺼 두어도 「업데이트 확인」을 누르면 설치한다
      state.status = 'available'
      await tell(tr`자동 업데이트가 꺼져 있습니다. 「업데이트 확인」을 누르거나 터미널에서 orca plugin update ${found.pluginKey}로 올릴 수 있습니다.`)
    } else if (!manual && deps.instance && !deps.instance.active()) {
      // 다른 설치가 자동 작업을 맡고 있으면 이쪽은 스스로 설치하지 않는다(직접 누르면 설치함)
      state.status = 'available'
      state.message = tr`같은 컴퓨터의 다른 설치가 자동 업데이트를 맡고 있어 이 설치는 스스로 설치하지 않았습니다.`
    } else if (!manual && state.approval === target) {
      state.status = 'approval'
    } else if (!manual && state.failures[target] && deps.now() - state.failures[target].at < retryAfter(state.failures[target].count)) {
      state.status = 'failed'
    } else {
      await install(state, target, found.pluginKey)
      return info()
    }
    await save(state)
    return info()
  }

  const check = (manual: boolean): Promise<AppInfo> => {
    // 이미 확인·설치 중이면 그 결과를 함께 기다린다.
    // 켤 때의 확인 중에 직접 눌렀으면, 그 확인은 설치하지 않고 끝날 수 있으므로 끝난 뒤 직접 확인을 이어서 한다
    if (running) return manual && !running.manual ? running.result.catch(() => null).then((done) => (done?.status === 'installed' ? done : check(true))) : running.result
    const result = checkNow(manual).finally(() => {
      running = null
    })
    running = { manual, result }
    return result
  }

  /** 켤 때: 버전이 바뀌었으면(업데이트됨) 알림 한 번. 오래 켜지지 않은 설치는 실패로 봄 */
  async function settle() {
    const state = await load()
    const before = state.ran
    if (before && before !== manifest.version) {
      const text = tr`Hossam OrcaBoard를 v${before}에서 v${manifest.version}으로 업데이트했습니다.`
      await notifyOnce(state, `updated:${manifest.version}`, tr`Hossam OrcaBoard 업데이트`, text)
      state.failures = {}
      state.approval = null
    }
    if (state.pending) {
      if (state.pending.from !== manifest.version) state.pending = null
      else if (deps.now() - state.pending.at > PENDING_STALE_MS) {
        const to = state.pending.to
        const count = (state.failures[to]?.count ?? 0) + 1
        state.failures = { ...state.failures, [to]: { count, at: deps.now() } }
        state.status = 'failed'
        state.message = tr`설치를 시작했지만 새 버전으로 켜지지 않았습니다.`
        state.pending = null
      }
    }
    if (state.status === 'installing' || state.status === 'installed' || state.status === 'waiting' || state.status === 'checking') {
      state.status = state.latest && compareVersions(state.latest, manifest.version) > 0 ? 'available' : 'latest'
    }
    state.ran = manifest.version
    await save(state)
  }

  /** 저절로 하는 확인. 한 번이 끝난 뒤에 다음 것을 건다. 설정은 켜 둔 동안 바뀔 수 있어 그때마다 본다 */
  function schedule(ms: number, wanted: () => Promise<boolean>) {
    cancelNext = later(() => {
      void (async () => {
        if (await wanted()) await check(false)
      })()
        .catch((error) => deps.log(`업데이트 확인 실패: ${error}`))
        .finally(() => {
          if (!stopped) schedule(CHECK_EVERY_MS, deps.autoEnabled)
        })
    }, ms)
  }

  return {
    info,
    check,
    async start(firstCheck) {
      try {
        await settle()
      } catch (error) {
        deps.log(`업데이트 상태 정리 실패: ${error}`)
      }
      if (!firstCheck || cancelNext) return
      // 켜질 때의 확인은 자동 업데이트가 꺼져 있어도 한다(설치하지 않고 알리기만 함)
      schedule(FIRST_CHECK_MS, async () => true)
    },
    stop() {
      stopped = true
      cancelNext?.()
    }
  }
}

/** 0.9.4: 자동 업데이트는 기본 꺼짐. 설정 값이 true일 때만 켜짐(없음·그 밖의 값은 꺼짐) */
export function autoUpdateOn(value: unknown): boolean {
  return value === true
}

/** 0.9.4: 설치 기록(update-run.json)을 둘 곳. 공용 임시 폴더가 아니라 이 플러그인의 자료 폴더 안(맥·윈도우 같음) */
export function updateRunDir(home: string, pathJoin: (...p: string[]) => string = join): string {
  return pathJoin(home, '.orca', DATA_DIR_NAME, 'update')
}

/** 답은 왔지만 릴리스 주소가 아님. 연결 문제가 아니므로 글을 따로 적는다 */
export class GitHubRefused extends Error {
  constructor(status: number) {
    const why =
      status === 403 || status === 429
        ? tr`GitHub가 요청 횟수를 잠시 제한했습니다`
        : status < 400
          ? tr`릴리스 주소가 아닌 답을 받았습니다. 로그인해야 쓰는 인터넷이면 먼저 로그인해 주세요`
          : tr`GitHub가 오류로 답했습니다`
    super(tr`${why}(${status}). 잠시 뒤 다시 눌러 주세요.`)
  }
}

/**
 * GitHub의 최신 릴리스 태그. 릴리스 페이지가 넘겨주는 주소에서 읽는다.
 * API(api.github.com)는 로그인하지 않으면 같은 인터넷 주소의 모든 앱과 컴퓨터가 한 시간에 60번을 나눠 써서 쉽게 막히므로 부르지 않는다.
 * 주인 이름·이메일·컴퓨터 이름은 보내지 않는다
 */
export async function fetchLatestRelease(request: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<string | null> {
  const { status, headers } = await request(`${RELEASES_URL}/latest`, {
    method: 'HEAD',
    redirect: 'manual',
    headers: { 'User-Agent': 'hossam-orcaboard-updater' },
    signal: AbortSignal.timeout(15_000)
  })
  const to = headers.get('location')
  // 공개된 릴리스가 없으면 릴리스 목록으로 넘긴다
  if (status === 404 || to === RELEASES_URL) return null
  const tag = to?.startsWith(`${RELEASES_URL}/tag/`) ? /\/(v\d+\.\d+\.\d+)$/.exec(to)?.[1] : null
  if (!tag) throw new GitHubRefused(status)
  return tag
}

export async function readInstall(runOrca: RunOrca, root: string): Promise<Install> {
  const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: ListedPlugin[] }
  return installOf(plugins, root)
}

/**
 * 설치 명령을 워커와 떨어진 프로세스로 실행한다(detached, 출력은 자료 폴더의 파일로).
 * 설치가 끝나 Orca가 이 워커를 끄더라도 명령은 끝까지 돈다. 워커가 살아 있으면 끝난 뒤 결과를 읽는다
 */
export async function spawnUpdate(pluginKey: string, outDir: string): Promise<UpdateRun> {
  const args = updateArgs(pluginKey)
  await mkdir(outDir, { recursive: true })
  const out = join(outDir, 'update-run.json')
  const handle = await open(out, 'w')
  const { file, prefix, env } = orcaCommand()
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(file, [...prefix, ...args], {
      detached: true,
      stdio: ['ignore', handle.fd, handle.fd],
      env,
      windowsHide: true
    })
  } finally {
    await handle.close()
  }
  child.unref()
  return new Promise((resolve) => {
    child.on('error', (error) => resolve({ code: null, text: String(error) }))
    child.on('exit', (code) => {
      void readFile(out, 'utf8')
        .catch(() => '')
        .then((text) => resolve({ code, text }))
    })
  })
}
