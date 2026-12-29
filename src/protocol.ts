// worker와 패널이 주고받는 자료. 시각은 모두 ms, 길이는 모두 분이다.
import type { FeedbackPage, FeedbackState } from './feedback'
import type { SignInState } from './signin'
import type { Span } from './steps'
import type { AppInfo } from './update'

export type Eta =
  | { kind: 'range'; low: number; high: number } // 지금부터 남은 분
  | { kind: 'overdue'; at: number } // 마지막 단계가 예상 시각을 넘김. at은 원래 예상한 시각
  | { kind: 'finishing' } // 모든 단계가 끝났지만 항목은 열려 있음
  | { kind: 'unknown' } // 단계나 예상 시간이 없음

export type StepState = 'done' | 'now' | 'left'

export type Labels = {
  /** 봇 이름. 다른 컴퓨터의 봇이면 「쭈비서(윈도우)」, 두 이름이 같으면 「윈도우」 */
  bot: string
  /** 그림을 찾을 봇 id. 다른 컴퓨터의 봇도 넣는다(0.9.2). 모르면 null */
  botId: string | null
  /** 알 수 없으면 빈 목록 */
  projects: string[]
  /**
   * 0.9.10 작업 현황 프로젝트 목록과 필터에 쓰는 이름. projects 가운데 그 작업이 속한 컴퓨터의 Orca에 등록된 이름만 남긴다.
   * 그 컴퓨터의 등록 목록을 읽지 못했으면 projects 그대로다. projects가 있는데 비었으면 「기타」다. 없으면 projects를 쓴다
   */
  listed?: string[]
}

/**
 * 대화를 열 곳. item은 항목을 맡은 봇의 대화, chat은 그 대화를 이 컴퓨터에서 연다. computer면 그 컴퓨터에서 봐야 한다.
 * remote는 다른 컴퓨터 봇의 답 대기 항목으로, 누르면 이 컴퓨터의 Orca에 그 항목을 연다(0.9.2). 열지 못하면 name에서 확인한다
 */
export type AnswerAt =
  | { kind: 'item' }
  | { kind: 'chat' }
  | { kind: 'computer'; name: string }
  | { kind: 'remote'; name: string }
  | { kind: 'none' }

export type OpenTask = {
  id: string
  title: string
  status: 'planned' | 'in_progress' | 'waiting' | 'needs_you'
  labels: Labels
  /** estimate는 단계 줄에 적힌 예상 시간(분). 적지 않았으면 null */
  steps: { name: string; state: StepState; estimate: number | null }[]
  eta: Eta
  lateMinutes: number | null
  /** 일한 시간(답을 기다린 시간은 뺌). 시작 전이면 null */
  minutes: number | null
  waitsOn: string | null
  question: string | null
  askedAt: number | null
  /** 주인이 앞 질문에 답한 뒤 봇이 다시 물었으면 그 답의 시각. 아니면 null */
  answeredAt: number | null
  /** 답을 기다리는 일이 아니면 null */
  answerAt: AnswerAt | null
  /** 답을 기다리는 일의 질문 열쇠(마지막 needs_you 사건과 지금 질문). 아니면 null. 「답했음」 표시를 이 열쇠에 묶는다 */
  askKey: string | null
  /** 주인이 이 컴퓨터에서 「답했음」을 눌러 「남은 작업」으로 내린 답 대기 작업(0.9.6). Orca 항목 상태는 그대로 needs_you다 */
  answered: boolean
  /** Orca 항목 번호. 카드 제목 앞에 보이고 답글 머리말에 넣는다. 번호는 컴퓨터마다 따로 매겨진다 */
  number: number
  /** 답글 글 칸을 열 수 없는 까닭(봇을 모름, 끊긴 컴퓨터). 열 수 있으면 null */
  replyBlocked: string | null
  /** 카드를 누르면 맡은 봇의 대화를 열 곳 */
  chatAt: AnswerAt
  ai: Ai
  /** 이 작업에 맡긴 워커. 맡긴 적이 없으면 빈 목록 */
  workers: CardWorker[]
  /** 설명의 「선행:」 줄에 적힌, 먼저 끝나야 하는 작업의 id. 적힌 순서이고 찾지 못한 번호는 뺀다 */
  after: string[]
  /**
   * 대표 카드에 묶인, 이 지시를 넘겨받아 실행한 항목(src/represent.ts). 묶인 것이 없으면 빈 목록.
   * 이 항목들은 남은 작업·끝낸 작업에 따로 나오지 않고, 진행률·단계·예상 종료는 이것들로 센다
   */
  members: Member[]
  /** 대표 카드의 「추가 전달」 줄. 같은 봇이 같은 대화에서 같은 실행 항목으로 다시 넘긴 항목. 없으면 빈 목록 */
  extras: Extra[]
  /** 대표 카드일 때 대표 항목 자신의 실제 상태(닫혔으면 null). status는 실행 항목까지 본 화면용 상태다. 대표 카드가 아니면 null */
  ownStatus: OpenTask['status'] | null
  /** 대표 카드의 항목 자체는 닫혔지만 묶인 실행 항목이 남아 카드가 남았으면 true. 항목 상태는 그대로다 */
  closed: boolean
  /** 대표 카드에 묶인 실행 항목이 답을 기다려 「내 답을 기다리는 일」에 따로 나온 것이면 그 대표 카드. 아니면 null */
  rep: { id: string; number: number; title: string; bot: string } | null
  /** 0.9.11 이 컴퓨터에서 「완료로 종료」·「취소로 종료」를 눌러 봇에게 닫기를 요청했지만 아직 열린 항목. 요청하지 않았으면 없음 */
  stopAsked?: import('./stop').StopKind
}

/** 대표 카드의 「추가 전달」 한 줄. folded면 따로 카드·완료 이력에 두지 않은 것이다 */
export type Extra = {
  id: string
  number: number
  title: string
  bot: string
  status: OpenTask['status'] | 'done'
  closedAt: number | null
  folded: boolean
}

/** 대표 카드에 묶인 실행 항목 하나. 끝났으면 task는 끝난 시각으로 계산한 것이고 closedAt이 있다 */
export type Member = { task: OpenTask; closedAt: number | null }

/** 카드의 워커 줄 하나. Orca가 알려 주지 않은 값은 null이고 화면은 그 칸만 뺀다 */
export type CardWorker = {
  /** dispatch id */
  id: string
  title: string
  outcome: Outcome
  startedAt: number | null
  endedAt: number | null
  agent: string | null
  model: string | null
  /** 작업 공간 이름 */
  workspace: string | null
  /** 이 컴퓨터의 Orca에서 열 수 있는지 */
  openable: boolean
}

export type DoneTask = {
  id: string
  /** Orca 항목 번호 */
  number: number
  /** 답글 글 칸을 열 수 없는 까닭. 열 수 있으면 null */
  replyBlocked: string | null
  title: string
  labels: Labels
  closedAt: number
  minutes: number | null
  /** 대표 카드로 묶여 함께 끝난 실행 항목 수. 묶인 것이 없으면 없음 */
  memberCount?: number
}

/** 항목은 없지만 사람을 기다리는 봇의 대화. 질문인지 권한 승인인지는 알 수 없다 */
export type WaitingChat = {
  id: string
  title: string | null
  labels: Labels
  answerAt: AnswerAt
}

/** 항목 없이 대화에서 일하는 봇이나 항목 없이 도는 워커(worker가 있음). 단계가 없어 진행률과 예상 시각에서 뺀다. answerAt은 대화를 열 곳이다 */
export type WorkingChat = {
  id: string
  /** 마지막 요청의 첫 줄. 없으면 대화 제목. 워커 카드는 맡긴 일의 이름 */
  title: string
  labels: Labels
  answerAt: AnswerAt
  ai: Ai
  /** 0.9.12 이 컴퓨터에서 종료를 요청했지만 아직 일하는 대화 */
  stopAsked?: import('./stop').StopKind
  /** 0.9.52 항목 없이 도는 워커의 카드에만 있음. 봇과 대화는 그 워커를 맡긴 것이다 */
  worker?: LooseWorker
  /** 답글과 종료를 할 수 없는 까닭(맡긴 봇을 모름). 할 수 있으면 null이거나 없음 */
  replyBlocked?: string | null
  /** 이 워커를 맡긴 봇 대화(Board.parentChats의 id). 맡긴 대화를 모르거나 봇의 대화가 아니면 없음 */
  parent?: string
}

/**
 * 항목 없이 도는 워커를 맡긴 봇 대화. 워커 카드를 묶는 부모 자리로만 보이고 어느 수에도 넣지 않는다(일은 workingChats의 워커로 센다).
 * 확인이 필요한 대화면 waitingChats에도 있고, 수는 거기서만 센다
 */
export type ParentChat = Pick<WorkingChat, 'id' | 'title' | 'labels' | 'answerAt' | 'ai' | 'stopAsked'> & {
  /** closed는 대화가 열려 있지 않음(agent list에 없음), unknown은 읽지 못함 */
  state: 'working' | 'check' | 'idle' | 'closed' | 'unknown'
  /** 대화도 일하는 중이고 그 일이 진행 중 항목의 것이 아님. 종료 단추를 둔다 */
  chatWork: boolean
}

export type LooseWorker = {
  /** dispatch id */
  id: string
  startedAt: number | null
  /** agent list의 상태(working, blocked, waiting, done). 터미널 워커처럼 모르면 null */
  state: string | null
  /** 맡긴 봇의 대화도 일하는 중인지. 그 대화의 카드를 따로 두지 않는 대신 적는다 */
  chatBusy: boolean
}

/** 항목 없이 맡긴 워커가 잘 끝난 일. 끝낸 항목과 따로 세고 따로 보인다 */
export type DoneWorker = { id: string; title: string; labels: Labels; startedAt: number | null; closedAt: number }

/** 0.9.53 업무 보고 요청을 보낸 결과. computer는 다른 컴퓨터의 봇이면 그 이름 */
export type WorkReportSent = { bot: string; computer: string | null; queued: boolean }

export type OfflineComputer = {
  name: string
  /** done에 넣은 이 컴퓨터의 끝낸 작업을 읽은 시각. 읽은 적이 없으면 null */
  doneReadAt: number | null
}

export type Board = {
  readAt: number
  open: OpenTask[]
  waitingChats: WaitingChat[]
  /** 진행 중 항목과 이어지지 않은, 일하는 봇의 대화와 항목 없이 도는 워커 */
  workingChats: WorkingChat[]
  /** workingChats의 워커를 맡긴 봇 대화 */
  parentChats?: ParentChat[]
  /** 연결은 됐지만 기다리는 대화를 다 읽지 못한 컴퓨터 */
  chatsUnread: string[]
  /** 0.9.52 연결은 됐지만 일하는 워커를 읽지 못한 컴퓨터 */
  workersUnread?: string[]
  /** 이번 주(월요일 0시부터) 끝낸 작업, 최근 순 */
  done: DoneTask[]
  /** 이번 주에 끝난, 항목 없이 맡긴 워커. 최근 순. 항목에 이어진 워커는 넣지 않는다 */
  doneWorkers?: DoneWorker[]
  /** doneWorkers를 아직 다 읽지 못한 컴퓨터. 다음 읽기가 이어 읽는다 */
  doneWorkersUnread?: string[]
  /** 연결되지 않아 읽지 못한 컴퓨터 */
  offline: OfflineComputer[]
}

/** 봇의 그림. image는 data: 주소다 */
export type Avatar = { image: string } | { emoji: string }

/** 쓴 비율(0~100)과 풀리는 시각 */
export type UsageWindow = { used: number; resetsAt: number | null }

/** 한 기간의 제한. kind가 session이면 단기 제한(보통 5시간)이고, model이면 그 모델만의 제한이다 */
export type UsageLimit = {
  name: string
  kind: 'session' | 'weekly' | 'model' | 'monthly'
  /** Orca가 값을 주지 않았으면 null */
  window: UsageWindow | null
}

/** 이 컴퓨터의 한 AI 계정 사용량. 계정은 화면에 보일 이메일(account)만 넣고 저장하지 않는다 */
export type Usage = {
  /** Orca가 부르는 AI 이름(claude, codex 등) */
  agent: string
  /** Orca가 값을 받은 시각. 읽은 적이 없으면 null */
  updatedAt: number | null
  /** 이번에 새 값을 읽지 못함. 나머지는 마지막으로 읽은 값이다 */
  failed: boolean
  limits: UsageLimit[]
  /** 제한을 넘은 뒤의 추가 요금. 꺼져 있으면 null */
  extra: { spent: number | null; limit: number | null; currency: string } | null
  /** 0.9.0 사용량 숫자를 읽은 계정의 이메일(화면에만 보임). 모르면 null */
  account: string | null
}

/**
 * 0.9.15 한 컴퓨터의 Orca에 등록된 AI 계정 하나(쓰지 않는 계정과 시스템 기본 계정 포함). 이메일과 원본 계정 id, 0.9.16부터 계정 id는 연결된 컴퓨터와 주고받는다
 */
export type AiAccount = {
  /** claude 또는 codex */
  agent: string
  /** 이 컴퓨터의 `orca account select --account` 값. 시스템 기본이면 'system'. 다른 컴퓨터에서 받은 값은 그 컴퓨터의 id이며, 0.9.15 이하가 보낸 것은 null */
  id: string | null
  email: string | null
  /** Orca가 계정을 구분하는 원본 id. Claude는 organizationUuid(org), Codex는 providerAccountId(provider)·workspaceAccountId(workspace) */
  org: string | null
  provider: string | null
  workspace: string | null
  /** Codex 작업 공간 이름(Team, Personal 등). 모르면 null */
  plan: string | null
  /** 그 AI의 시스템 기본 로그인 */
  system: boolean
  /** 그 컴퓨터에서 새로 시작하는 그 AI가 쓰는 계정 */
  active: boolean
  /** 다시 로그인해야 씀 */
  needsSignIn: boolean
  /** 그 계정의 사용량. Orca가 값을 받지 못했으면 null */
  usage: Pick<Usage, 'updatedAt' | 'failed' | 'limits' | 'extra'> | null
  /** 0.9.20 다른 컴퓨터의 시스템 기본 계정이 메일 없이 와서 그 컴퓨터가 전에 보낸 메일·원본 id로 채웠으면 그 값을 받은 시각 */
  recalledAt?: number
}

/**
 * 이 컴퓨터에서 쓰는 AI들의 사용량. failed는 명령 자체가 실패했다는 뜻이다.
 * accounts는 0.9.15부터 있다. 그보다 옛 판 컴퓨터에서 받은 값에는 없다
 */
export type UsageReport = { failed: boolean; ais: Usage[]; accounts?: AiAccount[] }

/** 0.9.15 계정 전환 확인 줄에 쓰는 값 */
export type AccountTargets = {
  /** 고른 계정의 사용률이 이 값(%) 이상이면 되돌아갈 수 있다고 경고한다(설정 switchWarn) */
  warn: number
  /** 연결된 컴퓨터마다 전환을 부탁할 수 있는 봇. 이름순 */
  bots: { computer: string; bots: { id: string; name: string }[] }[]
  /** 이 컴퓨터에서 일하거나 답을 기다리는 대화·워커 수(AI마다). 읽지 못하면 null */
  running?: Record<string, number> | null
}

/** 0.9.2 연결된 컴퓨터 하나의 사용량. 그 컴퓨터의 보드가 남긴 기록에서 읽는다(src/remoteusage.ts) */
export type RemoteUsage = {
  /** 보드가 쓰는 컴퓨터 이름(카드의 ai.computer와 같음) */
  computer: string
  /** 0.9.31 그 컴퓨터가 알린 시스템 설정 이름(조직도에 씀). 0.9.30 이하이거나 아직 받지 못했으면 없음 */
  name?: string
  /** ok: 받은 값 / stale: 남긴 지 45분이 넘음 / none: 그 컴퓨터가 남긴 값이 없음(0.9.1 이하이거나 아직) / offline: 기록을 읽지 못함 */
  state: 'ok' | 'stale' | 'none' | 'offline'
  /** 그 컴퓨터가 값을 남긴 시각. 받은 적이 없으면 null */
  at: number | null
  /** 마지막으로 받은 값. 받은 적이 없으면 null */
  report: UsageReport | null
}

/** 작업을 실제로 하고 있는 AI 하나. Orca가 알려 준 값만 담고, 모르면 null이다 */
export type Runner = {
  /** Orca가 부르는 AI 이름(claude, codex 등) */
  agent: string | null
  model: string | null
  /** 추론 강도(low, medium, high 등) */
  effort: string | null
  /** 실제 실행값이 없어 설정값을 담았으면 true */
  configured: boolean
}

/**
 * 작업을 하고 있는 AI. runners가 비었으면 일하는 워커가 없거나 읽지 못한 것이다(unread가 true면 읽지 못함).
 * computer는 다른 컴퓨터의 작업일 때 그 이름이다. 그 컴퓨터의 사용량은 읽지 못하므로 이 컴퓨터 값을 붙이지 않는다
 */
export type Ai = { computer: string | null; runners: Runner[]; unread: boolean }

export type Outcome = 'running' | 'succeeded' | 'failed' | 'stopped'

/** 타임라인 한 줄. title은 한 줄짜리 글, text는 펼쳐야 보이는 전문(title과 같으면 null) */
/** of는 이 기록이 속한 일(워커의 dispatch id, 단계의 key, 질문의 사건 id). 시작과 끝을 이것으로 짝짓는다. 속한 일이 없으면 없음 */
export type Entry = { at: number; title: string; text: string | null; of?: string } & (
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

/** 항목 없는 일의 대시보드가 항목 대신 보이는 값. Orca가 준 것만 담고 모르면 null이다 */
export type LooseDetail = {
  kind: 'worker' | 'chat'
  /**
   * working: 지금 차례를 도는 중 / check: 사람을 기다림 / idle: 차례를 마치고 쉼(일이 끝났다는 뜻은 아님) /
   * ended: 워커가 끝났거나 대화가 닫힘 / unknown: Orca가 알려 주지 않음
   */
  state: 'working' | 'check' | 'idle' | 'ended' | 'unknown'
  /** 끝난 워커의 결과 */
  outcome: Outcome | null
  /** 마지막으로 활동한 시각. 일이나 지금 상태를 시작한 시각이 아니다 */
  activeAt: number | null
  /** 마지막으로 한 말 */
  said: string | null
  /** 워커가 스스로 남긴 진행 메모와 그 시각 */
  note: { text: string; at: number | null } | null
  /** 새로 읽지 못해 마지막으로 읽은 내용을 그대로 준 것 */
  stale: boolean
}

export type TaskDetail = {
  /** 항목 없는 대화나 워커의 것일 때만 있음. 그때 startedAt은 워커를 맡긴 시각이고, 대화면 null이다 */
  loose?: LooseDetail
  /** 이 자료를 계산한 시각. 상자와 값이 같도록 마지막으로 읽은 현황의 시각을 쓴다 */
  readAt: number
  task: OpenTask
  /** 끝난 작업이면 끝난 시각. 그때 readAt도 이 시각이다 */
  closedAt: number | null
  /** 시작 전이면 null */
  startedAt: number | null
  /** 주인의 답을 기다린 시간 */
  waitedMinutes: number
  /** 답을 기다린 구간. 지금도 기다리면 to가 null이다 */
  waits: { from: number; to: number | null }[]
  /** 단계가 진행 중이던 구간. minutes는 답 대기를 뺀 시간 */
  spans: (Span & { minutes: number })[]
  /** 아직 시작하지 않은 단계 */
  left: { name: string; estimate: number | null }[]
  /** id는 dispatch id. 카드의 워커 줄에서 대시보드를 열면 그 막대를 강조한다. 도는 중이 아닌데 to가 null이면 끝난 시각을 모른다 */
  workers: { id: string; title: string; from: number; to: number | null; outcome: Outcome }[]
  /** 기록을 읽지 못해 맡긴 시각도 모르는 워커 */
  untimed: { id: string; title: string }[]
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
export type Spending = {
  workers: number
  /** 사용량을 알 수 없는 워커. 0으로 세지 않고 까닭을 적는다 */
  missing: { title: string; reason: string }[]
  /** 하위 에이전트 일부를 어느 일에 썼는지 몰라 덜 센 워커 수 */
  partial: number
  /** 읽지 못한 기록 폴더와 파일 수. 이 일의 것인지는 알 수 없다 */
  unread: number
  /** 다른 작업에도 연결된 워커 수 */
  shared: number
  models: ModelUsage[]
  /** 요금표를 확인한 날 */
  pricedOn: string
}

/** 0.9.55 이 플러그인만의 설정(src/options.ts) */
export type Options = {
  version: 1
  /** 0.9.56 화면과 봇에게 보내는 글의 언어(src/language.ts) */
  language: 'auto' | 'ko' | 'en'
  /** 이 컴퓨터의 AI 계정과 사용량을 연결된 컴퓨터가 읽게 남기는지 */
  shareUsage: boolean
  /** 한 주를 시작하는 요일 */
  weekStart: 'mon' | 'sun'
  /** 「새 폴더 자동 등록」이 볼 폴더. 비었으면 ~/workspace */
  watchDir: string
  /** 조직도에 놓을 팀 순서. 여기 없는 팀은 그 뒤에 가나다순 */
  teamOrder: string[]
  /** 조직도 맨 위에 놓고 다른 팀을 아래에 이을 팀. 비었으면 모든 팀을 나란히 둔다 */
  topTeam: string
  /** 지침 문안 파일이 없을 때 기본 지침에 더할 것(src/office/soul.ts의 GUIDE_EXTRAS) */
  guideExtras: string[]
  /** 봇 id마다 조직도에 보일 팀과 짧은 소개. 없으면 이름의 [팀]과 SOUL.md 첫 문단을 쓴다 */
  bots: Record<string, { team?: string; intro?: string }>
}

export type OptionsView = {
  options: Options
  /** 고를 수 있는 기본 지침 */
  extras: { id: string; label: string }[]
  /** team은 이름에서 읽은 팀 */
  bots: { id: string; name: string; computer: string | null; team: string | null }[]
}

declare module 'orca' {
  interface PluginRequests {
    'board.read': { input: null; output: Board }
    /** 0.9.55 맨 위 「설정」 */
    'options.read': { input: null; output: OptionsView }
    /** 0.9.56 패널이 Orca의 언어를 알리고 쓸 언어를 받는다 */
    'lang.read': { input: { locale: string }; output: import('../panel/i18n.js').Lang }
    'options.write': { input: Options; output: Options }
    /** 0.9.6 답 대기 카드에 「답했음」 표시를 달거나(on) 푼다. 이 컴퓨터의 플러그인 저장소에만 적고 항목은 바꾸지 않는다 */
    'answered.set': { input: { id: string; on: boolean }; output: null }
    /** 답글 아이콘의 글 칸에서 「보내기」. 항목이면 [항목 #N에 이어서]를 앞에 붙여 그 대화에 보내고, 이 컴퓨터의 대화면 채팅창에 연다 */
    'reply.send': { input: { id: string; text: string }; output: import('./reply').ReplyResult }
    /** 0.9.11 「완료로 종료」·「취소로 종료」. 그 항목의 살아 있는 워커를 멈춘 뒤 담당 봇에게 항목을 닫으라고 보낸다. 항목은 봇이 닫는다. 0.9.12부터 일하는 대화 작업 카드는 그 대화가 맡긴 워커를 멈추고 그 대화에 종료를 알린다. 실패하면 어디까지 했는지 던진다 */
    'task.stop': { input: { id: string; kind: import('./stop').StopKind }; output: import('./stop').StopResult }
    /** 봇마다 한 번만 묻는다. 그림을 찾지 못하면 null */
    'avatar.read': { input: { id: string }; output: Avatar | null }
    /** 이 컴퓨터에서 쓰는 AI가 없으면 ais가 빈 목록 */
    'usage.read': { input: null; output: UsageReport }
    /** 0.9.2 연결된 컴퓨터마다 그 컴퓨터가 남긴 사용량 */
    'usage.remote': { input: null; output: RemoteUsage[] }
    /** 0.9.15 AI 사용량 탭의 계정 전환 확인 줄: 경고 기준과 다른 컴퓨터마다 부탁할 봇 */
    'account.targets': { input: null; output: AccountTargets }
    /** 0.9.15 이 컴퓨터에서 새로 시작하는 그 AI의 계정을 바꾸고(`orca account select`) 사용량을 다시 읽는다. 실패하면 까닭을 던진다 */
    'account.select': { input: { agent: string; id: string }; output: UsageReport }
    /** 0.9.15 다른 컴퓨터의 봇에게 그 컴퓨터의 계정을 바꿔 달라고 부탁한다. 바꾸지는 않는다 */
    'account.ask': {
      input: { computer: string; botId: string; account: Pick<AiAccount, 'agent' | 'email' | 'org' | 'provider' | 'workspace' | 'system'> }
      output: { queued: boolean }
    }
    /** 이 컴퓨터에 계정을 추가하거나(id null) 그 계정에 다시 로그인한다. 바로 답하고, 진행과 결과는 account.flow로 알린다(src/signin.ts) */
    'account.signIn': { input: { agent: string; id: string | null }; output: null }
    'account.cancel': { input: null; output: null }
    'account.flow': { input: null; output: SignInState }
    /** 이 컴퓨터에 등록한 계정 하나를 지우고 사용량을 다시 읽는다. 패널은 확인을 받은 뒤에만 부른다 */
    'account.remove': { input: { agent: string; id: string }; output: UsageReport }
    /** 0.9.28 조직 탭: 다른 컴퓨터 봇에게 주인이 고친 SOUL.md·MEMORY.md 글을 반영해 달라고 부탁한다(src/remoteguide.ts). 쓰지는 않는다 */
    'guide.ask': { input: { computer: string; botId: string; file: 'SOUL.md' | 'MEMORY.md'; text: string }; output: { queued: boolean } }
    /** 0.9.53 그 봇의 Home 채팅에 업무 보고 요청을 보낸다(src/workreport.ts). all이면 모든 봇의 업무이고 botId는 총괄 팀장이다. 3분 안에 같은 요청은 보내지 않고 던진다 */
    'report.ask': { input: { botId: string; all: boolean }; output: WorkReportSent }
    /** 작업의 요약과 타임라인. 마지막으로 읽은 현황이 오래됐으면 현황부터 다시 읽는다 */
    'task.read': { input: { id: string }; output: TaskDetail }
    /** 대화 기록 파일을 훑으므로 대시보드를 열 때와 누를 때만 부른다 */
    'task.usage': { input: { id: string }; output: Spending }
    /** 작업의 대시보드를 Orca 브라우저 탭에 연다(0.9.59. 열지 못하면 기본 브라우저). 실패하면 까닭을 던진다 */
    'task.open': { input: { id: string; worker?: string }; output: null }
    /** 「남은 작업」 옆 「흐름 보기」. 모든 봇의 남은 작업을 선행 순서의 열로 놓은 화면을 Orca 브라우저 탭에 연다. 0.9.39 computer를 주면 그 컴퓨터 봇의 작업만 보인다(서버 대시보드) */
    'flow.open': { input: { computer: string } | null; output: null }
    /** 0.9.39 이 컴퓨터의 Orca에 페어링된 서버의 화면 이름. 주소와 페어링 값은 넘기지 않는다 */
    'servers.read': { input: null; output: string[] }
    /** 0.9.30 조직 탭 「조직도」. 팀·직책·직원을 선으로 이은 화면을 Orca 브라우저 탭에 연다. 누를 때마다 새로 연다 */
    'orgchart.open': { input: null; output: null }
    /** 0.9.30 조직도가 읽는 직원 자료(src/orgchart.ts). 연결되지 않은 컴퓨터의 봇은 뺀다 */
    'org.chart': { input: null; output: import('./orgchart').Chart }
    /** 워커 줄을 누름. 그 워커의 작업 공간(살아 있는 터미널 워커면 그 터미널)을 Orca에 띄운다. 실패하면 까닭을 던진다 */
    'worker.open': { input: { id: string; worker: string }; output: null }
    /** 「채팅」 단추. 작업을 맡은 봇의 대화를 가운데 화면에 연다. 항목은 그 항목을 만든 대화, 모르면 봇의 홈 대화. 실패하면 까닭을 던진다 */
    'chat.open': { input: { id: string }; output: null }
    /** 다른 컴퓨터 봇의 답 대기 항목을 이 컴퓨터의 Orca에 연다. 답을 보내지는 않는다 */
    'answer.open': { input: { id: string }; output: null }
    /** 0.9.0 오른쪽 위 이름·버전(매니페스트 값)과 자동 업데이트 상태 */
    'app.info': { input: null; output: AppInfo }
    /** 0.9.0 상태를 누름: 지금 최신 릴리스를 확인하고, 새 버전이면 설치 규칙대로 설치함 */
    'update.check': { input: null; output: AppInfo }
    /** 「불편한 점 보내기」(src/feedback.ts). 지금 상태만 준다. 쓰던 글과 로그인은 feedback.open이 읽는다 */
    'feedback.read': { input: null; output: FeedbackState }
    /** 입력창을 엶 */
    'feedback.open': { input: null; output: FeedbackState }
    /** 쓰던 글을 플러그인 저장소에 남긴다 */
    'feedback.draft': { input: { title: string; body: string }; output: null }
    /** 보내기를 시작한다. 진행과 결과는 패널 이벤트 feedback으로 온다. again은 등록됐는지 모르는 글을 그래도 다시 보냄 */
    'feedback.send': { input: { title: string; body: string; again: boolean }; output: null }
    'feedback.cancel': { input: null; output: FeedbackState }
    /** 입력창을 닫음. 로그인 중이면 취소한다 */
    'feedback.close': { input: null; output: FeedbackState }
    /** 「등록됐으니 글 지우기」 */
    'feedback.clear': { input: null; output: FeedbackState }
    'feedback.signOut': { input: null; output: FeedbackState }
    /** 정해 둔 GitHub 페이지를 플러그인이 도는 컴퓨터의 Orca 브라우저 탭에 연다(0.9.61. 열지 못하면 기본 브라우저). 실패하면 주소가 든 까닭을 던진다 */
    'feedback.visit': { input: { page: FeedbackPage }; output: null }
    /** 로그인 코드를 플러그인이 도는 컴퓨터의 클립보드에 넣는다 */
    'feedback.copy': { input: null; output: null }
  }
  interface PluginPanelEvents {
    /** 0.9.0 업데이트 상태가 바뀜 */
    'app.info': AppInfo
    /** 「불편한 점 보내기」의 상태가 바뀜 */
    feedback: FeedbackState
    /** 계정 추가·다시 로그인의 상태가 바뀜 */
    'account.flow': SignInState
  }
}
