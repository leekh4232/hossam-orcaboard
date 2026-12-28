// 패널과 워커가 함께 읽는 계약. 자료 모양은 여기 한 곳에만 적는다.
// 팀장은 총괄 팀장 한 명이고 나머지는 팀원. 옛 팀장(lead) 지침 구간은 읽기만 함
export type Role = '총괄 팀장' | '팀원' | '팀장' | '그 밖'

export type Avatar = { image: string } | { emoji: string }

export type Bot = {
  /** Orca 봇 id. 그림을 id로 찾아 이름이 같은 다른 컴퓨터 봇과 섞이지 않게 함(0.9.1) */
  id: string
  name: string
  agent: string
  /** 0.9.5 이름이 아니라 SOUL.md의 사무실 지침 구간으로 정함(org.ts roleFromGuide). 읽지 못한 봇은 null. 다른 컴퓨터 봇은 0.9.40부터 그 컴퓨터가 남긴 상태 줄의 역할이고, 받지 못했으면 null */
  role: Role | null
  /** Orca가 저장한 실제 값(profile-state.db). null이면 Orca 기본값. 읽지 못하면 HOM 기록 */
  model: string | null
  effort: string | null
  paused: boolean
  /** 하는 일(bot list의 specialty = SOUL.md 첫 문단) */
  purpose: string
  /** 연결된 컴퓨터의 봇이면 그 컴퓨터의 화면 이름(작업 현황과 같은 이름). 이 컴퓨터 봇은 null(0.9.2) */
  computer: string | null
}

export type Automation = {
  id: string
  name: string
  bot: string | null
  agent: string | null
  /** 자동화에 따로 정한 모델·강도. 없으면 null(그 AI의 기본값) */
  model: string | null
  effort: string | null
  enabled: boolean
  /** AI를 바꿀 수 없는 까닭. 바꿀 수 있으면 null */
  locked: string | null
}

export type Org = { bots: Bot[]; automations: Automation[]; readAt: number }

export type ProjectRow = {
  id: string
  name: string
  path: string
  /** 홈 기준 경로(~/workspace/…). 다른 컴퓨터로 옮길 때 씀 */
  home: string
  kind: 'git' | 'folder'
  hidden: boolean
  /** 이 컴퓨터의 폴더인지. SSH 등으로 연결한 곳의 경로는 여기서 확인할 수 없다 */
  local: boolean
  /** 0.9.59 경로에 폴더가 없음(projects.read에서만 봄). 확인하지 못한 것은 false. 삭제·숨김 규칙에는 쓰지 않는다 */
  missing?: boolean
  lastUsedAt: number
  idleHours: number
  /** 미사용 시간이 기준을 넘고 보호 사유가 없음 */
  candidate: boolean
  /** 숨김·등록 해제 모두 막는 사유 */
  protections: string[]
  /** 등록 해제만 막는 사유 */
  unregisterBlocks: string[]
}

export type Projects = {
  rows: ProjectRow[]
  idleHours: number
  unregisterEnabled: boolean
  unregisterNote: string
  readAt: number
}

export type Action = 'hide' | 'unhide' | 'unregister'

export type PlanRow = { id: string; name: string; before: string; after: string; ok: boolean; reason: string }

export type Plan = { id: string; action: Action; rows: PlanRow[]; notes: string[]; createdAt: number }

export type Outcome = { name: string; ok: boolean; message: string }

export type Meter = {
  agent: string
  kind: 'session' | 'weekly' | 'monthly'
  /** 화면에 보일 기간 이름. 단기 한도는 Orca가 준 길이(「5시간」 등) */
  window: string
  usedPercent: number
  limit: number
  resetsAt: number | null
  warn: boolean
}

export type Usage = {
  meters: Meter[]
  /** 값을 읽지 못한 AI 이름 */
  missing: string[]
  workers: number
  workerLimit: number
  warnings: string[]
  readAt: number
  /** 0.9.0 AI 이름(Claude 등) 옆에 보일, 사용량을 읽은 계정의 이메일. 모르면 빠짐. 화면에만 보이고 저장하지 않음. 0.9.41 system은 시스템 기본 계정과 같은 계정인지 */
  accounts: { agent: string; email: string; system: boolean }[]
}

export type JournalAction =
  | 'hide'
  | 'unhide'
  | 'unregister'
  | 'reregister'
  | 'register'
  | 'bot-set'
  | 'automation-edit'
  | 'soul-apply'
  | 'soul-restore'
  | 'restore'
  | 'restore-undo'
  | 'backup-export'
  | 'worker-cleanup'
  | 'worker-cleanup-undo'
  | 'bot-copy'
  /** 봇 상세의 MEMORY.md 줄 더하기·지우기, 봇 도구(0.8.0). 되돌리기는 하지 않는다. 0.9.2에서 둘러보기를 뺌 */
  | 'memory-edit'
  | 'tool-add'
  | 'tool-rm'
  /** 0.8.9 켤 때 한 번: SOUL.md 구간 표시를 새 표시로(change는 soul, 되돌리지 않음), 자료 폴더 옮김 */
  | 'soul-markers'
  | 'data-move'
  /** 0.9.0 플러그인 자동 업데이트(이전·새 버전). 되돌리지 않음 */
  | 'plugin-update'

export type ModelChoice = { model: string | null; effort: string | null }

/** 봇·자동화·SOUL.md 변경의 전·후 값. 프로젝트 동작에는 없음 */
export type Change =
  | { kind: 'bot'; bot: string; before: ModelChoice | null; after: ModelChoice }
  | {
      kind: 'automation'
      id: string
      name: string
      /** 바꾸기 전 `automations show` 사본에서 뽑은 값. agent가 null이면 봇의 AI를 따름 */
      before: { agent: string | null; model: string | null; effort: string | null }
      after: { agent: string; model: string | null; effort: string | null }
      /** 바꾸기 전 `automations show --json` 사본 그대로(JSON 글) */
      snapshot: string
    }
  | {
      kind: 'soul'
      bot: string
      path: string
      /** 반영 전 SOUL.md 전체(되돌리기용 백업) */
      backup: string
      beforeHash: string
      afterHash: string
    }
  | { kind: 'register'; reused: boolean }
  | {
      kind: 'restore'
      /** 백업 폴더 */
      backup: string
      /** 복구 지점 폴더(적용 직전 이 컴퓨터 상태와 바꾸기 전 원본) */
      point: string
      steps: RestoreStep[]
    }
  /** dir: 만든 백업. 0.8.8부터 zip 파일 경로, 0.8.7까지는 폴더 경로 */
  | { kind: 'export'; dir: string; files: number; removed: number }
  | { kind: 'cleanup'; worktreeId: string; dispatches: string[]; statusBefore: string | null; released: string[] }

export type JournalEntry = {
  id: string
  at: number
  action: JournalAction
  source: 'panel' | 'auto' | 'undo'
  /** 프로젝트 동작이 아니면 name만 뜻이 있고 나머지는 빈 값 */
  target: { repoId: string; name: string; path: string; home: string; kind: 'git' | 'folder' }
  before: { hidden: boolean; registered: boolean }
  after: { hidden: boolean; registered: boolean }
  ok: boolean
  message: string
  undoOf: string | null
  undoneBy: string | null
  change?: Change
}

/** 모델 목록. `agent models`가 임시 세션을 열 수 있어 storage에 저장해 두고 다시 부르지 않음 */
export type ModelCatalog = {
  agents: Record<string, { models: { id: string; label: string; efforts: string[]; isDefault: boolean }[]; fetchedAt: number }>
  errors: Record<string, string>
}

/** 전·후 표 한 줄. 봇·자동화·새 폴더 미리보기가 함께 씀 */
export type ChangeRow = { key: string; name: string; before: string; after: string; ok: boolean; reason: string; undo: string }

export type ChangePlan = {
  id: string
  kind: 'bot' | 'automation' | 'register'
  title: string
  rows: ChangeRow[]
  notes: string[]
  createdAt: number
}

export type FolderCandidate = { path: string; home: string; name: string; kind: 'git' | 'folder' }

export type Folders = {
  root: string
  candidates: FolderCandidate[]
  dismissed: string[]
  autoRegister: boolean
  scannedAt: number
  error: string
}

/** 새로 지정할 수 있는 지침 역할 */
export type GuideRole = '총괄 팀장' | '팀원'

/** SOUL.md 지침 구간에서 읽는 역할. 옛 구간 「비서실장」「팀장」은 읽기만 하고 새로 쓰지 않음 */
export type SoulRole = GuideRole | '비서실장' | '팀장'

export type DiffLine = { op: ' ' | '+' | '-'; text: string }

export type SoulPlan = {
  id: string
  bot: string
  role: GuideRole
  path: string
  /** 이미 HOM 구간이 있으면 바꾸고, 없으면 끝에 더함 */
  mode: 'insert' | 'replace' | 'same'
  diff: DiffLine[]
  createdAt: number
}

/**
 * 「지침 다시 적용」 미리보기의 봇 한 줄. change = 구간을 새 문안으로 다시 씀, same = 이미 같아 쓰지 않음,
 * skip = 쓰지 않음(역할이나 구간 표시 없음, 옛 판·연결 안 됨 등, 까닭은 reason).
 * 0.9.36 다른 컴퓨터 봇(computer가 있음)은 그 컴퓨터가 남긴 상태 줄로 판단하고, 적용하면 그 컴퓨터에 요청을 보냄
 */
export type ReapplyRow = { name: string; computer: string | null; role: SoulRole | null; status: 'change' | 'same' | 'skip'; reason: string }

export type ReapplyPlan = { id: string; rows: ReapplyRow[]; createdAt: number }

/**
 * 0.9.36 다른 컴퓨터에 보낸 「지침 다시 적용」 요청 하나. sent = 결과를 기다림, done = 처리함(봇별 결과는 outcomes),
 * off = 그 컴퓨터에서 받기가 꺼짐, expired·timeout = 시간 초과, older = 더 새 요청을 이미 적용함, invalid = 요청이 틀림
 */
export type RemoteReapply = {
  id: string
  computer: string
  at: number
  bots: number
  state: 'sent' | 'done' | 'off' | 'expired' | 'older' | 'invalid' | 'timeout'
  outcomes: Outcome[]
}

/**
 * 0.9.37 guides.json 문안(sections)이 바뀌어 이 컴퓨터 봇에 스스로 다시 적용한 최근 결과.
 * rows는 다시 씀(written)·쓰다 실패(failed)·건너뜀(skip)만 담고, 이미 같은 봇은 same 수로만 셈
 */
export type AutoReapply = {
  at: number
  written: number
  failed: number
  same: number
  skipped: number
  rows: { name: string; status: 'written' | 'failed' | 'skip'; reason: string }[]
}

export type Guide = { id: string; title: string; text: string }

// ── 0.3.0 백업·복원 ─────────────────────────────────────────

export type SettingValue = string | number | boolean | null

export type RestoreStep =
  | { type: 'setting'; key: string; before: SettingValue; after: SettingValue }
  | { type: 'bot-model'; bot: string; before: ModelChoice | null; after: ModelChoice }
  | { type: 'file'; bot: string; path: string; rel: string; existed: boolean; beforeHash: string | null; afterHash: string; original: string | null }
  | { type: 'lines'; bot: string; path: string; rel: string; lines: string[]; beforeHash: string | null; afterHash: string }
  /** 0.9.0 덮어쓰기의 MEMORY.md(더한 줄·Orca 명령으로 뺀 줄). original은 복구 지점의 바꾸기 전 파일 */
  | { type: 'memory'; bot: string; path: string; added: string[]; removed: string[]; afterHash: string; original: string }
  | { type: 'automation'; name: string; id: string }
  | { type: 'register'; repoId: string; name: string; path: string; home: string; kind: 'git' | 'folder'; reused: boolean }
  | { type: 'hidden'; repoId: string; name: string; before: boolean; after: boolean }
  /** 지침 문안·조직 정책 파일(guides.json) 바꿈. 경로는 이 컴퓨터의 것 */
  | { type: 'guides'; path: string; existed: boolean; afterHash: string; original: string | null }

export type RestoreStatus = 'new' | 'changed' | 'same' | 'manual'

export type RestoreItem = {
  key: string
  group: '설정' | '봇' | '자동화' | '프로젝트' | '플러그인' | '도구' | '커넥터'
  name: string
  what: string
  status: RestoreStatus
  before: string
  after: string
  diff: DiffLine[]
  selectable: boolean
  note: string
}

export type BackupInfo = {
  /** 설정의 백업 폴더. 비어 있으면 처음 내보낼 때 고름 */
  dir: string
  autoHours: number
  lastAuto: number | null
  /** 백업 폴더 안의 orcaboard-backup-*.zip(0.8.8~)과 옛 hom-backup-* 폴더 */
  backups: { path: string; name: string; computer: string; createdAt: number; hom: string }[]
  error: string
}

/** 「찾아보기」 화면 한 쪽(src/office/browse.ts) */
export type BrowseResult = {
  /** 지금 보는 폴더(전체 경로) */
  path: string
  /** 상위 폴더. 맨 위면 null */
  parent: string | null
  home: string
  /** 맨 위 자리: 윈도우는 드라이브들, 그 밖은 / */
  roots: string[]
  folders: { name: string; path: string }[]
  /** 이 폴더의 .zip 파일(가져오기에서 백업 파일을 바로 고를 때, 0.8.8). 숨김 파일은 뺌 */
  zips: { name: string; path: string }[]
  /** 감춘 숨김 폴더 수 */
  hidden: number
  /** 읽지 못한 까닭. 읽었으면 '' */
  error: string
}

export type ExportPlan = {
  id: string
  dir: string
  /** 만들 zip 파일 이름(0.8.8). 같은 이름이 있으면 내보낼 때 -2 등이 붙음 */
  folder: string
  bots: number
  automations: number
  projects: number
  plugins: number
  tools: number
  files: number
  bytes: number
  removed: number
  /** 비밀값처럼 보여 뺀 곳(파일·자동화·도구) → 수 */
  removedByFile: Record<string, number>
  skipped: string[]
  createdAt: number
}

export type RestorePlan = {
  id: string
  dir: string
  computer: string
  createdAt: number
  versions: string[]
  problems: string[]
  extra: string[]
  removed: number
  /** 백업을 만들 때 비밀값처럼 보여 뺀 곳 → 수 */
  removedByFile: Record<string, number>
  items: RestoreItem[]
  /** 0.9.0 백업의 봇마다 고른 처리 방법(추천으로 미리 채움). confirmed가 false면 적용하지 않음 */
  bots: RestoreBot[]
  /** 이어쓰기·덮어쓰기 대상으로 고를 수 있는 이 컴퓨터의 봇 이름 */
  targets: string[]
  /** 0.9.55 백업에서 홈 폴더 밖에 있던 프로젝트들의 바로 위 폴더. 이 컴퓨터의 폴더와 짝지을 수 있다 */
  outside: string[]
  folders: FolderPair[]
  /** 사용자가 봇마다 처리 방법을 확인했는지 */
  confirmed: boolean
  /** 고른 값의 문제(같은 대상 두 번, 이름 충돌 등). 있으면 적용하지 않음 */
  choiceProblems: string[]
}

/** 백업한 컴퓨터의 폴더(from)를 이 컴퓨터의 어느 폴더(to)로 볼지 */
export type FolderPair = { from: string; to: string }

/** 백업의 봇 하나와 그 처리 방법 */
export type RestoreBot = {
  source: string
  agent: string
  /** 추천 대상(이름이 똑같은 봇이 있을 때) */
  recommended: string | null
  mode: 'append' | 'overwrite' | 'new' | 'skip'
  target: string | null
  newName: string | null
}

// ── 0.3.0 조직 탭(봇 카드·설정·추가) ──────────────────────────

export type GuideChoice = 'keep' | 'none' | GuideRole

export type BotAutomation = { id: string; name: string; agent: string | null; model: string | null; effort: string | null; schedule: string; enabled: boolean }

export type BotDetail = {
  /** Orca 봇 id. 「Orca에서 열기」에 씀 */
  id: string
  name: string
  agent: string
  role: Role | null
  purpose: string
  model: string | null
  effort: string | null
  /** 모델·강도를 Orca 저장소에서 읽었는지. false면 HOM 기록이고, 까닭은 화면에 짧게 보임 */
  modelRead: boolean
  paused: boolean
  automations: BotAutomation[]
  /** 끝나지 않은 항목 수. 읽지 못하면 null */
  openItems: number | null
  /** MEMORY.md 글. 없으면 null. 줄 지우기는 Orca 명령(bot memory forget)으로만 한다 */
  memory: string | null
  /** 화면에 띄운 MEMORY.md·SOUL.md의 해시. 저장할 때 그 뒤 밖에서 바뀌었는지 본다(없는 파일은 빈 글의 해시) */
  memoryHash: string
  soulHash: string
  /** 연결된 서비스(bot list의 linked: Slack·Linear·GitHub·Discord). 읽기만 */
  connectors: string[]
  /** 봇 자신의 도구(MCP 서버)와 AI 설정에서 받은 도구 수. 읽지 못하면 null */
  tools: { own: { name: string; detail: string }[]; inherited: number } | null
  /** SOUL.md 안 사무실 지침 구간의 역할. 없으면 null, 깨졌으면 'broken' */
  guide: SoulRole | 'broken' | null
  soul: string
  skills: string[]
  path: string
}

/**
 * soul: 편집 칸의 SOUL.md 전체 글(바꾸지 않았으면 null). 편집 글을 먼저 쓰고 지침 드롭다운 값을 그 위에 맞춤.
 * 지침 구간은 편집 칸에서 바꾸지 못한다(드롭다운으로만). soulHash·memoryHash는 화면에 띄운 파일의 해시로, 그 뒤 밖에서 바뀌었으면 쓰지 않는다.
 * forget: MEMORY.md에서 지울 줄(그 줄 전체 글), add: 끝에 더할 줄
 */
export type BotSave = {
  bot: string
  model: string | null
  effort: string | null
  purpose: string | null
  guide: GuideChoice
  soul?: string | null
  soulHash?: string
  forget?: string[]
  add?: string[]
  memoryHash?: string
}

/**
 * 저장 결과. detail은 저장 뒤 상세(저장한 값이 바로 보이게 settleLaunches를 거침). 읽지 못하면 null.
 * failed: 실패한 쪽(model = 모델·강도, soul = SOUL.md·지침, memory = MEMORY.md). 패널은 이 쪽만 저장 전 값으로 되돌림.
 * changed: 화면에 띄운 뒤 밖에서 바뀌어 쓰지 않은 파일. 패널은 새로 읽은 글을 보이고 주인이 고친 글은 따로 남긴다
 */
export type BotSaveResult = { outcomes: Outcome[]; detail: BotDetail | null; failed: ('model' | 'soul' | 'memory')[]; changed?: ('soul' | 'memory')[] }

/** 0.9.40 조직 설정 명령의 봇 한 줄. role은 화면 이름(「그 밖」은 지침 구간 없음)이고 모르면 null */
export type OrgRow = {
  id: string
  name: string
  computer: string | null
  agent: string
  role: string | null
  purpose: string
  model: string | null
  effort: string | null
  hash: string | null
  /** 값을 모르는 까닭. 알면 '' */
  note: string
}

/** 0.9.40 조직 설정 미리보기. problems가 있으면 plan이 null이고 적용할 수 없음 */
export type OrgPreview = {
  plan: string | null
  bot: { id: string; name: string; computer: string | null }
  rows: { item: string; before: string; after: string }[]
  /** SOUL.md 차이. 다른 컴퓨터 봇은 받아 둔 글이 있을 때만 */
  diff: DiffLine[]
  notes: string[]
  problems: string[]
}

/** 0.9.40 다른 컴퓨터에 보낸 조직 설정 요청과 결과. soul은 SOUL.md를 달라고 한 요청(read)의 답 */
export type OrgAsk = {
  id: string
  kind: 'set' | 'read'
  bot: string
  computer: string
  at: number
  state: 'sent' | 'done' | 'off' | 'expired' | 'invalid' | 'timeout'
  outcomes: Outcome[]
  soul: string | null
}

export type BotForm = {
  source: string
  name: string
  purpose: string
  agent: string
  model: string | null
  effort: string | null
  guide: GuideChoice
  soul: string
  skills: string[]
}

// ── 0.3.0 워커 정리 ──────────────────────────────────────────

export type LateResults = { running: string[]; done: { title: string; outcomes: Outcome[] }[] }

export type CleanupRow = {
  id: string
  name: string
  path: string
  status: string | null
  workers: number
  unreleased: string[]
  ok: boolean
  reason: string
}

declare module 'orca' {
  interface PluginRequests {
    'org.read': { output: Org }
    /** 아직 도는 쓰기와, 화면이 받지 못한 채 끝난 쓰기의 결과. 읽으면 비운다 */
    'office.late': { output: LateResults }
    /** 이 화면이 쓰기의 결과를 받았음 */
    'office.seen': { output: null }
    'projects.read': { output: Projects }
    'projects.preview': { input: { action: Action; ids: string[] }; output: Plan }
    'projects.apply': { input: { planId: string }; output: Outcome[] }
    'office.usage.read': { output: Usage }
    /** 봇 프로필 그림. 없거나 읽지 못하면 null(화면은 이름 첫 글자) */
    'office.avatar.read': { input: { bot: string; id?: string }; output: Avatar | null }
    'guides.read': { output: Guide[] }
    'guides.copy': { input: { id: string }; output: null }
    'models.read': { input: { refresh?: boolean }; output: ModelCatalog }
    'bots.preview': { input: { bot: string; model: string | null; effort: string | null }; output: ChangePlan }
    'automations.preview': {
      input: { ids: string[]; agent: string; model: string | null; effort: string | null }
      output: ChangePlan
    }
    'folders.read': { output: Folders }
    'changes.apply': { input: { planId: string }; output: Outcome[] }
    'soul.preview': { input: { bot: string; role: GuideRole }; output: SoulPlan }
    'soul.apply': { input: { planId: string }; output: Outcome }
    /**
     * 「지침 다시 적용」: 저장된 역할 그대로 지금 guides.json 문안으로 구간만 다시 씀. bot이 null이면 모든 봇(0.9.36부터 다른 컴퓨터 봇 포함),
     * 이름이면 이 컴퓨터의 그 봇 하나, remoteId가 있으면 다른 컴퓨터의 그 봇 하나
     */
    'guide.reapply.preview': { input: { bot: string | null; remoteId?: string }; output: ReapplyPlan }
    'guide.reapply.apply': { input: { planId: string }; output: Outcome[] }
    /** 0.9.36 다른 컴퓨터에 보낸 요청과 결과(최근 것부터). 기다리는 요청이 있으면 그 컴퓨터의 기록을 다시 읽음 */
    'guide.reapply.remote': { output: RemoteReapply[] }
    /** 0.9.37 지침이 바뀌어 스스로 다시 적용한 최근 결과. 아직 없으면 null */
    'guide.reapply.auto': { output: AutoReapply | null }
    /** 0.9.40 다른 컴퓨터 봇의 역할 바꾸기(팀원·지침 빼기). 적용하면 그 컴퓨터에 요청을 보내고 결과는 org.remote.asks로 봄 */
    'org.remote.preview': { input: { id: string; role: '팀원' | 'none' }; output: OrgPreview }
    'org.remote.apply': { input: { planId: string }; output: null }
    'org.remote.asks': { output: OrgAsk[] }
    /** 고른 프로젝트에 미리보기 없이 바로 적용(0.3.0) */
    'projects.act': { input: { action: Action; ids: string[] }; output: Outcome[] }
    'bot.read': { input: { bot: string }; output: BotDetail }
    'bot.save': { input: BotSave; output: BotSaveResult }
    /** 「Orca에서 열기」: Orca에 봇 설정 화면 주소가 없어 그 봇의 Home 대화를 Orca 창 앞에 띄움 */
    'bot.open': { input: { bot: string }; output: Outcome }
    /** 봇 자신의 도구 더하기(orca bot tools add)와 빼기(orca bot tools rm). 바로 적용하고 기록에 남긴다 */
    'bot.tools.add': { input: { bot: string; source: string; name: string | null }; output: Outcome }
    'bot.tools.rm': { input: { bot: string; name: string }; output: Outcome }
    'bot.template': { input: { source: string }; output: BotForm }
    /** Orca에서 같은 이름으로 만든 봇(form.name)에 양식의 SOUL.md·skills·모델을 씀. 봇 만들기는 Orca 봇 대화에서만 되어 HOM은 만들지 않음 */
    'bot.copy': { input: BotForm; output: Outcome[] }
    'cleanup.read': { output: CleanupRow[] }
    'cleanup.apply': { input: { ids: string[] }; output: Outcome[] }
    'backup.read': { output: BackupInfo }
    'backup.setDir': { input: { dir: string }; output: BackupInfo }
    /** 「찾아보기」: 그 폴더의 아래 폴더 목록. 비우면 홈. 읽지 못하면 error에 까닭 */
    'backup.browse': { input: { path: string | null }; output: BrowseResult }
    'backup.previewExport': { input: { dir?: string }; output: ExportPlan }
    /** 성공하면 쓴 폴더를 설정의 백업 폴더로 저장하고, 바꿨으면 그 결과를 둘째 줄로 줌(0.8.7) */
    'backup.export': { input: { planId: string }; output: Outcome[] }
    'backup.inspect': { input: { path: string }; output: RestorePlan }
    /** 0.9.55 홈 폴더 밖 프로젝트의 폴더를 짝짓고 미리보기를 다시 만듦. 폴더에 쓰지는 않음 */
    'backup.folders': { input: { planId: string; folders: FolderPair[] }; output: RestorePlan }
    'backup.apply': { input: { planId: string; keys: string[] }; output: Outcome[] }
    /** 0.9.0 백업의 봇마다 처리 방법을 정하고 미리보기를 다시 만듦 */
    'backup.bots': { input: { planId: string; choices: { source: string; mode: 'append' | 'overwrite' | 'new' | 'skip'; target: string | null; newName: string | null }[] }; output: RestorePlan }
  }
  interface PluginPanelEvents {
    /** 프로젝트나 기록이 바뀌어 다시 읽어야 함 */
    'office.changed': { at: number }
    /** 화면이 받지 못한 쓰기 결과가 생김. office.late로 읽는다 */
    'office.late': { at: number }
    /** 패널이 보일 탭(board = 작업 현황). 열린 패널을 그 탭으로 옮긴다 */
    'panel.tab': { tab: string }
  }
}
