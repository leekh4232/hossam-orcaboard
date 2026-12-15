// 사무실 백업 형식과 순수 계산(비밀값 거르기, 경로 바꾸기, 폴더 이름, 메모리 줄 합치기).
// 파일을 읽고 쓰는 일은 backupfs.ts가 하고, 여기는 시험하기 쉽게 순수 함수만 둔다.

export const FORMAT = 'hom-backup'
export const FORMAT_VERSION = 1
export const HOM_VERSION = '0.3.0'

// ── 비밀값 거르기 ───────────────────────────────────────────

/** 비밀값을 담았을 것 같은 줄. 이름=값·이름: 값 꼴과, 잘 알려진 토큰 모양을 봄 */
const SECRET_LINE = [
  /(api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|bearer|authorization|private[_-]?key|client[_-]?secret|cookie|session[_-]?id)["']?\s*[:=]\s*\S{6,}/i,
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/,
  /:\/\/[^\s/:@]+:[^\s/@]+@/
]

export function isSecretLine(line: string): boolean {
  return SECRET_LINE.some((re) => re.test(line))
}

/** 줄바꿈을 LF로 맞추고 비밀값처럼 보이는 줄을 뺌 */
export function cleanText(text: string): { text: string; removed: number } {
  const lines = normalizeEol(text).split('\n')
  const kept = lines.filter((line) => !isSecretLine(line))
  return { text: kept.join('\n'), removed: lines.length - kept.length }
}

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

/** git 원격 주소에서 사용자·토큰 부분을 뺌 */
export function stripCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1')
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

const winLike = (path: string) => /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.includes('%USERPROFILE%')

/**
 * 이 컴퓨터 경로 → 홈 기준 경로(`~/workspace/a`, 구분자는 /).
 * 윈도우는 대소문자를 가리지 않고 `%USERPROFILE%`도 홈으로 봄. 홈 밖이면 null
 */
export function toHomePath(path: string, home: string): string | null {
  const win = winLike(path) || winLike(home)
  let p = path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const h = home.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  p = p.replace(/^%USERPROFILE%/i, h)
  if (p === '~' || p.startsWith('~/')) return p
  p = p.replace(/^\/private\/(tmp|var)(\/|$)/, '/$1$2')
  const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (same(p, h)) return '~'
  if (same(p.slice(0, h.length + 1), h + '/')) return '~' + p.slice(h.length)
  return null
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
  /** 비밀값처럼 보여 뺀 줄 수와, 이름 때문에 담지 않은 파일 */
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
export const SETTING_LABEL: Record<keyof BackupSettings, string> = {
  warn5h: '5시간 사용량 경고 기준(%)',
  warnWeekly: '주간 사용량 경고 기준(%)',
  workerLimit: '동시 워커 경고 기준(개)',
  idleHours: '미사용 판정 시간(시간)',
  autoUnregister: '미사용 프로젝트 자동 등록 해제',
  autoRegister: '새 폴더 자동 등록',
  protectedPaths: '보호 목록'
}

/** 버전 차이 경고. 형식 버전이 더 새로우면 읽지 않음(throw) */
export function versionNotes(manifest: Manifest, here: { hom: string; orca: string }): string[] {
  if (manifest.format !== FORMAT) throw new Error('사무실 관리 백업 폴더가 아닙니다(manifest.json 형식이 다름).')
  if (manifest.formatVersion > FORMAT_VERSION) throw new Error(`더 새 버전이 만든 백업입니다(형식 ${manifest.formatVersion}). 플러그인을 올린 뒤 다시 해 주세요.`)
  const notes: string[] = []
  const minor = (v: string) => v.split('.').slice(0, 2).join('.')
  if (minor(manifest.hom) !== minor(here.hom)) notes.push(`사무실 관리 버전이 다릅니다: 백업 ${manifest.hom}, 이 컴퓨터 ${here.hom}`)
  if (manifest.orca !== here.orca) notes.push(`Orca 버전이 다릅니다: 백업 ${manifest.orca || '알 수 없음'}, 이 컴퓨터 ${here.orca || '알 수 없음'}`)
  return notes
}
