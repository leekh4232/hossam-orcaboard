// 끝난 워커 워크스페이스 정리 도우미. 워커 터미널을 해제하고 워크스페이스 상태를 「completed」로 바꾼다.
// 워크트리·파일은 지우지 않는다(worktree rm은 허용 목록에 없음). orca 호출은 넘겨받은 run으로만 한다.
import type { Run } from './cli'
import { baseEntry } from './journal'
import type { CleanupRow, JournalEntry } from './protocol'
import { tr } from '../../panel/i18n.js'

export type RawWorkerRow = {
  dispatchId?: string
  state?: string
  liveness?: string
  terminalState?: string | null
  workspace?: string
  host?: string
}

export type RawWorkspaceRow = {
  worktreeId?: string
  repoId?: string
  path?: string
  displayName?: string
  workspaceStatus?: string | null
  isMainWorktree?: boolean
  isPinned?: boolean
  linkedItems?: unknown[]
  status?: string
  liveTerminalCount?: number
  /** 이 워크스페이스를 만든 봇. 봇 홈이면 botHome도 참이다 */
  bot?: string | null
  botHome?: boolean
}

export const DONE_STATUS = 'completed'
/** botHome을 알려 주지 않는 옛 Orca에서 봇 홈을 알아본다 */
const BOT_HOME = /[\\/]\.orca[\\/]bots[\\/]/
const SETTLED = new Set(['succeeded', 'failed', 'stopped', 'cancelled'])

/** 워커 workspace 값(`<repoId>::<path>`)에서 워크스페이스 id */
const workspaceOf = (w: RawWorkerRow) => w.workspace ?? ''

/** 끝난 워커만 있던 워크스페이스. 일하는 워커, 일하거나 답을 기다리는 에이전트, 고정, 연결된 항목, 주 워크스페이스·봇 홈은 정리하지 않음 */
export function buildCleanupRows(workers: RawWorkerRow[], workspaces: RawWorkspaceRow[]): CleanupRow[] {
  const byWs = new Map<string, RawWorkerRow[]>()
  for (const w of workers) {
    if ((w.host ?? 'local') !== 'local' || !w.workspace) continue
    byWs.set(workspaceOf(w), [...(byWs.get(workspaceOf(w)) ?? []), w])
  }
  const rows: CleanupRow[] = []
  for (const [id, list] of byWs) {
    const ws = workspaces.find((x) => x.worktreeId === id)
    if (!ws) continue
    if (ws.workspaceStatus === DONE_STATUS && list.every((w) => w.terminalState === 'released' || !w.terminalState)) continue
    const reasons: string[] = []
    const unsettled = list.filter((w) => w.liveness === 'live' || !SETTLED.has(w.state ?? ''))
    if (unsettled.some((w) => w.liveness !== 'exited' || w.state === 'starting')) reasons.push(tr`일하는 워커`)
    else if (unsettled.length) reasons.push(tr`결과를 남기지 못하고 끝난 워커`)
    if (ws.status === 'working') reasons.push(tr`일하는 에이전트`)
    if (ws.status === 'permission') reasons.push(tr`답을 기다리는 에이전트`)
    if (ws.isMainWorktree) reasons.push(tr`주 워크스페이스`)
    if (ws.botHome || (ws.bot && BOT_HOME.test(ws.path ?? ''))) reasons.push(tr`봇 홈`)
    if (ws.isPinned) reasons.push(tr`고정됨`)
    if ((ws.linkedItems ?? []).length > 0) reasons.push(tr`연결된 항목`)
    rows.push({
      id,
      name: ws.displayName || (ws.path ?? id).split(/[\\/]/).pop() || id,
      path: ws.path ?? '',
      status: ws.workspaceStatus ?? null,
      workers: list.length,
      unreleased: list.filter((w) => w.terminalState && w.terminalState !== 'released' && w.dispatchId).map((w) => w.dispatchId!),
      ok: reasons.length === 0,
      reason: reasons.join(', ')
    })
  }
  return rows.sort((a, b) => Number(b.ok) - Number(a.ok) || a.name.localeCompare(b.name))
}

type Opts = { source: JournalEntry['source']; now: number; id: string; undoOf?: string | null }

export async function performCleanup(run: Run, row: CleanupRow, opts: Opts): Promise<JournalEntry> {
  const entry = baseEntry('worker-cleanup', row.name, opts)
  entry.target.path = row.path
  const released: string[] = []
  try {
    for (const dispatch of row.unreleased) {
      await run(['orchestration', 'worker-release', '--dispatch', dispatch], { purpose: 'cleanup' })
      released.push(dispatch)
    }
    await run(['worktree', 'set', '--worktree', `id:${row.id}`, '--workspace-status', DONE_STATUS], { purpose: 'cleanup' })
    entry.ok = true
    entry.message = tr`워커 터미널 ${released.length}개를 해제하고 상태를 완료로 바꿨습니다. 파일은 그대로입니다.`
  } catch (error) {
    entry.message = error instanceof Error ? error.message : String(error)
  }
  entry.change = { kind: 'cleanup', worktreeId: row.id, dispatches: row.unreleased, statusBefore: row.status, released }
  return entry
}

