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
  /** 그림을 찾을 봇. 이 컴퓨터의 봇이 아니면 null */
  botId: string | null
  /** 알 수 없으면 빈 목록 */
  projects: string[]
}

/** 답할 곳. item은 항목 카드, chat은 대화를 이 컴퓨터에서 연다. computer면 그 컴퓨터에서 봐야 한다 */
export type AnswerAt =
  | { kind: 'item' }
  | { kind: 'chat' }
  | { kind: 'computer'; name: string }
  | { kind: 'none' }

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

/** 항목은 없지만 사람을 기다리는 봇의 대화. 질문인지 권한 승인인지는 알 수 없다 */
export type WaitingChat = {
  id: string
  title: string | null
  labels: Labels
  answerAt: AnswerAt
}

export type OfflineComputer = {
  name: string
  /** done에 넣은 이 컴퓨터의 끝낸 작업을 읽은 시각. 읽은 적이 없으면 null */
  doneReadAt: number | null
}

export type Board = {
  readAt: number
  open: OpenTask[]
  waitingChats: WaitingChat[]
  /** 연결은 됐지만 기다리는 대화를 다 읽지 못한 컴퓨터 */
  chatsUnread: string[]
  /** 이번 주(월요일 0시부터) 끝낸 작업, 최근 순 */
  done: DoneTask[]
  /** 연결되지 않아 읽지 못한 컴퓨터 */
  offline: OfflineComputer[]
}

/** 봇의 그림. image는 data: 주소다 */
export type Avatar = { image: string } | { emoji: string }

/** 쓴 비율(0~100)과 풀리는 시각 */
export type UsageWindow = { used: number; resetsAt: number | null }

/** 이 컴퓨터의 Claude 계정 사용량. 계정을 알아볼 수 있는 값은 넣지 않는다 */
export type Usage = {
  /** Orca가 값을 받은 시각. 읽은 적이 없으면 null */
  updatedAt: number | null
  /** 이번에 새 값을 읽지 못함. 나머지는 마지막으로 읽은 값이다 */
  failed: boolean
  session: UsageWindow | null
  weekly: UsageWindow | null
  /** Fable 모델만의 주간 제한 */
  fableWeekly: UsageWindow | null
  /** 제한을 넘은 뒤의 추가 요금. 꺼져 있으면 null */
  extra: { spent: number | null; limit: number | null; currency: string } | null
}

declare module 'orca' {
  interface PluginRequests {
    'board.read': { input: null; output: Board }
    /** 봇마다 한 번만 묻는다. 그림을 찾지 못하면 null */
    'avatar.read': { input: { id: string }; output: Avatar | null }
    /** Claude를 쓰지 않는 컴퓨터면 null */
    'usage.read': { input: null; output: Usage | null }
    /** 답을 기다리는 항목의 카드나 기다리는 대화를 Orca 화면에 연다. 실패하면 까닭을 던진다 */
    'asking.open': { input: { id: string }; output: null }
  }
}
