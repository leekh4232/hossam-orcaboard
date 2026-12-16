// 변경 실행과 기록, 되돌리기. orca 호출은 넘겨받은 run(허용 목록을 거침)으로만 한다.
import type { Run } from './cli'
import type { JournalAction, JournalEntry } from './protocol'

export const JOURNAL_LIMIT = 500

/** storage `journal`. 최근 것이 앞 */
export type JournalStore = { version: 1; entries: JournalEntry[] }

export type Target = JournalEntry['target'] & { hidden: boolean }

export function emptyJournal(): JournalStore {
  return { version: 1, entries: [] }
}

export function readJournal(value: unknown): JournalStore {
  const store = value as JournalStore | null
  return store && store.version === 1 && Array.isArray(store.entries) ? store : emptyJournal()
}

export function addEntry(store: JournalStore, entry: JournalEntry): JournalStore {
  return { version: 1, entries: [entry, ...store.entries].slice(0, JOURNAL_LIMIT) }
}

export function markUndone(store: JournalStore, id: string, by: string): JournalStore {
  return { version: 1, entries: store.entries.map((e) => (e.id === id ? { ...e, undoneBy: by } : e)) }
}

/** 프로젝트 동작이 아닌 기록(봇·자동화·SOUL.md·새 폴더)의 빈 틀. ok는 실행한 쪽이 채움 */
export function baseEntry(
  action: JournalAction,
  name: string,
  options: { source: JournalEntry['source']; now: number; id: string; undoOf?: string | null }
): JournalEntry {
  const none = { hidden: false, registered: true }
  return {
    id: options.id,
    at: options.now,
    action,
    source: options.source,
    target: { repoId: '', name, path: '', home: '', kind: 'folder' },
    before: none,
    after: none,
    ok: false,
    message: '',
    undoOf: options.undoOf ?? null,
    undoneBy: null
  }
}

/** 되돌리는 동작, 되돌릴 수 없으면 까닭 */
export function undoActionOf(entry: JournalEntry): JournalAction | { refused: string } {
  if (!entry.ok) return { refused: '실패한 기록이라 되돌릴 것이 없습니다.' }
  if (entry.undoneBy) return { refused: '이미 되돌린 기록입니다.' }
  if (entry.source === 'undo' && entry.change) return { refused: '되돌린 기록은 다시 되돌리지 않습니다. 새로 미리보기 뒤 적용하세요.' }
  switch (entry.action) {
    case 'hide':
      return 'unhide'
    case 'unhide':
      return 'hide'
    case 'unregister':
      return 'reregister'
    case 'register':
      return entry.change?.kind === 'register' && entry.change.reused
        ? { refused: '이미 있던 기록을 쓴 등록이라 되돌릴 것이 없습니다.' }
        : 'hide'
    case 'bot-set':
      return entry.change?.kind === 'bot' && entry.change.before ? 'bot-set' : { refused: '되돌릴 값 없음: 적용 전 모델·강도를 이 플러그인이 몰랐습니다.' }
    case 'automation-edit':
      return 'automation-edit'
    case 'soul-apply':
      return 'soul-restore'
    case 'restore':
    case 'bot-copy':
    case 'sync':
      return entry.change?.kind === 'restore' && entry.change.steps.length > 0 ? 'restore-undo' : { refused: '되돌릴 단계가 없습니다.' }
    case 'worker-cleanup':
      return entry.change?.kind === 'cleanup' && entry.change.statusBefore ? 'worker-cleanup-undo' : { refused: '정리 전 상태를 몰라 되돌릴 값이 없습니다.' }
    case 'backup-export':
      return { refused: '내보내기는 이 컴퓨터를 바꾸지 않아 되돌릴 것이 없습니다.' }
    case 'soul-markers':
      return { refused: '구간 표시만 새 이름으로 바꾼 것이라 되돌리지 않습니다. 바꾸기 전 원본은 기록과 SOUL.md 사본에 있습니다.' }
    case 'data-move':
      return { refused: '자료 폴더 옮기기는 되돌리지 않습니다.' }
    case 'plugin-update':
      return { refused: '플러그인 업데이트는 여기서 되돌리지 않습니다.' }
    case 'memory-edit':
      return { refused: 'MEMORY.md는 봇도 고치는 파일이라 되돌리지 않습니다. 봇 상세에서 줄을 다시 더하거나 지우세요.' }
    case 'look-around':
      return { refused: '둘러보기는 바꾸기 전 값을 읽을 수 없어 되돌리지 않습니다. 봇 상세에서 다시 바꾸세요.' }
    case 'tool-add':
    case 'tool-rm':
      return { refused: '도구는 되돌리지 않습니다. 봇 상세에서 다시 더하거나 빼세요.' }
    default:
      return { refused: '다시 등록·복원한 기록은 되돌리지 않습니다. 새로 미리보기 뒤 적용하세요.' }
  }
}

type Setup = { id: string; repoId?: string; hostId?: string }

/** 한 동작을 실행하고 기록 한 줄을 만든다. 실패해도 던지지 않고 ok:false 기록을 돌려준다 */
export async function perform(
  run: Run,
  action: 'hide' | 'unhide' | 'unregister' | 'reregister',
  target: Target,
  options: { verified: boolean; source: JournalEntry['source']; now: number; id: string; undoOf?: string | null }
): Promise<JournalEntry> {
  const registered = { hidden: target.hidden, registered: true }
  const entry: JournalEntry = {
    id: options.id,
    at: options.now,
    action,
    source: options.source,
    target: { repoId: target.repoId, name: target.name, path: target.path, home: target.home, kind: target.kind },
    before: action === 'reregister' ? { hidden: false, registered: false } : registered,
    after: registered,
    ok: false,
    message: '',
    undoOf: options.undoOf ?? null,
    undoneBy: null
  }
  try {
    if (action === 'hide' || action === 'unhide') {
      await run(['repo', action, '--repo', `id:${target.repoId}`])
      entry.after = { hidden: action === 'hide', registered: true }
      entry.message = action === 'hide' ? '숨겼습니다.' : '다시 보이게 했습니다.'
    } else if (action === 'unregister') {
      const { setups } = (await run(['project', 'setups'])) as { setups: Setup[] }
      const setup = setups.find((s) => s.repoId === target.repoId && (s.hostId ?? 'local') === 'local')
      if (!setup) throw new Error('이 프로젝트의 등록 정보(setup)를 찾지 못했습니다.')
      // 열린 터미널이 없을 때만 여기 온다(보호 규칙). 저장된 워크스페이스 정보 때문에 --force가 필요함(0단계 확인)
      await run(['project', 'setup-delete', '--setup', setup.id, '--force'], { purpose: 'unregister', verified: options.verified })
      entry.after = { hidden: false, registered: false }
      entry.message = '등록을 해제했습니다. 파일은 그대로입니다.'
    } else {
      const { repo } = (await run(['repo', 'add', '--path', target.path, '--kind', target.kind], { purpose: 'reregister' })) as { repo: { id: string } }
      entry.target = { ...entry.target, repoId: repo.id }
      if (target.hidden) await run(['repo', 'hide', '--repo', `id:${repo.id}`])
      entry.after = { hidden: target.hidden, registered: true }
      entry.message = `다시 등록했습니다(새 id ${repo.id.slice(0, 8)}).${target.hidden ? ' 숨김도 되돌렸습니다.' : ''}`
    }
    entry.ok = true
  } catch (error) {
    entry.message = error instanceof Error ? error.message : String(error)
  }
  return entry
}

/** 기록에서 되돌리기 대상(직전 상태) */
export function undoTarget(entry: JournalEntry): Target {
  return { ...entry.target, hidden: entry.before.hidden }
}

/** 기록 파일 한 줄(JSON Lines)과 날짜별 파일 이름 */
export function journalLine(entry: JournalEntry): string {
  return JSON.stringify(entry) + '\n'
}

export function journalFileName(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.jsonl`
}
