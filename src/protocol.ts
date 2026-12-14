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

export type Outcome = 'running' | 'succeeded' | 'failed' | 'stopped'

/** 타임라인 한 줄. title은 한 줄짜리 글, text는 펼쳐야 보이는 전문(title과 같으면 null) */
export type Entry = { at: number; title: string; text: string | null } & (
  | { kind: 'made' | 'status' }
  | { kind: 'comment' | 'answer'; by: string }
  | { kind: 'question'; open: boolean }
  | { kind: 'step_start'; estimate: number | null }
  /** minutes는 답 대기를 뺀 시간. 시작 기록이 없으면 null */
  | { kind: 'step_done'; estimate: number | null; minutes: number | null }
  | { kind: 'worker_start'; model: string | null }
  /** title은 맡은 일, result는 보고의 제목 */
  | { kind: 'worker_end'; outcome: Outcome; minutes: number | null; result: string | null }
)

/** 자료로 판별되는 것만 담는다. 답을 받은 질문은 문제가 아니므로 open이 false다 */
export type Issue = { at: number; title: string } & (
  | { kind: 'worker_failed' }
  | { kind: 'step_late'; estimate: number; minutes: number }
  | { kind: 'question'; open: boolean; answer: string | null; minutes: number }
)

export type TaskDetail = {
  /** 이 자료를 계산한 시각. 상자와 값이 같도록 마지막으로 읽은 현황의 시각을 쓴다 */
  readAt: number
  task: OpenTask
  /** 시작 전이면 null */
  startedAt: number | null
  /** 주인의 답을 기다린 시간 */
  waitedMinutes: number
  issues: Issue[]
  timeline: Entry[]
  /** 워커 기록을 읽지 못했으면 true. 타임라인에서 워커가 빠질 수 있다 */
  workersUnread: boolean
}

export type Tokens = {
  input: number
  write5m: number
  write1h: number
  read: number
  output: number
}

export type ModelUsage = {
  name: string
  tokens: Tokens
  /** 달러. 요금을 모르는 모델이면 null */
  cost: Tokens | null
}

/** 워커가 쓴 양. 봇이 대화에서 쓴 양은 나눌 수 없어 넣지 않는다 */
export type Usage = {
  workers: number
  /** 사용량을 알 수 없는 워커. 0으로 세지 않고 까닭을 적는다 */
  missing: { title: string; reason: string }[]
  /** 하위 에이전트 일부를 어느 일에 썼는지 몰라 덜 센 워커 수 */
  partial: number
  /** 다른 작업에도 연결된 워커 수 */
  shared: number
  models: ModelUsage[]
  /** 요금표를 확인한 날 */
  pricedOn: string
}

declare module 'orca' {
  interface PluginRequests {
    'board.read': { input: null; output: Board }
    /** 마지막으로 읽은 현황에 있는 작업의 요약과 타임라인 */
    'task.read': { input: { id: string }; output: TaskDetail }
    /** 대화 기록 파일을 훑으므로 팝업을 열 때만 부른다 */
    'task.usage': { input: { id: string }; output: Usage }
    /** 작업의 타임라인을 가운데 탭에 연다. 실패하면 까닭을 던진다 */
    'task.open': { input: { id: string }; output: null }
    /** 탭에서 보기 전의 화면으로 돌아간다. 돌아갈 곳을 모르면 canReturn이 false다 */
    'task.return': { input: null; output: null }
    'task.canReturn': { input: null; output: boolean }
    /** 답을 기다리는 항목의 카드나 기다리는 대화를 Orca 화면에 연다. 실패하면 까닭을 던진다 */
    'asking.open': { input: { id: string }; output: null }
  }
  interface PluginPanelEvents {
    /** 열려 있는 탭이 보여 줄 작업이 바뀜 */
    'task.changed': { id: string }
  }
}
