// 프로젝트 숨김·등록 해제 실행과 그 결과 한 줄(JournalEntry). orca 호출은 넘겨받은 run(허용 목록을 거침)으로만 한다.
// 0.9.2 변경 기록 탭과 되돌리기를 없앰. 결과는 화면의 결과 줄에만 쓰고 저장하지 않는다(이미 저장된 기록 파일은 그대로 둠).
import type { Run } from './cli'
import type { JournalAction, JournalEntry } from './protocol'
import { tr } from '../../panel/i18n.js'

export type Target = JournalEntry['target'] & { hidden: boolean }

/** 프로젝트 동작이 아닌 결과(봇·자동화·SOUL.md·새 폴더)의 빈 틀. ok는 실행한 쪽이 채움 */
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

type Setup = { id: string; repoId?: string; hostId?: string }

/** 한 동작을 실행하고 결과 한 줄을 만든다. 실패해도 던지지 않고 ok:false 결과를 돌려준다 */
export async function perform(
  run: Run,
  action: 'hide' | 'unhide' | 'unregister',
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
    before: registered,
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
      entry.message = action === 'hide' ? tr`숨겼습니다.` : tr`다시 보이게 했습니다.`
    } else if (action === 'unregister') {
      const { setups } = (await run(['project', 'setups'])) as { setups: Setup[] }
      const setup = setups.find((s) => s.repoId === target.repoId && (s.hostId ?? 'local') === 'local')
      if (!setup) throw new Error(tr`이 프로젝트의 등록 정보(setup)를 찾지 못했습니다.`)
      // 열린 터미널이 없을 때만 여기 온다(보호 규칙). 저장된 워크스페이스 정보 때문에 --force가 필요함(0단계 확인)
      await run(['project', 'setup-delete', '--setup', setup.id, '--force'], { purpose: 'unregister', verified: options.verified })
      entry.after = { hidden: false, registered: false }
      entry.message = tr`등록을 해제했습니다. 파일은 그대로입니다.`
    }
    entry.ok = true
  } catch (error) {
    entry.message = error instanceof Error ? error.message : String(error)
  }
  return entry
}
