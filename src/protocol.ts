// worker와 패널이 주고받는 자료. 시각은 모두 ms, 길이는 모두 분이다.
export type Eta =
  | { kind: 'range'; low: number; high: number } // 지금부터 남은 분
  | { kind: 'overdue'; at: number } // 마지막 단계가 예상 시각을 넘김. at은 원래 예상한 시각
  | { kind: 'finishing' } // 모든 단계가 끝났지만 항목은 열려 있음
  | { kind: 'unknown' } // 단계나 예상 시간이 없음

export type StepState = 'done' | 'now' | 'left'

export type Labels = {
  /** 봇 이름. 다른 컴퓨터의 봇이면 「쭈비서(윈도우)」, 두 이름이 같으면 「윈도우」 */
  bot: string
  /** 알 수 없으면 빈 목록 */
  projects: string[]
}

/** 답할 곳. chat이면 이 컴퓨터에서 대화를 열 수 있고, computer면 그 컴퓨터에서 봐야 한다 */
export type AnswerAt = { kind: 'chat' } | { kind: 'computer'; name: string } | { kind: 'none' }

export type OpenTask = {
  id: string
  title: string
  status: 'planned' | 'in_progress' | 'waiting' | 'needs_you'
  labels: Labels
  steps: { name: string; state: StepState }[]
  eta: Eta
  lateMinutes: number | null
  /** 일한 시간(답을 기다린 시간은 뺌). 시작 전이면 null */
  minutes: number | null
  waitsOn: string | null
  question: string | null
  askedAt: number | null
  /** 답을 기다리는 일이 아니면 null */
  answerAt: AnswerAt | null
}

export type DoneTask = {
  id: string
  title: string
  labels: Labels
  closedAt: number
  minutes: number | null
}

export type OfflineComputer = {
  name: string
  /** done에 넣은 이 컴퓨터의 끝낸 작업을 읽은 시각. 읽은 적이 없으면 null */
  doneReadAt: number | null
}

export type Board = {
  readAt: number
  open: OpenTask[]
  /** 이번 주(월요일 0시부터) 끝낸 작업, 최근 순 */
  done: DoneTask[]
  /** 연결되지 않아 읽지 못한 컴퓨터 */
  offline: OfflineComputer[]
}

declare module 'orca' {
  interface PluginRequests {
    'board.read': { input: null; output: Board }
    /** 답을 기다리는 일의 대화를 Orca 화면에 연다. 실패하면 까닭을 던진다 */
    'chat.open': { input: { id: string }; output: null }
  }
}
