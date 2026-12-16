// 0.9.0 동기화 저장 위치. 컴퓨터마다 자기 칸(computers/<컴퓨터 id>/)에만 쓰고 남의 칸은 읽기만 한다.
// 칸 안에는 내용 해시 이름의 파일(objects/<sha256>)과, 파일 목록·해시를 담은 manifest.json을 둔다. manifest.json은 맨 마지막에 쓴다.
// 읽을 때 manifest의 해시와 실제 내용이 하나라도 맞지 않으면 덜 받은 것으로 보고 그 컴퓨터는 다음 차례로 미룬다.
// 저장 위치: 폴더(Dropbox·Google Drive 데스크톱 앱·그 밖의 폴더), GitHub 비공개 저장소(작업 사본은 플러그인 자료 폴더 안), Google Drive(Orca 연결)
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { hashBytes, toBytes, toText } from '../backupfs'
import type { Run } from '../cli'

export const SYNC_DIR = 'orcaboard-sync'
export const FORMAT = 'orcaboard-sync'

export type Categories = { guides: boolean; memory: boolean; skills: boolean }

export type SyncManifest = {
  format: typeof FORMAT
  version: 1
  computer: { id: string; name: string }
  plugin: string
  at: number
  categories: Categories
  /** 짝 이름(저절로면 봇 이름 그대로, 주인이 고른 짝 이름) → 그 컴퓨터의 봇 이름과 파일(봇 홈 안 상대 경로 → sha256) */
  bots: Record<string, { name: string; files: Record<string, string> }>
  /** 봇이 아닌 파일(guides.json) → sha256 */
  office: Record<string, string>
  /** 주인이 충돌에서 「이쪽 것」을 고른 파일: 키 → 그때 밀어낸 저쪽 내용의 sha256 */
  resolved: Record<string, string>
  /** 이 컴퓨터가 다른 컴퓨터와 맞춘 때: 컴퓨터 id → 파일 키 → [sha256, 그때 번호](받은 뒤 되돌린 것을 저쪽이 알아보게) */
  seen: Record<string, Record<string, [string, number]>>
  /** 올릴 때의 번호(Lamport 시계) */
  clock: number
}

/** 해시까지 확인한 다른 컴퓨터 하나 */
export type Remote = { manifest: SyncManifest; objects: Map<string, Uint8Array> }

/** 연결이 없을 때(조용히 다음 차례로) */
export class OfflineError extends Error {}
/** 쓰면 안 되는 저장 위치(공개 저장소 등). 화면에 알림 */
export class RefusedError extends Error {}

export interface SyncStore {
  readonly label: string
  /** 쓰기 전 준비와 확인(GitHub: 비공개 확인과 받기) */
  open(): Promise<void>
  /** 다른 컴퓨터들. 해시가 맞지 않거나 덜 받은 컴퓨터는 partial에 이름만 */
  remotes(myId: string): Promise<{ ok: Remote[]; partial: string[] }>
  /** 자기 칸에 manifest가 있는지(없으면 바뀐 것이 없어도 다시 올림) */
  hasMine(myId: string): Promise<boolean>
  /** 자기 칸에 올림. 내용 파일을 먼저, manifest를 마지막에 */
  publish(manifest: SyncManifest, objects: Map<string, Uint8Array>): Promise<void>
}

export function referenced(manifest: SyncManifest): Set<string> {
  const out = new Set<string>()
  for (const bot of Object.values(manifest.bots)) for (const sha of Object.values(bot.files)) out.add(sha)
  for (const sha of Object.values(manifest.office)) out.add(sha)
  return out
}

/** 0.9.4: 목록에 적힌 해시가 모두 sha256 모양인지. 하나라도 틀리면 그 목록을 쓰지 않는다(그 칸은 덜 받은 것으로 봄) */
function shasValid(m: SyncManifest): boolean {
  const all: unknown[] = []
  for (const bot of Object.values(m.bots ?? {})) all.push(...Object.values(bot?.files ?? {}))
  all.push(...Object.values(m.office ?? {}), ...Object.values(m.resolved ?? {}))
  for (const seen of Object.values(m.seen ?? {})) for (const pair of Object.values(seen ?? {})) all.push(Array.isArray(pair) ? pair[0] : pair)
  return all.every(validSha)
}

export function parseManifest(data: Uint8Array | null): SyncManifest | null {
  if (!data) return null
  try {
    const m = JSON.parse(toText(data)) as SyncManifest
    if (m.format !== FORMAT || m.version !== 1 || !m.computer?.id || typeof m.bots !== 'object') return null
    if (!shasValid(m)) return null
    return { ...m, office: m.office ?? {}, resolved: m.resolved ?? {}, seen: m.seen ?? {}, clock: typeof m.clock === 'number' ? m.clock : 0, categories: m.categories ?? { guides: true, memory: true, skills: true } }
  } catch {
    return null
  }
}

const safeId = (id: string) => /^[A-Za-z0-9_-]{4,64}$/.test(id)

/** 0.9.4: 내용 파일 이름(sha256 16진수 64자). 이 모양이 아니면 objects/ 아래 경로로 쓰지 않는다 */
export const validSha = (sha: unknown): sha is string => typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha)

// ── 폴더 ─────────────────────────────────────────────────────

export type StoreFs = {
  read(path: string): Promise<Uint8Array | null>
  /** 임시 파일에 쓴 뒤 이름을 바꿈(부모 폴더는 만듦) */
  write(path: string, data: Uint8Array): Promise<void>
  /** 폴더 안 이름. 없으면 빈 목록 */
  list(dir: string): Promise<string[]>
  remove(path: string): Promise<void>
}

export const nodeStoreFs: StoreFs = {
  read: async (path) => {
    try {
      return await readFile(path)
    } catch {
      return null
    }
  },
  write: async (path, data) => {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${Date.now().toString(36)}.tmp`
    await writeFile(tmp, data)
    await rename(tmp, path)
  },
  list: async (dir) => {
    try {
      return (await readdir(dir, { withFileTypes: true })).map((e) => e.name)
    } catch {
      return []
    }
  },
  remove: (path) => unlink(path)
}

/** 폴더 저장 위치. Dropbox·Google Drive 데스크톱 앱 폴더·그 밖의 폴더가 모두 이것 */
export class FolderStore implements SyncStore {
  readonly root: string
  constructor(
    readonly label: string,
    parent: string,
    private readonly fs: StoreFs,
    /** 저장 위치 폴더가 있는지(Dropbox가 꺼져 폴더가 없으면 조용히 미룸) */
    private readonly parentExists: () => Promise<boolean>,
    private readonly pathJoin: (...p: string[]) => string = join
  ) {
    this.root = pathJoin(parent, SYNC_DIR)
  }

  private computerDir(id: string) {
    return this.pathJoin(this.root, 'computers', id)
  }

  async open() {
    if (!(await this.parentExists())) throw new OfflineError(`${this.label} 폴더가 없습니다.`)
  }

  async remotes(myId: string) {
    const ok: Remote[] = []
    const partial: string[] = []
    for (const id of await this.fs.list(this.pathJoin(this.root, 'computers'))) {
      if (id === myId || !safeId(id)) continue
      const dir = this.computerDir(id)
      const manifest = parseManifest(await this.fs.read(this.pathJoin(dir, 'manifest.json')))
      if (!manifest || manifest.computer.id !== id) {
        partial.push(id)
        continue
      }
      const objects = new Map<string, Uint8Array>()
      let whole = true
      for (const sha of referenced(manifest)) {
        const data = await this.fs.read(this.pathJoin(dir, 'objects', sha))
        if (!data || hashBytes(data) !== sha) {
          whole = false
          break
        }
        objects.set(sha, data)
      }
      if (whole) ok.push({ manifest, objects })
      else partial.push(manifest.computer.name)
    }
    return { ok, partial }
  }

  async hasMine(myId: string) {
    return (await this.fs.read(this.pathJoin(this.computerDir(myId), 'manifest.json'))) !== null
  }

  async publish(manifest: SyncManifest, objects: Map<string, Uint8Array>) {
    const dir = this.computerDir(manifest.computer.id)
    const have = new Set(await this.fs.list(this.pathJoin(dir, 'objects')))
    for (const [sha, data] of objects) if (!have.has(sha)) await this.fs.write(this.pathJoin(dir, 'objects', sha), data)
    await this.fs.write(this.pathJoin(dir, 'manifest.json'), toBytes(JSON.stringify(manifest, null, 1) + '\n'))
    // 자기 칸에서 더는 쓰지 않는 내용 파일만 치움(남의 칸은 건드리지 않음)
    const keep = referenced(manifest)
    for (const name of have) {
      if (/^[0-9a-f]{64}$/.test(name) && !keep.has(name)) await this.fs.remove(this.pathJoin(dir, 'objects', name)).catch(() => undefined)
    }
  }
}

// ── GitHub ───────────────────────────────────────────────────

/** git·gh 실행. 성공하면 표준 출력, 실패하면 throw(메시지에 표준 오류) */
export type Tool = (cmd: 'git' | 'gh', args: string[], cwd?: string) => Promise<string>

const OFFLINE = /could not resolve host|unable to access|failed to connect|network is unreachable|timed out|connection (refused|reset)|error connecting/i

export function validRepo(repo: string): boolean {
  // 0.9.4: '-'로 시작하는 이름은 명령 인자로 읽힐 수 있어 거부함(소유자·이름 모두)
  return /^[A-Za-z0-9_.][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/.test(repo) && !repo.includes('..')
}

/** gh repo view 결과에서 비공개를 확인. 공개이거나 알 수 없으면 거부 까닭 */
export function privateRefusal(viewJson: string): string | null {
  try {
    const v = JSON.parse(viewJson) as { isPrivate?: unknown; visibility?: unknown }
    if (v.isPrivate === true && (v.visibility === undefined || String(v.visibility).toUpperCase() === 'PRIVATE')) return null
    if (v.isPrivate === false || String(v.visibility).toUpperCase() === 'PUBLIC') return '공개 저장소라 동기화에 쓰지 않습니다. 비공개 저장소를 고르세요.'
    return '비공개 저장소인지 확인하지 못해 쓰지 않습니다.'
  } catch {
    return '비공개 저장소인지 확인하지 못해 쓰지 않습니다.'
  }
}

/** GitHub 비공개 저장소. 로그인은 이 컴퓨터의 git·gh 로그인을 쓰고 토큰을 묻거나 저장하지 않는다. 강제 push는 하지 않는다 */
export class GitStore implements SyncStore {
  readonly label: string
  private folder: FolderStore
  constructor(
    private readonly repo: string,
    private readonly cloneDir: string,
    private readonly tool: Tool,
    fs: StoreFs,
    private readonly exists: (path: string) => Promise<boolean>,
    /** 시험에서 로컬 bare 저장소를 쓰려고 바꿈 */
    private readonly url = `https://github.com/${repo}.git`
  ) {
    this.label = `GitHub ${repo}`
    this.folder = new FolderStore(this.label, cloneDir, fs, async () => true)
  }

  private async run(cmd: 'git' | 'gh', args: string[], cwd?: string) {
    try {
      return await this.tool(cmd, args, cwd)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (OFFLINE.test(text)) throw new OfflineError(`GitHub에 연결하지 못했습니다: ${text.split('\n')[0]}`)
      throw error
    }
  }

  async open() {
    if (!validRepo(this.repo)) throw new RefusedError(`저장소 이름이 올바르지 않습니다: ${this.repo}(예: owner/name)`)
    let view: string
    try {
      view = await this.run('gh', ['repo', 'view', '--json', 'isPrivate,visibility', '--', this.repo])
    } catch (error) {
      if (error instanceof OfflineError) throw error
      throw new RefusedError(`비공개 저장소인지 확인하지 못해 쓰지 않습니다(gh 로그인 확인): ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
    }
    const why = privateRefusal(view)
    if (why) throw new RefusedError(why)
    if (!(await this.exists(join(this.cloneDir, '.git')))) {
      await this.run('git', ['clone', '--quiet', '--', this.url, this.cloneDir])
    }
    const heads = await this.run('git', ['ls-remote', '--heads', 'origin'], this.cloneDir)
    if (heads.trim() !== '') await this.run('git', ['pull', '--rebase', '--quiet'], this.cloneDir)
  }

  remotes(myId: string) {
    return this.folder.remotes(myId)
  }

  hasMine(myId: string) {
    return this.folder.hasMine(myId)
  }

  async publish(manifest: SyncManifest, objects: Map<string, Uint8Array>) {
    await this.folder.publish(manifest, objects)
    const mine = `${SYNC_DIR}/computers/${manifest.computer.id}`
    await this.run('git', ['add', '-A', '--', mine], this.cloneDir)
    const staged = await this.run('git', ['diff', '--cached', '--name-only'], this.cloneDir)
    if (staged.trim() === '') return
    // 주인 이름·이메일을 커밋에 넣지 않음
    await this.run('git', ['-c', 'user.name=hossam-orcaboard', '-c', 'user.email=sync@orcaboard.invalid', 'commit', '--quiet', '-m', `sync: ${manifest.computer.name}`], this.cloneDir)
    try {
      await this.run('git', ['push', '--quiet', 'origin', 'HEAD'], this.cloneDir)
    } catch (error) {
      if (error instanceof OfflineError) throw error
      // 다른 컴퓨터가 먼저 올렸으면 받아서 다시 한 번(자기 칸만 바꾸므로 겹치지 않음). 강제 push는 하지 않는다
      await this.run('git', ['pull', '--rebase', '--quiet'], this.cloneDir)
      await this.run('git', ['push', '--quiet', 'origin', 'HEAD'], this.cloneDir)
    }
  }
}

/** git·gh를 셸 없이 실행. 맥 앱의 PATH에 빠지기 쉬운 Homebrew 경로를 더하고, 로그인 창을 띄우지 않게 함 */
export const nodeTool: Tool = (cmd, args, cwd) =>
  new Promise((resolve, reject) => {
    const extra = process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] : []
    const sep = process.platform === 'win32' ? ';' : ':'
    const path = [process.env.PATH ?? process.env.Path ?? '', ...extra].filter(Boolean).join(sep)
    execFile(
      cmd,
      args,
      {
        cwd,
        env: { ...process.env, PATH: path, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GCM_INTERACTIVE: 'never' },
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => (error ? reject(new Error(`${cmd} ${args[0]}: ${stderr || error.message}`)) : resolve(stdout))
    )
  })

// ── Google Drive(Orca 연결) ─────────────────────────────────

/** orca drive upload는 파일 하나에 570KB까지라 조금 남겨 둠 */
export const DRIVE_MAX = 550 * 1024
const DRIVE_NAME = /^orcaboard-sync--([A-Za-z0-9_-]{4,64})--(\d+)\.json$/

type DriveFile = { id: string; name: string; mimeType?: string; modifiedAt?: number }

function toB64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

function fromB64(text: string): Uint8Array {
  const bin = atob(text)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** 꾸러미 하나: manifest와 내용 파일(base64). 덮어쓰기·지우기 명령이 없어 바뀔 때마다 새 파일로 올린다 */
export function packSnapshot(manifest: SyncManifest, objects: Map<string, Uint8Array>): Uint8Array {
  const data: Record<string, string> = {}
  for (const [sha, bytes] of objects) data[sha] = toB64(bytes)
  return toBytes(JSON.stringify({ manifest, objects: data }))
}

export function unpackSnapshot(bytes: Uint8Array): Remote | null {
  try {
    const raw = JSON.parse(toText(bytes)) as { manifest: unknown; objects: Record<string, string> }
    const manifest = parseManifest(toBytes(JSON.stringify(raw.manifest)))
    if (!manifest) return null
    const objects = new Map<string, Uint8Array>()
    for (const sha of referenced(manifest)) {
      const b64 = raw.objects?.[sha]
      if (typeof b64 !== 'string') return null
      const data = fromB64(b64)
      if (hashBytes(data) !== sha) return null
      objects.set(sha, data)
    }
    return { manifest, objects }
  } catch {
    return null
  }
}

/**
 * Google Drive를 Orca 연결(orca drive)로 쓰는 저장 위치. 내 드라이브의 orcaboard-sync 폴더에
 * orcaboard-sync--<컴퓨터 id>--<시각>.json을 바뀔 때마다 새로 올리고, 컴퓨터마다 가장 최근의 온전한 것을 읽는다.
 * 옛 파일은 지우는 명령이 없어 남는다(주인이 Drive에서 지울 수 있음)
 */
export class DriveStore implements SyncStore {
  readonly label = 'Google Drive(Orca 연결)'
  private folderId: string | null = null
  constructor(
    private readonly run: Run,
    private readonly tmpDir: string,
    private readonly fs: StoreFs,
    private readonly now: () => number
  ) {}

  private async call(args: string[]): Promise<Record<string, unknown>> {
    try {
      return ((await this.run(['drive', ...args], { purpose: 'sync' })) ?? {}) as Record<string, unknown>
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (OFFLINE.test(text)) throw new OfflineError(`Google Drive에 연결하지 못했습니다: ${text.split('\n')[0]}`)
      throw error
    }
  }

  private async list(folder: string): Promise<DriveFile[]> {
    const out: DriveFile[] = []
    let page: string | null = null
    for (let i = 0; i < 20; i++) {
      const r = await this.call(['list', folder, '--limit', '200', ...(page ? ['--page', page] : [])])
      out.push(...((r.files as DriveFile[] | undefined) ?? []))
      page = typeof r.nextPageToken === 'string' && r.nextPageToken ? r.nextPageToken : null
      if (!page) break
    }
    return out
  }

  async open() {
    if (this.folderId) return
    const found = (await this.list('root')).filter((f) => f.name === SYNC_DIR && (f.mimeType ?? '').includes('folder'))
    if (found.length > 0) {
      // 두 컴퓨터가 함께 만들었으면 가장 먼저 만든 것
      this.folderId = found.sort((a, b) => (a.modifiedAt ?? 0) - (b.modifiedAt ?? 0))[0].id
      return
    }
    const made = await this.call(['mkdir', SYNC_DIR, '--in', 'root'])
    const id = (made.folder as DriveFile | undefined)?.id ?? (made.file as DriveFile | undefined)?.id ?? (made.id as string | undefined)
    if (!id) throw new Error('Google Drive에 orcaboard-sync 폴더를 만들지 못했습니다.')
    this.folderId = id
  }

  /** 컴퓨터 id → 그 컴퓨터의 꾸러미 파일(최근 것부터) */
  private async snapshots(): Promise<Map<string, DriveFile[]>> {
    const by = new Map<string, DriveFile[]>()
    for (const f of await this.list(this.folderId as string)) {
      const m = DRIVE_NAME.exec(f.name)
      if (!m) continue
      by.set(m[1], [...(by.get(m[1]) ?? []), f])
    }
    for (const files of by.values()) files.sort((a, b) => Number(DRIVE_NAME.exec(b.name)?.[2]) - Number(DRIVE_NAME.exec(a.name)?.[2]))
    return by
  }

  private async download(file: DriveFile): Promise<Remote | null> {
    const out = join(this.tmpDir, `${file.id.replace(/[^\w-]/g, '_')}.json`)
    await this.call(['read', file.id, '--download', '--out', out])
    const data = await this.fs.read(out)
    await this.fs.remove(out).catch(() => undefined)
    return data ? unpackSnapshot(data) : null
  }

  async remotes(myId: string) {
    const ok: Remote[] = []
    const partial: string[] = []
    for (const [id, files] of await this.snapshots()) {
      if (id === myId) continue
      let got: Remote | null = null
      // 가장 최근의 온전한 것(앞의 셋까지만 봄)
      for (const f of files.slice(0, 3)) {
        got = await this.download(f).catch(() => null)
        if (got && got.manifest.computer.id === id) break
        got = null
      }
      if (got) ok.push(got)
      else partial.push(id)
    }
    return { ok, partial }
  }

  async hasMine(myId: string) {
    return (await this.snapshots()).has(myId)
  }

  async publish(manifest: SyncManifest, objects: Map<string, Uint8Array>) {
    const data = packSnapshot(manifest, objects)
    if (data.length > DRIVE_MAX) {
      throw new RefusedError(`올릴 내용이 ${Math.ceil(data.length / 1024)}KB라 Google Drive(Orca 연결)의 한 파일 한도(570KB)를 넘습니다. Google Drive 데스크톱 앱 폴더나 GitHub을 쓰세요.`)
    }
    const path = join(this.tmpDir, `orcaboard-sync--${manifest.computer.id}--${this.now()}.json`)
    await this.fs.write(path, data)
    try {
      await this.call(['upload', path, '--folder', this.folderId as string])
    } finally {
      await this.fs.remove(path).catch(() => undefined)
    }
  }
}
