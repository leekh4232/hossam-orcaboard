// 백업·복원 탭의 「찾아보기」: 폴더를 따라 들어가며 고르는 화면에 줄 폴더 목록.
// Orca 플러그인 API에는 폴더 선택 창이 없어(1.4.300, 저장 창 files.saveAs만 있음) 워커가 폴더를 읽어 준다. 읽기만 한다.
// 경로 규칙은 platform으로 고른다(win32는 드라이브 문자와 \). 시험에서 윈도우 경로를 맥에서도 볼 수 있게 node:path를 직접 쓰지 않음
import { access, readdir, stat } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import type { BrowseResult } from './protocol'
import { tr, words } from '../../panel/i18n.js'

export type BrowseFs = {
  /** 아래 항목. 읽지 못하면 code(ENOENT·EACCES 등)가 붙은 오류를 던짐 */
  list(dir: string): Promise<{ name: string; dir: boolean }[]>
  /** 윈도우에서 있는 드라이브(C:\ 등) */
  drives(): Promise<string[]>
}

const HIDDEN_WIN = new Set(['$recycle.bin', 'system volume information', '$windows.~bt', '$windows.~ws', 'recovery', 'config.msi'])

function isHidden(name: string, platform: string): boolean {
  if (name.startsWith('.')) return true
  return platform === 'win32' && (name.startsWith('$') || HIDDEN_WIN.has(name.toLowerCase()))
}

const REASONS: Record<string, string> = words({
  ENOENT: '없는 폴더입니다.',
  ENOTDIR: '폴더가 아닙니다.',
  EACCES: '이 폴더를 읽을 권한이 없습니다.',
  EPERM: '이 폴더를 읽을 권한이 없습니다.'
})

/** 적은 경로를 전체 경로로. ~는 홈. 상대 경로면 null */
export function resolvePath(input: string, home: string, platform: string): string | null {
  const p = platform === 'win32' ? win32 : posix
  let text = input.trim()
  if (!text) return home
  if (text === '~' || text.startsWith('~/') || text.startsWith('~\\')) text = p.join(home, text.slice(1))
  // 윈도우의 「D:」는 그 드라이브의 맨 위로 본다
  if (platform === 'win32' && /^[a-zA-Z]:$/.test(text)) text += '\\'
  if (!p.isAbsolute(text)) return null
  // win32의 isAbsolute는 \foo(드라이브 없음)도 받는다. 드라이브나 \\서버가 없으면 홈 드라이브를 붙이지 않고 거절함
  if (platform === 'win32' && !/^([a-zA-Z]:[\\/]|\\\\)/.test(text)) return null
  const out = p.normalize(text)
  return out.length > 1 && /[\\/]$/.test(out) && p.dirname(out) !== out ? out.slice(0, -1) : out
}

export async function browse(input: string, opts: { home: string; platform: string; fs: BrowseFs }): Promise<BrowseResult> {
  const { home, platform, fs } = opts
  const p = platform === 'win32' ? win32 : posix
  const roots = platform === 'win32' ? await fs.drives().catch(() => []) : ['/']
  const path = resolvePath(input, home, platform)
  if (path === null) return { path: input.trim(), parent: null, home, roots, folders: [], zips: [], hidden: 0, error: tr`전체 경로로 적어 주세요.` }
  const up = p.dirname(path)
  const base = { path, parent: up === path ? null : up, home, roots }
  try {
    const all = await fs.list(path)
    const entries = all.filter((e) => e.dir)
    const shown = entries.filter((e) => !isHidden(e.name, platform))
    shown.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
    const zips = all.filter((e) => !e.dir && /\.zip$/i.test(e.name) && !isHidden(e.name, platform)).sort((a, b) => b.name.localeCompare(a.name))
    return {
      ...base,
      folders: shown.map((e) => ({ name: e.name, path: p.join(path, e.name) })),
      zips: zips.map((e) => ({ name: e.name, path: p.join(path, e.name) })),
      hidden: entries.length - shown.length,
      error: ''
    }
  } catch (error) {
    const code = (error as { code?: string })?.code ?? ''
    return { ...base, folders: [], zips: [], hidden: 0, error: REASONS[code] ?? tr`폴더를 읽지 못했습니다(${code || String(error)}).` }
  }
}

/** 끊긴 네트워크 드라이브는 답이 늦어 이 시간 안에 답한 드라이브만 보인다 */
const DRIVE_MS = 1_500

export async function answering(drives: string[], probe: (drive: string) => Promise<unknown>, ms = DRIVE_MS): Promise<string[]> {
  const late = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))
  const up = await Promise.all(drives.map((drive) => Promise.race([probe(drive).then(() => true, () => false), late])))
  return drives.filter((_, i) => up[i])
}

export const nodeBrowseFs: BrowseFs = {
  async list(dir) {
    // 폴더가 아니면 readdir가 ENOTDIR를 던진다
    const entries = await readdir(dir, { withFileTypes: true })
    return Promise.all(
      entries.map(async (e) => ({
        name: e.name,
        // 심볼릭 링크는 가리키는 곳이 폴더일 때만 폴더로 봄
        dir: e.isDirectory() || (e.isSymbolicLink() && (await stat(join(dir, e.name)).then((s) => s.isDirectory(), () => false)))
      }))
    )
  },
  async drives() {
    return answering('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`), access)
  }
}
