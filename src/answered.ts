// 「답했음」 표시(0.9.6). 주인이 채팅 등 항목 밖에서 답해 봇이 처리 중인데 항목이 아직 needs_you인 카드를,
// 주인이 눌러 이 컴퓨터의 보드에서만 「남은 작업」으로 내린다. Orca 항목 상태는 건드리지 않는다(플러그인은 항목에 쓰지 않음).
// 기록은 플러그인 자기 저장소에 「작업 id → 누를 때의 질문 열쇠(askKey)」로 둔다.
// 열쇠가 바뀌면(봇이 다시 needs_you를 걸거나 새 질문을 걸면) 표시가 풀려 다시 「내 답을 기다리는 일」로 올라온다.
import type { Board, OpenTask } from './protocol'
import { tr } from '../panel/i18n.js'

export const ANSWERED_KEY = 'answered'

/** 작업 id → 누를 때의 질문 열쇠 */
export type AnsweredMarks = Record<string, string>

type Storage = { get(key: string): Promise<unknown>; set?(key: string, value: AnsweredMarks): Promise<unknown> }

/** 저장한 값에서 모양이 맞는 것만 남김 */
export function parseMarks(raw: unknown): AnsweredMarks {
  const out: AnsweredMarks = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  for (const [id, key] of Object.entries(raw)) if (typeof key === 'string' && key) out[id] = key
  return out
}

/**
 * 읽은 보드에 표시를 입힌다. 이번에 읽은 작업 가운데 needs_you가 아니게 됐거나 열쇠가 바뀐 작업, 끝낸 작업의 기록은 지운다.
 * 이번에 읽지 못한 작업(연결이 끊긴 컴퓨터 등)의 기록은 남긴다. 다시 읽었을 때 그대로면 다시 내려야 하기 때문이다
 */
export function applyMarks(board: Board, marks: AnsweredMarks): { board: Board; marks: AnsweredMarks; changed: boolean } {
  const kept: AnsweredMarks = { ...marks }
  let changed = false
  const mark = (task: OpenTask): OpenTask => {
    const key = marks[task.id]
    if (key === undefined) return task
    // 기록을 읽지 못한 작업(askKey null)은 다시 물었는지 알 수 없어 표시를 그대로 둔다
    if (task.status === 'needs_you' && (task.askKey === key || task.askKey === null)) return { ...task, answered: true }
    delete kept[task.id]
    changed = true
    return task
  }
  // 대표 카드 안의 실행 항목에도 같은 표시를 입힌다
  const open = board.open.map((task) => {
    const marked = mark(task)
    if (!task.members.length) return marked
    return { ...marked, members: task.members.map((member) => (member.closedAt === null ? { ...member, task: mark(member.task) } : member)) }
  })
  for (const task of board.done) {
    if (task.id in kept) {
      delete kept[task.id]
      changed = true
    }
  }
  return { board: { ...board, open }, marks: kept, changed }
}

/** 저장소와 함께 쓰는 표시 묶음 */
export function createAnswered(storage: Storage) {
  /** 마지막으로 읽거나 쓴 표시. 저장소를 읽지 못한 동안 화면에 그대로 입힌다 */
  let last: AnsweredMarks = {}
  const read = async () => (last = parseMarks(await storage.get(ANSWERED_KEY)))
  const write = async (marks: AnsweredMarks) => {
    await storage.set?.(ANSWERED_KEY, marks)
    last = marks
  }
  return {
    /** 읽은 보드에 표시를 입히고, 지운 기록이 있으면 저장한다 */
    async apply(board: Board): Promise<Board> {
      let readable = true
      const marks = await read().catch(() => {
        readable = false
        return last
      })
      const result = applyMarks(board, marks)
      // 읽지 못한 채 저장하면 남아 있는 표시를 덮어쓴다
      if (result.changed && readable) await write(result.marks).catch(() => undefined)
      return result.board
    },
    /**
     * 표시를 달거나(on) 푼다. 달 때는 마지막으로 읽은 그 작업이 지금 답을 기다리는 일이어야 한다
     * @param askKey 마지막으로 읽은 그 작업의 질문 열쇠. 모르거나 답을 기다리는 일이 아니면 null
     */
    async set(id: string, on: boolean, askKey: string | null): Promise<void> {
      const marks = await read().catch(() => {
        throw new Error(tr`저장해 둔 표시를 읽지 못해 바꾸지 않았습니다. 잠시 뒤 다시 눌러 주세요.`)
      })
      if (on) {
        if (!askKey) throw new Error(tr`지금 답을 기다리는 일이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
        marks[id] = askKey
      } else delete marks[id]
      await write(marks)
    }
  }
}
