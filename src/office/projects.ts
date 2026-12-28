// 프로젝트 마지막 사용 시각, 보호 규칙, 미리보기 계산. 순수 함수만 둔다(시험하기 쉽게).
import type { Action, PlanRow, ProjectRow } from './protocol'
import { say, tr } from '../../panel/i18n.js'

/**
 * 0단계 격리 검증(docs/VERIFY-0.md) 통과 표시. 등록 해제가 파일·.git·브랜치를 남김을 이 버전에서 확인함.
 * Orca가 크게 바뀌면(host API 주 버전이 다르면) 등록 해제를 끄고 숨김만 함
 */
export const VERIFY0 = { passed: true, orca: '1.4.310', date: '2026-12-15', apiMajor: 1 } as const

export type RawRepo = { id: string; path: string; displayName: string; kind?: string; addedAt?: number; hiddenAt?: number | null; executionHostId?: string | null; connectionId?: string | null }
export type RawWorktree = {
  id: string
  repoId: string
  projectId?: string
  path: string
  lastActivityAt?: number
  isPinned?: boolean
  isMainWorktree?: boolean
  linkedItems?: unknown[]
}
export type RawPs = {
  worktreeId: string
  repoId: string
  status?: string
  liveTerminalCount?: number
  lastActivityAt?: number
  agents?: { state?: string }[]
}
export type RawWorker = { dispatchId?: string; workspace?: string; liveness?: string; host?: string }
export type RawProjectAutomation = { name: string; projectId?: string | null; workspaceId?: string | null }

export type ProjectInput = {
  repos: RawRepo[]
  worktrees: RawWorktree[]
  ps: RawPs[]
  workers: RawWorker[]
  automations: RawProjectAutomation[]
  now: number
  idleHours: number
  home: string
  protectedPaths: string[]
  unregisterEnabled: boolean
}

const HOUR = 3_600_000
const ACTIVE_AGENT = new Set(['working', 'blocked', 'waiting', 'permission'])

/** 구분자를 /로 맞춘 경로: ~ 풀기, 끝 / 빼기, macOS의 /private/tmp·/private/var를 /tmp·/var로 */
export function normalizePath(path: string, home: string): string {
  const slash = (text: string) => text.replace(/\\/g, '/')
  let p = slash(path.trim())
  if (p === '~') p = slash(home)
  else if (p.startsWith('~/')) p = slash(home) + p.slice(1)
  p = p.replace(/\/+$/, '')
  return p.replace(/^\/private\/(tmp|var)(\/|$)/, '/$1$2')
}

/**
 * 비교용 경로. 대소문자와 한글 자소 분리(NFD)를 가리지 않는다. 둘을 가리는 디스크에서는 다른 폴더를 같다고 볼 수 있지만,
 * 이 비교는 보호할 폴더를 정하므로 보호하는 쪽으로 틀리게 둔다
 */
export function pathKey(path: string, home: string): string {
  return normalizePath(path, home).normalize('NFC').toLowerCase()
}

export function homePath(path: string, home: string): string {
  const p = normalizePath(path, home)
  if (!within(pathKey(path, home), pathKey(home, home))) return p
  // NFD와 NFC는 글자 수가 달라 길이가 아니라 폴더 수로 자름
  return ['~', ...p.split('/').slice(normalizePath(home, home).split('/').length)].join('/')
}

/** 둘 다 pathKey를 거친 경로 */
export function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + '/')
}

export function parseProtectedPaths(text: unknown): string[] {
  if (typeof text !== 'string') return []
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** 그 프로젝트 워크스페이스들의 lastActivityAt 최댓값. 없거나 0이면 등록 시각 */
export function lastUsedAt(repo: RawRepo, worktrees: RawWorktree[], ps: RawPs[]): number {
  let last = 0
  for (const w of worktrees) if (w.repoId === repo.id) last = Math.max(last, w.lastActivityAt ?? 0)
  for (const w of ps) if (w.repoId === repo.id) last = Math.max(last, w.lastActivityAt ?? 0)
  return last || repo.addedAt || 0
}

/** 숨김·등록 해제를 모두 막는 사유 */
export function protectionsOf(repo: RawRepo, input: ProjectInput): string[] {
  const reasons: string[] = []
  const prefix = repo.id + '::'
  const mine = input.worktrees.filter((w) => w.repoId === repo.id)
  const minePs = input.ps.filter((w) => w.repoId === repo.id)
  const path = pathKey(repo.path, input.home)

  const workers = input.workers.filter(
    (w) => w.liveness === 'live' && (w.host ?? 'local') === 'local' && (w.workspace ?? '').startsWith(prefix)
  ).length
  if (workers > 0) reasons.push(tr`일하는 워커 ${workers}개`)

  const agents = minePs.filter(
    (w) => w.status === 'working' || (w.agents ?? []).some((a) => ACTIVE_AGENT.has(a.state ?? ''))
  ).length
  if (agents > 0) reasons.push(tr`일하거나 답을 기다리는 에이전트`)

  if (mine.some((w) => (w.linkedItems ?? []).length > 0)) reasons.push(tr`연결된 항목`)

  const projectIds = new Set(mine.map((w) => w.projectId).filter(Boolean))
  const ids = new Set(mine.map((w) => w.id))
  const autos = input.automations.filter(
    (a) =>
      (a.projectId && projectIds.has(a.projectId)) ||
      (a.workspaceId && (ids.has(a.workspaceId) || a.workspaceId.startsWith(prefix)))
  )
  if (autos.length > 0) reasons.push(tr`자동화 대상(${autos.map((a) => a.name).join(', ')})`)

  if (mine.some((w) => w.isPinned)) reasons.push(tr`고정된 워크스페이스`)

  if (input.protectedPaths.some((p) => within(path, pathKey(p, input.home)))) reasons.push(tr`보호 목록`)

  if (within(path, pathKey('~/.orca', input.home))) reasons.push(tr`Orca 폴더(봇 홈 등)`)
  return reasons
}

/** 등록 해제만 막는 사유(0단계 결과 반영) */
export function unregisterBlocksOf(repo: RawRepo, input: ProjectInput): string[] {
  const blocks: string[] = []
  if (!input.unregisterEnabled) blocks.push(tr`0단계 검증 표시 없음`)
  const terminals = input.ps
    .filter((w) => w.repoId === repo.id)
    .reduce((sum, w) => sum + (w.liveTerminalCount ?? 0), 0)
  if (terminals > 0) blocks.push(tr`열린 터미널 ${terminals}개`)
  // 되돌려도 Orca 워크트리 기록은 돌아오지 않음(0단계 확인)
  const extra = input.worktrees.filter((w) => w.repoId === repo.id && w.isMainWorktree === false).length
  if (extra > 0) blocks.push(tr`Orca 워크트리 ${extra}개`)
  return blocks
}

export function buildRows(input: ProjectInput): ProjectRow[] {
  return input.repos
    .map((repo) => {
      const last = lastUsedAt(repo, input.worktrees, input.ps)
      const idleHours = last ? Math.max(0, (input.now - last) / HOUR) : Number.POSITIVE_INFINITY
      const protections = protectionsOf(repo, input)
      return {
        id: repo.id,
        name: repo.displayName,
        path: repo.path,
        home: homePath(repo.path, input.home),
        kind: repo.kind === 'folder' ? 'folder' : 'git',
        hidden: Boolean(repo.hiddenAt),
        local: (repo.executionHostId ?? 'local') === 'local' && !repo.connectionId,
        lastUsedAt: last,
        idleHours: Number.isFinite(idleHours) ? Math.round(idleHours * 10) / 10 : 9999,
        candidate: idleHours >= input.idleHours && protections.length === 0,
        protections,
        unregisterBlocks: unregisterBlocksOf(repo, input)
      } satisfies ProjectRow
    })
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
}

const STATE = (hidden: boolean) => (hidden ? tr`숨김` : tr`보임`)

export function planRow(action: Action, row: ProjectRow): PlanRow {
  const base = { id: row.id, name: row.name }
  if (action === 'unhide') {
    if (!row.hidden) return { ...base, before: tr`보임`, after: tr`보임`, ok: false, reason: tr`이미 보임` }
    return { ...base, before: tr`숨김`, after: tr`보임`, ok: true, reason: '' }
  }
  if (row.protections.length > 0) {
    return { ...base, before: STATE(row.hidden), after: STATE(row.hidden), ok: false, reason: row.protections.join(', ') }
  }
  if (action === 'hide') {
    if (row.hidden) return { ...base, before: tr`숨김`, after: tr`숨김`, ok: false, reason: tr`이미 숨김` }
    return { ...base, before: tr`보임`, after: tr`숨김`, ok: true, reason: '' }
  }
  if (row.unregisterBlocks.length > 0) {
    return { ...base, before: tr`등록됨(${STATE(row.hidden)})`, after: tr`등록됨(${STATE(row.hidden)})`, ok: false, reason: row.unregisterBlocks.join(', ') }
  }
  return { ...base, before: tr`등록됨(${STATE(row.hidden)})`, after: tr`등록 해제(파일은 그대로)`, ok: true, reason: '' }
}

export const UNREGISTER_NOTES = [
  '파일·.git·브랜치는 그대로 남습니다(0단계에서 확인).',
  '저장된 워크스페이스 정보(이름·메모·연결)는 사라집니다.',
  '되돌리면 같은 경로로 다시 등록되고 새 id가 생깁니다. 숨김이었으면 다시 숨깁니다.'
]

export function planRows(action: Action, ids: string[], rows: ProjectRow[]): { rows: PlanRow[]; notes: string[] } {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const planned = ids.map(
    (id) =>
      (byId.get(id) && planRow(action, byId.get(id)!)) ?? {
        id,
        name: id,
        before: '-',
        after: '-',
        ok: false,
        reason: tr`지금 등록된 프로젝트가 아님`
      }
  )
  const notes = action === 'unregister' ? UNREGISTER_NOTES.map((note) => say(note)) : action === 'hide' ? [tr`Orca 사이드바에서만 감춥니다. 파일과 기록은 그대로입니다.`] : []
  return { rows: planned, notes }
}
