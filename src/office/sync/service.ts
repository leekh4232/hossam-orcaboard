// 0.9.0 동기화 서비스: 설정·상태 파일(자료 폴더 sync/), 저장 위치 만들기, 언제 돌릴지, 충돌·처음 맞추기 고르기.
// 설정과 상태는 플러그인 저장소가 아니라 자료 폴더에 둔다(설치 방식이 바뀌어 플러그인 key가 달라져도 이어지게).
// 계정 이메일·토큰은 어디에도 저장하지 않는다. AI를 부르지 않는다.
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Busy } from '../../busy'
import { hashBytes, toBytes, toText, type Fs } from '../backupfs'
import type { Run } from '../cli'
import type { RestoreStep } from '../protocol'
import { emptyConfig, pairBots, type Conflict, type FileChange, type LocalBot, type Location, type LocationKind, type Review, type ReviewChoice, type SyncConfig, type SyncState } from './engine'
import { readBotFiles, syncOnce, type SyncComputer, type SyncResult } from './runner'
import { DriveStore, FolderStore, GitStore, validRepo, validSha, type StoreFs, type SyncStore, type Tool } from './store'
import { stripTag } from '../pairing'

/** 5분마다 한 번, 파일이 바뀐 뒤 1분 잠잠하면 한 번 */
export const SYNC_EVERY_MS = 5 * 60_000
export const QUIET_MS = 60_000

export const LOCATION_LABEL: Record<LocationKind, string> = {
  dropbox: 'Dropbox',
  'gdrive-folder': 'Google Drive(데스크톱 앱 폴더)',
  gdrive: 'Google Drive(Orca 연결)',
  github: 'GitHub 비공개 저장소',
  folder: '그 밖의 폴더'
}

export type Suggestion = { kind: LocationKind; path: string | null; note: string }

export type SyncView = {
  location: Location | null
  label: string
  categories: SyncConfig['categories']
  computer: { id: string; name: string }
  suggestions: Suggestion[]
  running: boolean
  last: {
    status: SyncResult['status'] | 'never'
    at: number
    message: string
    published: boolean
    applied: SyncResult['applied']
    failed: SyncResult['failed']
  }
  computers: SyncComputer[]
  partial: string[]
  conflicts: Conflict[]
  reviews: Review[]
  held: string[]
  notes: string[]
  problems: string[]
  oneSided: string[]
  secrets: number
  bots: { id: string; name: string; pair: string | null; chosen: boolean }[]
  pairOptions: string[]
  localOnly: { key: string; lines: string[] }[]
}

export type SyncServiceDeps = {
  dataDir: () => Promise<string>
  fs: Fs
  storeFs: StoreFs
  run: Run
  tool: Tool
  exists: (path: string) => Promise<boolean>
  computerName: string
  plugin: string
  home: string
  platform: string
  tmpDir: string
  /** 이 컴퓨터의 봇(원격 봇 빼고) */
  readBots: () => Promise<{ id: string; name: string; home: string | null }[]>
  guidesPath: () => Promise<string>
  /** 바꿀 것을 쓰고 변경 기록에 한 줄(원본을 남겨 되돌릴 수 있게) */
  apply: (changes: FileChange[], label: string) => Promise<{ done: string[]; failed: { key: string; message: string }[]; steps: RestoreStep[] }>
  busy: Busy
  /** 같은 컴퓨터의 다른 설치가 자동 작업을 맡았으면 false */
  leader: () => boolean
  now: () => number
  log: (message: string) => void
  /** 화면을 다시 그리게 알림 */
  changed: () => void
}

const newId = () => randomBytes(9).toString('base64url')

export function createSyncService(deps: SyncServiceDeps) {
  let config: SyncConfig | null = null
  let state: SyncState | null = null
  let last: SyncResult | null = null
  let running: Promise<SyncResult> | null = null
  let drive: DriveStore | null = null
  let quietFp: string | null = null
  let quietSince = 0
  let syncedFp: string | null = null

  const dir = async () => join(await deps.dataDir(), 'sync')
  const readJson = async <T>(name: string): Promise<T | null> => {
    const data = await deps.storeFs.read(join(await dir(), name))
    if (!data) return null
    try {
      return JSON.parse(toText(data)) as T
    } catch {
      return null
    }
  }
  const writeJson = async (name: string, value: unknown) => deps.storeFs.write(join(await dir(), name), toBytes(JSON.stringify(value, null, 1) + '\n'))

  const loadConfig = async () => (config ??= { ...emptyConfig(), ...((await readJson<SyncConfig>('config.json')) ?? {}) })
  const loadState = async () => {
    if (state) return state
    const got = await readJson<SyncState>('state.json')
    state = got?.computerId ? got : { version: 1, computerId: newId(), bases: {}, lastPublished: null }
    if (!got) await writeJson('state.json', state)
    return state
  }
  const saveConfig = async (c: SyncConfig) => {
    config = c
    await writeJson('config.json', c)
  }

  async function storeFor(loc: Location): Promise<SyncStore> {
    const label = LOCATION_LABEL[loc.kind]
    if (loc.kind === 'github') {
      const repo = loc.repo ?? ''
      return new GitStore(repo, join(await dir(), 'github', repo.replace(/[^\w.-]+/g, '_')), deps.tool, deps.storeFs, deps.exists)
    }
    if (loc.kind === 'gdrive') return (drive ??= new DriveStore(deps.run, join(deps.tmpDir, 'hossam-orcaboard-sync'), deps.storeFs, deps.now))
    const path = loc.path ?? ''
    return new FolderStore(label, path, deps.storeFs, () => deps.exists(path))
  }

  async function localSide(c: SyncConfig) {
    const bots: LocalBot[] = []
    for (const b of await deps.readBots()) {
      if (!b.home) continue
      bots.push({ id: b.id, name: b.name, home: b.home, files: await readBotFiles(deps.fs, b.home, c.categories) })
    }
    const guides = c.categories.guides ? await deps.fs.read(await deps.guidesPath()) : null
    return { bots, guides }
  }

  /** 바뀐 것이 있는지 보는 지문(내용 해시만) */
  async function fingerprint(): Promise<string> {
    const c = await loadConfig()
    const side = await localSide(c)
    const parts = side.bots.flatMap((b) => [...b.files].map(([rel, d]) => `${b.id}/${rel}:${hashBytes(d)}`)).sort()
    if (side.guides) parts.push(`guides:${hashBytes(side.guides)}`)
    return hashBytes(toBytes(parts.join('\n')))
  }

  async function runSync(options: { review?: { remoteId: string; choices: Record<string, ReviewChoice> } | null; massOk?: boolean } = {}): Promise<SyncResult> {
    const c = await loadConfig()
    const s = await loadState()
    if (!c.location) throw new Error('먼저 저장 위치를 고르고 저장해 주세요.')
    const store = await storeFor(c.location)
    const objectsDir = join(await dir(), 'objects')
    const result = await syncOnce(
      {
        me: { id: s.computerId, name: deps.computerName, plugin: deps.plugin },
        store,
        config: c,
        state: s,
        readLocal: localSide,
        apply: (changes) => deps.apply(changes, LOCATION_LABEL[c.location?.kind ?? 'folder']),
        objects: {
          // 0.9.4: 해시 모양이 아니면 경로로 쓰지 않음
          get: async (sha) => (validSha(sha) ? deps.storeFs.read(join(objectsDir, sha)) : null),
          put: async (sha, data) => {
            if (!validSha(sha)) return
            if (!(await deps.storeFs.read(join(objectsDir, sha)))) await deps.storeFs.write(join(objectsDir, sha), data)
          }
        },
        saveState: (next) => writeJson('state.json', next),
        saveConfig,
        now: deps.now
      },
      options
    )
    last = result
    await writeJson('last.json', { ...result, steps: undefined })
    syncedFp = await fingerprint().catch(() => null)
    deps.changed()
    return result
  }

  /** 한 번에 하나만. 업데이트 설치 중이거나 다른 쓰기(백업·복원 등)가 진행 중이면 미룸 */
  function start(options: Parameters<typeof runSync>[0], manual: boolean): Promise<SyncResult> {
    if (running) return running
    if (deps.busy.locked() || (!manual && deps.busy.count() > 0)) {
      return Promise.reject(new Error('다른 작업(업데이트·백업·복원)이 진행 중이라 다음 차례로 미뤘습니다.'))
    }
    running = deps.busy.run(() => runSync(options)).finally(() => {
      running = null
      deps.changed()
    })
    return running
  }

  async function view(): Promise<SyncView> {
    const c = await loadConfig()
    const s = await loadState()
    last ??= await readJson<SyncResult>('last.json')
    const bots = (await deps.readBots()).filter((b) => b.home)
    const remotePairs = [...new Set((last?.computers ?? []).flatMap((x) => x.pairs ?? []))]
    const local = bots.map((b) => ({ id: b.id, name: b.name, home: b.home as string, files: new Map<string, Uint8Array>() }))
    const { paired } = pairBots(local, c, remotePairs)
    const pairOf = new Map([...paired].map(([p, b]) => [b.id, p]))
    return {
      location: c.location,
      label: c.location ? LOCATION_LABEL[c.location.kind] : '',
      categories: c.categories,
      computer: { id: s.computerId, name: deps.computerName },
      suggestions: await suggestions(),
      running: running !== null,
      last: last
        ? { status: last.status, at: last.at, message: last.message, published: last.published, applied: last.applied, failed: last.failed }
        : { status: 'never', at: 0, message: '', published: false, applied: [], failed: [] },
      computers: last?.computers ?? [],
      partial: last?.partial ?? [],
      conflicts: last?.plan?.conflicts ?? [],
      reviews: last?.plan?.reviews ?? [],
      held: last?.plan?.held ?? [],
      notes: last?.plan?.notes ?? [],
      problems: last?.plan?.problems ?? [],
      oneSided: last?.plan?.oneSided ?? [],
      secrets: last?.plan?.secrets ?? 0,
      bots: bots.map((b) => ({ id: b.id, name: b.name, pair: b.id in c.pairs ? c.pairs[b.id] : (pairOf.get(b.id) ?? null), chosen: b.id in c.pairs })),
      pairOptions: [...new Set([...remotePairs, ...bots.map((b) => stripTag(b.name) || b.name)])].sort(),
      localOnly: Object.entries(c.localOnly).map(([key, lines]) => ({ key, lines }))
    }
  }

  /** 저장 위치 추천: Dropbox 설치 폴더, Google Drive 데스크톱 앱 폴더 */
  async function suggestions(): Promise<Suggestion[]> {
    const out: Suggestion[] = []
    const win = deps.platform === 'win32'
    const dropInfo = win
      ? [join(deps.home, 'AppData', 'Roaming', 'Dropbox', 'info.json'), join(deps.home, 'AppData', 'Local', 'Dropbox', 'info.json')]
      : [join(deps.home, '.dropbox', 'info.json')]
    let dropbox: string | null = null
    for (const p of dropInfo) {
      const data = await deps.storeFs.read(p)
      if (!data) continue
      try {
        const info = JSON.parse(toText(data)) as Record<string, { path?: string }>
        dropbox = info.personal?.path ?? info.business?.path ?? null
      } catch {}
      if (dropbox) break
    }
    if (!dropbox && (await deps.exists(join(deps.home, 'Dropbox')))) dropbox = join(deps.home, 'Dropbox')
    out.push({ kind: 'dropbox', path: dropbox, note: dropbox ? 'Dropbox 설치 폴더를 찾았습니다.' : 'Dropbox 설치 폴더를 찾지 못했습니다. 경로를 직접 넣어 주세요.' })
    let gdrive: string | null = null
    const candidates: string[] = []
    if (deps.platform === 'darwin') {
      const cloud = join(deps.home, 'Library', 'CloudStorage')
      for (const e of await deps.fs.list(cloud)) {
        if (e.name.startsWith('GoogleDrive')) candidates.push(join(cloud, e.name, 'My Drive'), join(cloud, e.name, '내 드라이브'))
      }
    } else if (win) candidates.push('G:\\My Drive', 'G:\\내 드라이브')
    for (const p of candidates) if (!gdrive && (await deps.exists(p))) gdrive = p
    out.push({ kind: 'gdrive-folder', path: gdrive, note: gdrive ? 'Google Drive 데스크톱 앱 폴더를 찾았습니다.' : 'Google Drive 데스크톱 앱이 없습니다. 「Google Drive(Orca 연결)」를 쓰세요.' })
    out.push({ kind: 'gdrive', path: null, note: 'Orca에 연결한 Google 계정의 내 드라이브에 orcaboard-sync 폴더를 만들어 씁니다. 한 번에 570KB까지이고 옛 파일은 지우지 못해 남습니다.' })
    out.push({ kind: 'github', path: null, note: '비공개 저장소만 씁니다. 이 컴퓨터의 git·gh 로그인을 쓰고 토큰은 묻지 않습니다.' })
    return out
  }

  /** 문제가 있을 때만 작업 현황에 보일 한 줄(연결 없음은 조용히) */
  function notice(): string | null {
    if (!last || !config?.location) return null
    const p = last.plan
    if (last.status === 'refused' || last.status === 'error') return `동기화 실패: ${last.message}`
    if (p && p.reviews.length > 0) return `동기화: 처음 맞추기 확인이 필요합니다(${p.reviews.map((r) => r.remoteName).join(', ')}). 사무실 관리 > 동기화`
    if (p && p.conflicts.length > 0) return `동기화 충돌 ${p.conflicts.length}건. 사무실 관리 > 동기화에서 고르세요.`
    if (p && p.held.length > 0) return '동기화: 한꺼번에 많이 지워져 멈췄습니다. 사무실 관리 > 동기화에서 확인하세요.'
    if (last.failed.length > 0) return `동기화: 파일 ${last.failed.length}개를 쓰지 못했습니다.`
    return null
  }

  return {
    view,
    notice,
    running: () => running !== null,
    async setLocation(loc: Location | null) {
      const c = await loadConfig()
      if (loc) {
        if (loc.kind === 'github' && !validRepo(loc.repo ?? '')) throw new Error('저장소는 owner/name 모양으로 넣어 주세요.')
        if (loc.kind !== 'github' && loc.kind !== 'gdrive') {
          if (!loc.path?.trim()) throw new Error('폴더 경로를 넣어 주세요.')
          if (!(await deps.exists(loc.path))) throw new Error(`폴더가 없습니다: ${loc.path}`)
        }
      }
      // 저장 위치를 바꾸면 맞춘 때를 새로 시작(다른 저장 위치의 컴퓨터와 섞지 않음)
      const changedPlace = JSON.stringify(c.location) !== JSON.stringify(loc)
      await saveConfig({ ...c, location: loc ? { kind: loc.kind, path: loc.path?.trim() || null, repo: loc.repo?.trim() || null } : null })
      if (changedPlace) {
        const s = await loadState()
        state = { ...s, bases: {}, marks: {}, lastPublished: null }
        await writeJson('state.json', state)
        last = null
        drive = null
      }
    },
    async setCategories(categories: SyncConfig['categories']) {
      const c = await loadConfig()
      await saveConfig({ ...c, categories: { guides: !!categories.guides, memory: !!categories.memory, skills: !!categories.skills } })
    },
    async setPair(botId: string, pair: string | null | undefined) {
      const c = await loadConfig()
      const pairs = { ...c.pairs }
      if (pair === undefined) delete pairs[botId]
      else pairs[botId] = pair === null ? null : pair.trim() || null
      await saveConfig({ ...c, pairs })
    },
    async setLocalOnly(key: string, lines: string[]) {
      const c = await loadConfig()
      const localOnly = { ...c.localOnly }
      const clean = [...new Set(lines.map((l) => l.trim()).filter(Boolean))]
      if (clean.length > 0) localOnly[key] = clean
      else delete localOnly[key]
      await saveConfig({ ...c, localOnly })
    },
    /** 처음 맞추기 확인: 「이 컴퓨터만」 줄을 먼저 저장하고 고른 대로 맞춤 */
    async review(remoteId: string, choices: Record<string, ReviewChoice>, localOnly: Record<string, string[]>) {
      const c = await loadConfig()
      const merged = { ...c.localOnly }
      for (const [k, lines] of Object.entries(localOnly)) {
        const all = [...new Set([...(merged[k] ?? []), ...lines.map((l) => l.trim()).filter(Boolean)])]
        if (all.length > 0) merged[k] = all
      }
      await saveConfig({ ...c, localOnly: merged })
      return start({ review: { remoteId, choices } }, true)
    },
    /** 충돌 고르기. mine: 이쪽 것을 두고 저쪽이 따라오게 / theirs: 저쪽 것을 가져옴(원본은 변경 기록에) */
    async resolve(key: string, remoteId: string, choice: 'mine' | 'theirs') {
      const c = await loadConfig()
      const s = await loadState()
      const conflict = last?.plan?.conflicts.find((x) => x.key === key && x.remoteId === remoteId)
      if (!conflict) throw new Error('그 충돌을 찾지 못했습니다. 지금 동기화를 다시 눌러 주세요.')
      const clock = (s.clock ?? 0) + 1
      if (choice === 'mine') {
        s.bases[remoteId] = { ...(s.bases[remoteId] ?? {}), [key]: conflict.theirs }
        await saveConfig({ ...c, resolved: { ...c.resolved, [key]: conflict.theirs } })
      } else {
        s.bases[remoteId] = { ...(s.bases[remoteId] ?? {}), [key]: conflict.mine }
      }
      s.marks = { ...(s.marks ?? {}), [remoteId]: { ...(s.marks?.[remoteId] ?? {}), [key]: clock } }
      s.clock = clock
      await writeJson('state.json', s)
      return start({}, true)
    },
    now: (options: { massOk?: boolean } = {}) => start(options, true),
    /** 1분마다: 켤 때·잠잠할 때·5분마다. 다른 설치가 맡았거나 저장 위치가 없으면 하지 않음 */
    async tick(force: boolean) {
      const c = await loadConfig()
      if (!c.location || !deps.leader() || running) return
      const fp = await fingerprint()
      const t = deps.now()
      if (fp !== quietFp) {
        quietFp = fp
        quietSince = t
      }
      const due = force || !last || t - last.at >= SYNC_EVERY_MS || (fp !== syncedFp && t - quietSince >= QUIET_MS)
      if (!due) return
      await start({}, false).catch((error) => deps.log(`동기화 미룸: ${error instanceof Error ? error.message : String(error)}`))
    }
  }
}

export type SyncService = ReturnType<typeof createSyncService>
