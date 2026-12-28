// 사무실 백업 형식과 순수 계산(경로 바꾸기, 폴더 이름, 메모리 줄 합치기). 비밀값 거르기는 secrets.ts.
// 파일을 읽고 쓰는 일은 backupfs.ts가 하고, 여기는 시험하기 쉽게 순수 함수만 둔다.
import { homePath, normalizePath } from './projects'
import { stripCredentials } from './secrets'
import { tr, words } from '../../panel/i18n.js'

export const FORMAT = 'hom-backup'
export const FORMAT_VERSION = 1
export const HOM_VERSION = '0.3.0'

// ── 파일 ──────────────────────────────────────────────────

/** 이름만 봐도 열면 안 되는 파일(키·로그인 정보) */
export function isSecretFile(name: string): boolean {
  const n = name.toLowerCase()
  return (
    n === '.env' ||
    n.startsWith('.env.') ||
    n === 'auth.json' ||
    n.endsWith('.pem') ||
    n.endsWith('.key') ||
    n.endsWith('.p12') ||
    n.endsWith('.pfx') ||
    /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/.test(n) ||
    /secret|token|credential|password/.test(n)
  )
}

export function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** 원래 파일의 줄바꿈을 따름. 원래 파일이 없으면 LF */
export function withEol(text: string, like: string | null): string {
  const lf = normalizeEol(text)
  return like && like.includes('\r\n') ? lf.replace(/\n/g, '\r\n') : lf
}

/** .git/config에서 origin(없으면 첫 원격) 주소 */
export function remoteOf(config: string): string | null {
  let current: string | null = null
  const urls: { name: string; url: string }[] = []
  for (const raw of normalizeEol(config).split('\n')) {
    const line = raw.trim()
    const section = /^\[remote\s+"([^"]+)"\]$/.exec(line)
    if (section) current = section[1]
    else if (line.startsWith('[')) current = null
    else if (current) {
      const url = /^url\s*=\s*(.+)$/.exec(line)
      if (url) urls.push({ name: current, url: stripCredentials(url[1].trim()) })
    }
  }
  return (urls.find((u) => u.name === 'origin') ?? urls[0])?.url ?? null
}

// ── 경로 ──────────────────────────────────────────────────

export type Platform = 'darwin' | 'win32' | 'linux' | string

/** 이 컴퓨터 경로 → 홈 기준 경로(`~/workspace/a`, 구분자는 /). 비교는 pathKey와 같고 `%USERPROFILE%`도 홈으로 봄. 홈 밖이면 null */
export function toHomePath(path: string, home: string): string | null {
  const p = homePath(path.trim().replace(/^%USERPROFILE%/i, '~'), normalizePath(home, home))
  return p === '~' || p.startsWith('~/') ? p : null
}

/** 홈 기준 경로 → 이 컴퓨터 경로. 윈도우는 \로 잇고, 홈 밖 절대 경로는 null */
export function fromHomePath(homePath: string, home: string, platform: Platform): string | null {
  if (homePath !== '~' && !homePath.startsWith('~/')) return null
  const parts = homePath.slice(1).split('/').filter(Boolean)
  if (parts.some((p) => p === '..' || p === '.')) return null
  const sep = platform === 'win32' ? '\\' : '/'
  const base = home.replace(/[\\/]+$/, '')
  return parts.length === 0 ? base : base + sep + parts.join(sep)
}

// ── 이름 ──────────────────────────────────────────────────

/** 세 운영체제에서 모두 쓸 수 있는 폴더 이름 */
export function safeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/[. ]+$/, '').trim()
  return cleaned || '_'
}

/** 봇마다 bots/ 아래 폴더 이름. 이름이 겹치면 순서대로 -2, -3…을 붙임 */
export function botFolders(names: string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    let folder = safeName(name)
    for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${safeName(name)}-${n}`
    used.add(folder.toLowerCase())
    return folder
  })
}

export function computerName(hostname: string): string {
  return safeName(hostname.replace(/\.local$/i, '')).replace(/\s+/g, '-')
}

export function stamp(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

/** 내보내기가 만드는 백업 파일 이름의 머리말(0.8.8, 주인이 고름). 이 한 곳만 바꾸면 이름과 「찾은 백업」 목록이 함께 바뀜 */
export const BACKUP_PREFIX = 'orcaboard-backup'
/** 0.8.7까지 만든 백업 폴더 이름의 머리말. 가져오기 목록에 계속 보이려고만 둠 */
export const OLD_BACKUP_PREFIX = 'hom-backup'

/** 백업 이름(확장자 없음): <머리말>-<컴퓨터>-<YYYYMMDD-HHMM>. 내보내기는 뒤에 .zip을 붙임 */
export function backupFolderName(computer: string, at: number): string {
  return `${BACKUP_PREFIX}-${computerName(computer)}-${stamp(at)}`
}

// ── MEMORY.md·노트 합치기 ──────────────────────────────────

/** 들어온 글에서 이 컴퓨터 글에 없는 줄(빈 줄 빼고, 앞뒤 공백 무시). 순서는 들어온 글 그대로 */
export function missingLines(local: string, incoming: string): string[] {
  const have = new Set(normalizeEol(local).split('\n').map((l) => l.trim()))
  const out: string[] = []
  for (const line of normalizeEol(incoming).split('\n')) {
    const t = line.trim()
    if (!t || have.has(t)) continue
    have.add(t)
    out.push(line.replace(/\s+$/, ''))
  }
  return out
}

/** 끝에 줄을 더한 새 글. 지우는 줄은 없음 */
export function appendLines(local: string, lines: string[]): string {
  if (lines.length === 0) return local
  const eol = local.includes('\r\n') ? '\r\n' : '\n'
  const body = local.length === 0 || local.endsWith('\n') ? local : local + eol
  return body + lines.join(eol) + eol
}

// ── 형식 ──────────────────────────────────────────────────

export type Manifest = {
  format: typeof FORMAT
  formatVersion: number
  hom: string
  orca: string
  computer: string
  os: string
  createdAt: string
  createdAtMs: number
  /** 상대 경로(/ 구분) → sha256 */
  files: Record<string, string>
  /** 비밀값을 빼지 않은 원본인지. 이 컴퓨터에만 두는 복구 지점만 true */
  raw?: boolean
  /** 실행 권한이 있던 파일(files의 경로). 윈도우에서 만든 백업과 0.9.48까지의 백업에는 없음 */
  executable?: string[]
  /** 비밀값처럼 보여 뺀 곳의 수(파일·자동화·도구마다)와, 담지 않은 파일 */
  filtered: { lines: number; byFile: Record<string, number>; skippedFiles: string[] }
}

export type BackupBot = {
  name: string
  /** bots/ 아래 폴더 이름 */
  folder: string
  agent: string
  /** HOM 기록값. 없으면 null */
  model: string | null
  effort: string | null
  files: string[]
}

export type BackupAutomation = {
  name: string
  bot: string | null
  rrule: string | null
  timezone: string | null
  /** 일정 없이 이벤트로만 도는지 */
  eventOnly: boolean
  prompt: string
  agent: string | null
  model: string | null
  effort: string | null
  runsIn: string | null
  resultsTo: string | null
  enabled: boolean
  /** 실행 위치(홈 기준 경로). 모르면 null */
  workspace: string | null
}

export type BackupProject = { name: string; home: string | null; path: string | null; kind: 'git' | 'folder'; hidden: boolean; remote: string | null }

export type BackupPlugin = { key: string; name: string; version: string; source: string; bundled: boolean }

export type BackupTool = { bot: string | null; name: string; url: string | null; command: string | null; transport: string | null }

export type BackupConnector = { service: string; connected: boolean; accounts: string[] }

export type BackupSettings = {
  warn5h: number
  warnWeekly: number
  workerLimit: number
  idleHours: number
  autoUnregister: boolean
  autoRegister: boolean
  /** 홈 기준 경로로 바꾼 보호 목록(홈 밖은 그대로) */
  protectedPaths: string[]
}

export type Office = {
  formatVersion: number
  settings: BackupSettings
  /** 조직 정책 설명(참고용, 사용자 파일 guides.json에서) */
  policy: string[]
  guides: { id: string; title: string; text: string }[]
  bots: BackupBot[]
  automations: BackupAutomation[]
  projects: BackupProject[]
  plugins: BackupPlugin[]
  tools: BackupTool[]
  connectors: BackupConnector[]
}

/** 설정 키 → 화면 이름 */
export const SETTING_LABEL: Record<keyof BackupSettings, string> = words({
  warn5h: '5시간 사용량 경고 기준(%)',
  warnWeekly: '주간 사용량 경고 기준(%)',
  workerLimit: '동시 워커 경고 기준(개)',
  idleHours: '미사용 판정 시간(시간)',
  autoUnregister: '미사용 프로젝트 자동 등록 해제',
  autoRegister: '새 폴더 자동 등록',
  protectedPaths: '보호 목록'
})

/**
 * 0.9.47까지는 이름이 같은 봇(연결된 다른 컴퓨터의 봇 포함)이 있으면 둘 다 마지막 봇의 폴더를 가리켰다. 파일은 백업 안에 있으므로
 * 그때와 같은 순서로 폴더를 다시 찾고, 파일이 없는 쪽(다른 컴퓨터의 봇)은 뺀다. 둘 다 파일이 있으면 뒤의 봇을 폴더 이름으로 부른다
 */
export function splitSameNames(bots: BackupBot[], paths: Iterable<string>): { bots: BackupBot[]; notes: string[] } {
  const count = (name: string) => bots.filter((b) => b.name === name).length
  if (bots.every((b) => count(b.name) === 1)) return { bots, notes: [] }
  const all = [...paths]
  const folders = botFolders(bots.map((b) => b.name))
  const found = bots.map((b, i) => {
    if (count(b.name) === 1) return b
    const prefix = `bots/${folders[i]}/`
    return { ...b, folder: folders[i], files: all.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)) }
  })
  const seen = new Set<string>()
  const kept = found.flatMap((b, i) => {
    if (count(b.name) === 1) return [b]
    const others = found.filter((o) => o.name === b.name)
    if (b.files.length === 0 && (others.some((o) => o.files.length > 0) || seen.has(b.name))) return []
    const first = !seen.has(b.name)
    seen.add(b.name)
    return [first ? b : { ...b, name: folders[i] }]
  })
  const notes = [...seen].map((name) => {
    const renamed = found.filter((b) => b.name === name && kept.some((k) => k.folder === b.folder && k.name !== name)).map((b) => `「${b.folder}」`)
    return tr`「${name}」과 이름이 같은 봇이 이 백업에 더 있습니다. ${renamed.length > 0 ? tr`나머지는 백업 안의 폴더 이름(${renamed.join(', ')})으로 보입니다.` : tr`파일이 든 쪽(백업을 만든 컴퓨터의 봇)만 보입니다.`}`
  })
  return { bots: kept, notes }
}

/** 버전 차이 경고. 형식 버전이 더 새로우면 읽지 않음(throw) */
export function versionNotes(manifest: Manifest, here: { hom: string; orca: string }): string[] {
  if (manifest.format !== FORMAT) throw new Error(tr`OrcaBoard 백업 폴더가 아닙니다(manifest.json 형식이 다름).`)
  if (manifest.formatVersion > FORMAT_VERSION) throw new Error(tr`더 새 버전이 만든 백업입니다(형식 ${manifest.formatVersion}). 플러그인을 올린 뒤 다시 해 주세요.`)
  const notes: string[] = []
  const minor = (v: string) => v.split('.').slice(0, 2).join('.')
  if (minor(manifest.hom) !== minor(here.hom)) notes.push(tr`OrcaBoard 버전이 다릅니다: 백업 ${manifest.hom}, 이 컴퓨터 ${here.hom}`)
  if (manifest.orca !== here.orca) notes.push(tr`Orca 버전이 다릅니다: 백업 ${manifest.orca || tr`알 수 없음`}, 이 컴퓨터 ${here.orca || tr`알 수 없음`}`)
  return notes
}
