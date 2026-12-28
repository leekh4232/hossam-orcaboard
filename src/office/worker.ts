// HOM 워커. 패널의 요청에 답하고, 타이머로 사용량(1분)·미사용 프로젝트(1시간)·새 폴더(10분)·자동 내보내기(1시간)를 살핀다.
// AI를 부르지 않는다. orca CLI는 cli.ts의 허용 목록을 거쳐서만 부른다.
import type { OrcaWorkerApi } from 'orca/worker'
import { busy as sharedBusy, createBusy, type Busy } from '../busy'
import { findAssets } from '../cli'
import { findPluginKey } from '../tab'
import { workerPages } from '../workers'
import { runOrca, type Run } from './cli'
import { readAvatar } from './avatars'
import {
  automationRow,
  botRow,
  choiceProblem,
  parseModels,
  performAutomationEdit,
  performBotSet,
  RESET,
  performRegister,
  registerRow,
  type AutomationTarget
} from './changes'
import { browse, nodeBrowseFs, type BrowseFs } from './browse'
import { copyText } from './clipboard'
import { backupFolderName, botFolders, computerName, HOM_VERSION, splitSameNames, stamp, remoteOf, versionNotes, type BackupSettings } from './backup'
import { collectBot, hashBytes, listBundles, makeBundle, nodeFs, readBundle, toBytes, toText, writeBundle, writeZip, type Bundle, type Fs, type ReadBundle } from './backupfs'
import { buildCleanupRows, performCleanup, type RawWorkerRow, type RawWorkspaceRow } from './cleanup'
import { buildOffice, cleanDetail, type RawFullAutomation, type RawGoogle, type RawMcp, type RawPlugin } from './office'
import { cleanJson } from './secrets'
import { orgFileText } from './orgfile'
import { applyOne, GUIDES_REL, guardedWrite, outsideFolders, planRestore, type FileWrite, type LocalState, type Planned } from './restore'
import { choiceProblems, defaultChoices, recommendTarget, type BotChoice } from './pairing'
import { missingFolders, scanFolders } from './folders'
import { buildGuides } from './guides'
import { baseEntry, perform } from './journal'
import { buildOrg, botModel, botRef, isLocalBot, localAutomations, localBot, roleFromGuide, scheduleText, settleLaunches, setupEffort, setupModel, type BotRecords, type PendingSet, type RawAutomation, type RawBot } from './org'
import { createOrcaState, type OrcaState } from './orcastate'
import { computerName as screenName } from '../board'
import {
  buildRows,
  parseProtectedPaths,
  pathKey,
  planRows,
  VERIFY0,
  within,
  type RawProjectAutomation,
  type RawPs,
  type RawRepo,
  type RawWorker,
  type RawWorktree
} from './projects'
import type {
  Action,
  BackupInfo,
  BotDetail,
  BotSave,
  BotSaveResult,
  BotForm,
  ChangePlan,
  CleanupRow,
  ExportPlan,
  GuideChoice,
  RestorePlan,
  RestoreStep,
  SettingValue,
  FolderCandidate,
  Folders,
  GuideRole,
  SoulRole,
  JournalAction,
  JournalEntry,
  ModelCatalog,
  ModelChoice,
  LateResults,
  Outcome,
  Plan,
  ProjectRow,
  Projects,
  ReapplyPlan,
  ReapplyRow,
  RemoteReapply,
  SoulPlan,
  Usage,
  Avatar,
  AutoReapply,
  FolderPair
} from './protocol'
import {
  applyBlock,
  blockText,
  compactDiff,
  diffLines,
  findBlock,
  findBotHome,
  guideRoleOf,
  hashText,
  outside,
  readSoul,
  reapplyBlock,
  refreshNotice,
  removeBlock,
  renameMarkers,
  setSoulPurpose,
  soulBlock,
  soulPurpose,
  writeSoul
} from './soul'
import { NO_POLICY, readProfile, type GuideSection, type OfficePolicy, type OfficeProfile } from './profile'
import { buildUsage, countLiveWorkers, newAlerts, statusText, type RawAccount } from './usage'
import { mkdir } from 'node:fs/promises'
import { replaceFile } from './safewrite'
import { nodeDirFs, settleDataDir, type DataDir } from './datadir'
import { homedir, hostname } from 'node:os'
import { nodeLeftoverFs, removeSyncLeftovers } from './syncleftover'
import { isAbsolute, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createOrgControl, type OrgNow } from './orgcontrol'
import { startOrgCommands } from './orginbox'
import {
  ASK_TTL_MS,
  ASK_WAIT_MS,
  askLines,
  asksFor,
  blockHash,
  doneLine,
  expectedHash,
  latestState,
  MAX_ASK_BOTS,
  parseDone,
  STATE_BEAT_MS,
  STATE_STALE_MS,
  guideStateLines,
  type Ask,
  type Done,
  type GuideState,
  type StateBot
} from '../remotereapply'
import { latestOrgState, type Packet } from '../orgremote'
import { NEW_OPTIONS } from '../options'
import type { Options } from '../protocol'
import { say, tr } from '../../panel/i18n.js'

export type Deps = {
  run: Run
  now: () => number
  home: string
  copy: (text: string) => Promise<void>
  /** 새 폴더 후보를 찾는 곳(`~/workspace`) */
  workspaceRoot: string
  scan: typeof scanFolders
  /** 봇 홈 SOUL.md 읽기·쓰기. 쓰기는 봇 홈 허용 검사를 거침 */
  soul: {
    home: (botId: string) => Promise<string | null>
    read: (path: string) => Promise<string>
    write: (path: string, text: string, botIds: Set<string>) => Promise<void>
    /** 반영 전 원본을 파일로도 남김 */
    backup: (bot: string, at: number, text: string) => Promise<void>
  }
  /** 0.3.0 백업·복원·봇 복사. 파일 접근은 fs로만 */
  backup: {
    fs: Fs
    botsDir: string
    hostname: string
    platform: string
    /** 「찾아보기」가 읽는 폴더 목록(읽기만) */
    browse: BrowseFs
  }
  /** Orca가 저장한 봇 모델·강도와 항목 수(읽기만) */
  state: Pick<OrcaState, 'launches' | 'openItems'>
  /** 설치된 Orca의 mascot 그림 폴더. 찾지 못했으면 null */
  assetsDir: string | null
  /** Orcaboard가 읽는 조직 파일 쓰기 */
  writeOrgFile: (text: string) => Promise<void>
  /**
   * 자료 폴더(~/.orca/hossam-orcaboard: 기록·org.json·guides.json·복구 지점·SOUL.md 사본).
   * 처음 부를 때 0.8.8까지의 ~/.orca/hossam-office-manager를 옮기고(datadir.ts), 그 뒤로는 같은 값을 줌
   */
  data: () => Promise<DataDir>
  /** 시험에서는 끔 */
  timers: boolean
  /** 지침 문안과 조직 정책(사용자 파일 guides.json). 없거나 읽지 못하면 null: 예시 문안 */
  profile?: () => Promise<OfficeProfile | null>
  /** 0.9.0 중간에 끊기면 안 되는 일을 세는 곳. 자동 업데이트가 이 수가 0일 때만 설치함 */
  busy?: Busy
  /** 0.9.0 사무실 쪽이 준비되면 자동 업데이트를 켬 */
  startUpdater?: () => void
  /** 시험용: 켤 때 하는 일(자료 폴더 알림·구간 표시 바꾸기)이 끝나는 약속을 받음 */
  started?: (done: Promise<unknown>) => void
  /** 0.9.0 같은 컴퓨터에 이 플러그인이 둘 켜졌을 때 자동 작업을 이쪽이 맡았는지(없으면 늘 맡음) */
  leader?: () => boolean
  /** leader의 첫 답이 정해지는 때 */
  leaderReady?: Promise<unknown>
  /** 0.9.1 다른 컴퓨터 봇의 그림(그 컴퓨터가 남긴 기록에서). 없으면 첫 글자 */
  remoteAvatar?: (botId: string) => Promise<Avatar | null>
  /** 0.9.14 0.9.12까지의 동기화가 남긴 폴더를 켤 때 지움(src/office/syncleftover.ts). 없으면(시험) 하지 않음 */
  removeSyncLeftovers?: (dataDir: string) => Promise<string | null>
  /**
   * 0.9.36 실행 중인 자기 설치의 플러그인 key. 다른 컴퓨터 봇의 「지침 다시 적용」은 이 key의 기록 줄로 주고받는다(src/remotereapply.ts).
   * 없으면 다른 컴퓨터 봇은 보낼 수 없다고 보이고 요청도 받지 않는다
   */
  pluginKey?: string | null
  /** 0.9.55 맨 위 「설정」의 값. 새 설치인지 정하지 못했으면 던짐 */
  options: () => Promise<Options>
  /** 0.9.55 그 서버에 설치된 이 플러그인의 key(설치 방법이 다르면 앞부분이 다름) */
  keyOn?: (on: string) => Promise<string>
  /** 시험용: 받는 쪽 30초 주기 일(요청 읽기·처리·상태 줄 남기기)을 받음. 시험은 타이머가 꺼져 있어 직접 부름 */
  remoteTick?: (tick: () => Promise<void>) => void
  /** 시험용: 0.9.37 지침이 바뀌었는지 보는 30초 주기 일을 받음 */
  autoTick?: (tick: () => Promise<void>) => void
  /** 시험용: 1시간 주기 일(미사용 프로젝트 확인, 자동 내보내기)을 받음 */
  hourTicks?: (ticks: { idle: () => Promise<void>; export: () => Promise<void> }) => void
  /** 0.9.40 총괄 팀장의 조직 설정 명령(src/office/orginbox.ts)을 켬. 없으면(시험) 명령 처리 함수를 orgCommand로만 받음 */
  startOrgCommands?: (dir: string, handle: OrgCommand, active: () => boolean) => Promise<() => void>
  orgCommand?: (handle: OrgCommand) => void
}

type OrgCommand = (session: unknown, name: unknown, input: Record<string, unknown>) => Promise<unknown>

/** 0.9.0 중간에 끊기면 안 되는 요청(백업·복원·봇 저장·설정 쓰기 등). 진행 중이면 자동 업데이트가 끝날 때까지 미룸 */
export const WRITE_HANDLERS = new Map([
  ['projects.apply', '프로젝트 바꾸기'],
  ['projects.act', '프로젝트 바꾸기'],
  ['changes.apply', '설정 바꾸기'],
  ['soul.apply', 'SOUL.md 바꾸기'],
  ['guide.reapply.apply', '지침 다시 적용'],
  ['org.remote.apply', '다른 컴퓨터 봇 설정'],
  ['bot.save', '봇 저장'],
  ['bot.tools.add', '도구 더하기'],
  ['bot.tools.rm', '도구 빼기'],
  ['bot.copy', '설정 복사'],
  ['cleanup.apply', '워커 정리'],
  ['backup.setDir', '백업 폴더 정하기'],
  ['backup.export', '내보내기'],
  ['backup.apply', '복원']
])

/** 화면이 결과를 받았다고 알리기를 기다리는 시간 */
const SEEN_MS = 3000

/** 쓰기 결과에서 화면에 보일 줄 */
function outcomesOf(result: unknown): Outcome[] {
  const { outcomes = result } = (result ?? {}) as { outcomes?: unknown }
  return (Array.isArray(outcomes) ? outcomes : [outcomes]).filter((o): o is Outcome => typeof (o as Outcome | null)?.ok === 'boolean')
}

/**
 * 쓰기 요청 처리기를 busy로 감싼 orca. 나머지는 그대로.
 * 화면이 기다리다 그만뒀거나 닫힌 뒤에 끝난 일의 결과는 기억해 두었다가 office.late로 준다.
 * Orca는 화면이 닫혀도 signal로 알리지 않으므로, 받은 화면이 office.seen으로 알린 것만 지운다
 */
function withBusy(orca: OrcaWorkerApi, busy: Busy, now: () => number): OrcaWorkerApi {
  const panels = orca.panels
  type Handler = (input: unknown, context: unknown) => unknown
  const raw = panels.handle as unknown as (name: string, handler: Handler) => { dispose(): void }
  const running: string[] = []
  let done: (LateResults['done'][number] & { panel?: string })[] = []
  const panelOf = (context: unknown) => (context as { panel?: { id: string } } | undefined)?.panel?.id
  const write = (name: string, handler: Handler): Handler => async (input, context) => {
    const title = say(name)
    const keep = (outcomes: Outcome[]) => {
      const one = { title, outcomes, panel: panelOf(context) }
      done = [...done, one].slice(-5)
      const timer = setTimeout(() => done.includes(one) && panels.post('office.late', { at: now() }), SEEN_MS)
      ;(timer as unknown as { unref?: () => void }).unref?.()
    }
    running.push(title)
    try {
      const result = await busy.run(async () => handler(input, context))
      keep(outcomesOf(result))
      return result
    } catch (error) {
      keep([{ name: title, ok: false, message: error instanceof Error ? error.message : String(error) }])
      throw error
    } finally {
      running.splice(running.indexOf(title), 1)
    }
  }
  const handle = ((name: string, handler: Handler) => {
    const title = WRITE_HANDLERS.get(name)
    return raw.call(panels, name, title ? write(title, handler) : handler)
  }) as unknown as OrcaWorkerApi['panels']['handle']
  handle('office.late', async () => {
    const late: LateResults = { running: [...running], done: done.map(({ title, outcomes }) => ({ title, outcomes })) }
    done = []
    return late
  })
  handle('office.seen', async (_input, context) => {
    done = done.filter((one) => one.panel !== panelOf(context))
    return null
  })
  return { ...orca, panels: { ...panels, handle, post: panels.post.bind(panels) } }
}

const USAGE_MS = 60_000
const IDLE_MS = 3_600_000
const FOLDER_MS = 10 * 60_000
const MODELS_MS = 24 * 3_600_000
const MODELS_RETRY_MS = 60_000
/** 모델 목록을 늘 읽는 AI. 봇과 자동화가 쓰는 다른 AI의 것도 읽는다(0.9.55). Orca가 그 AI의 모델을 알려 주지 못하면 까닭을 보인다 */
const AGENTS = ['claude', 'codex']
const PLAN_TTL_MS = 10 * 60_000
const RESTORE_TTL_MS = 30 * 60_000
/** 0.9.36 연결된 컴퓨터의 기록에서 지침 다시 적용 요청·결과를 읽고 자기 상태 줄을 남기는 간격. 0.9.37 지침이 바뀌었는지도 같은 간격으로 봄 */
const REMOTE_GUIDE_MS = 30_000
/** 자기 기록에 상태 줄이 남아 있는지(Orca를 다시 켜면 비움) 다시 보는 간격 */
const STATE_CHECK_MS = 10 * 60_000
/** 보낸 요청을 기억하는 수 */
const KEEP_ASKS = 20
const SELF_ID = /^[0-9a-f]{16}$/
const AUTO_EXPORT_MS = 3_600_000

type Settings = {
  warn5h: number
  warnWeekly: number
  workerLimit: number
  idleHours: number
  autoUnregister: boolean
  autoRegister: boolean
  protectedPaths: string[]
  backupDir: string
  autoExportHours: number
  /** 기본 지침에 더할 것의 id(문안 파일이 없을 때만 씀) */
  extras: string[]
  /** 0.9.36 다른 컴퓨터에서 온 「지침 다시 적용」 요청을 받는지. 0.9.55부터 새 설치는 꺼짐(src/options.ts) */
  receiveGuides: boolean
  /** 0.9.40 다른 컴퓨터에서 온 조직 설정(역할·하는 일·SOUL.md·모델·강도) 요청을 받는지. 새 설치는 꺼짐 */
  receiveOrg: boolean
  /** 0.9.37 guides.json 문안이 바뀌면 이 컴퓨터 봇에 스스로 다시 적용하는지(기본 켜짐) */
  autoReapply: boolean
  /** 지침 문안(guides.json). null이면 일반 예시 문안 */
  sections: GuideSection[] | null
  /** guides.json이 있으나 읽지 못한 까닭. 이때는 예시 문안을 쓰지 않음 */
  guidesError: string | null
  policy: OfficePolicy
}

type Pending =
  | { kind: 'bot'; name: string; want: ModelChoice }
  | { kind: 'automation'; want: AutomationTarget; ids: string[] }
  | { kind: 'register'; paths: string[] }

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

let stopTimers: (() => void) | null = null

export function activateWith(deps: Deps) {
  return function activate(given: OrcaWorkerApi): void {
    const busy = deps.busy ?? createBusy()
    const orca = withBusy(given, busy, deps.now)
    const plans = new Map<string, Plan>()
    let seq = 0
    const newId = (prefix: string) => `${prefix}-${deps.now().toString(36)}-${(seq++).toString(36)}`
    let lastUsage: Usage | null = null
    let lastCandidates = 0
    let orgKey: string | null = null
    let orgAt = 0
    const changePlans = new Map<string, { plan: ChangePlan; pending: Pending }>()
    const soulPlans = new Map<string, { plan: SoulPlan; botId: string; before: string; next: string; beforeHash: string }>()
    /** 「지침 다시 적용」 미리보기와 다시 쓸 봇마다 읽은 글·새 글 */
    type ReapplyWrite = { name: string; path: string; before: string; next: string }
    /** 0.9.36 다른 컴퓨터에 보낼 요청: 그 서버(--environment 값), 받을 설치(self), 다시 쓸 봇 id */
    type ReapplySend = { on: string; computer: string; to: string; bots: string[] }
    const reapplyPlans = new Map<string, { plan: ReapplyPlan; writes: ReapplyWrite[]; sends: ReapplySend[]; sections: GuideSection[] | null }>()
    /** 0.9.36 보낸 요청. worker 메모리에만 두고 Orca를 다시 켜면 사라짐 */
    const remoteAsks = new Map<string, RemoteReapply & { on: string; to: string }>()
    /** 봇 id → 성공했지만 Orca 저장소에 아직 안 보이는 bot set(settleLaunches) */
    const pendingSets = new Map<string, PendingSet>()
    const readLaunches = async () => settleLaunches(await deps.state.launches(), pendingSets)

    const settings = async (): Promise<Settings> => {
      let guidesError: string | null = null
      const readGuidesFile = async () => {
        try {
          return (await deps.profile?.()) ?? null
        } catch (error) {
          guidesError = error instanceof Error ? error.message : String(error)
          return null
        }
      }
      // 새 설치인지 정하지 못했으면(null) 받기를 끈 것으로 본다
      const [all, profile, options] = (await Promise.all([orca.settings.get(), readGuidesFile(), deps.options().catch(() => null)])) as [Record<string, unknown>, OfficeProfile | null, Options | null]
      return {
        warn5h: num(all.warn5h, 80),
        warnWeekly: num(all.warnWeekly, 90),
        // 기본 0은 제한 없음(0.8.6). 숫자를 넣으면 그 수를 넘을 때 경고한다
        workerLimit: num(all.workerLimit, 0),
        idleHours: num(all.idleHours, 24),
        autoUnregister: all.autoUnregister === true,
        autoRegister: all.autoRegister === true,
        protectedPaths: parseProtectedPaths(all.protectedPaths),
        backupDir: typeof all.backupDir === 'string' ? all.backupDir.trim() : '',
        autoExportHours: num(all.autoExportHours, 0),
        extras: options?.guideExtras ?? [],
        receiveGuides: options !== null && all.receiveGuides !== false,
        receiveOrg: options !== null && all.receiveOrg !== false,
        autoReapply: all.autoReapplyGuides !== false,
        sections: profile?.sections ?? null,
        guidesError,
        policy: profile?.policy ?? NO_POLICY
      }
    }

    /** worktree list·ps는 줄 수를 정하지 않으면 200줄까지만 와서 나머지 워크스페이스의 보호가 풀린다 */
    const ALL_ROWS = ['--limit', '10000']
    /** 모든 워커 기록 */
    const readWorkers = async <T extends { dispatchId?: string }>(): Promise<T[]> => {
      const all: T[] = []
      for await (const workers of workerPages<T>((args) => deps.run(args))) all.push(...workers)
      return all
    }

    const unregisterEnabled = () => VERIFY0.passed && orca.api.major === VERIFY0.apiMajor

    const readProjects = async (): Promise<Projects> => {
      const s = await settings()
      const [repos, worktrees, ps, workers, automations] = await Promise.all([
        deps.run(['repo', 'list']) as Promise<{ repos: RawRepo[] }>,
        deps.run(['worktree', 'list', ...ALL_ROWS]) as Promise<{ worktrees: RawWorktree[] }>,
        deps.run(['worktree', 'ps', ...ALL_ROWS]) as Promise<{ worktrees: RawPs[] }>,
        readWorkers<RawWorker>(),
        deps.run(['automations', 'list']) as Promise<{ automations: RawProjectAutomation[] }>
      ])
      const enabled = unregisterEnabled()
      const rows = buildRows({
        repos: repos.repos ?? [],
        worktrees: worktrees.worktrees ?? [],
        ps: ps.worktrees ?? [],
        workers,
        automations: automations.automations ?? [],
        now: deps.now(),
        idleHours: s.idleHours,
        home: deps.home,
        protectedPaths: s.protectedPaths,
        unregisterEnabled: enabled
      })
      lastCandidates = rows.filter((r) => r.candidate).length
      return {
        rows,
        idleHours: s.idleHours,
        unregisterEnabled: enabled,
        unregisterNote: enabled
          ? tr`0단계 검증 통과(Orca ${VERIFY0.orca}, ${VERIFY0.date}). 파일은 지우지 않습니다.`
          : tr`0단계 검증 표시가 없어 숨김만 할 수 있습니다.`,
        readAt: deps.now()
      }
    }

    const dataDir = async () => (await deps.data()).dir

    const changed = () => orca.panels.post('office.changed', { at: deps.now() })

    const run = async (action: Action, rows: ProjectRow[], source: JournalEntry['source']): Promise<Outcome[]> => {
      const outcomes: Outcome[] = []
      for (const row of rows) {
        const entry = await perform(deps.run, action, { repoId: row.id, name: row.name, path: row.path, home: row.home, kind: row.kind, hidden: row.hidden }, {
          verified: unregisterEnabled(),
          source,
          now: deps.now(),
          id: newId('j')
        })
        outcomes.push({ name: row.name, ok: entry.ok, message: entry.message })
      }
      return outcomes
    }

    orca.panels.handle('org.read', async () => {
      const [bots, autos, records, launches] = await Promise.all([
        deps.run(['bot', 'list']) as Promise<{ bots: RawBot[] }>,
        deps.run(['automations', 'list']) as Promise<{ automations: RawAutomation[] }>,
        orca.storage.get('botRecords'),
        readLaunches()
      ])
      return buildOrg(bots.bots ?? [], autos.automations ?? [], records as BotRecords | null, deps.now(), launches, await readRoles(bots.bots ?? []))
    })

    orca.panels.handle('projects.read', async () => {
      const projects = await readProjects()
      const missing = await missingFolders(projects.rows.filter((r) => r.local).map((r) => r.path))
      return { ...projects, rows: projects.rows.map((r) => ({ ...r, missing: r.local && missing.has(r.path) })) }
    })

    orca.panels.handle('projects.preview', async ({ action, ids }) => {
      const { rows } = await readProjects()
      const planned = planRows(action, ids, rows)
      const plan: Plan = { id: newId('p'), action, rows: planned.rows, notes: planned.notes, createdAt: deps.now() }
      plans.set(plan.id, plan)
      return plan
    })

    // 미리보기 뒤 상태가 바뀌었을 수 있어 적용 직전에 다시 읽고, 지금도 가능한 줄만 실행한다.
    orca.panels.handle('projects.apply', async ({ planId }) => {
      const plan = plans.get(planId)
      plans.delete(planId)
      if (!plan || deps.now() - plan.createdAt > PLAN_TTL_MS) {
        throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.`)
      }
      const { rows } = await readProjects()
      const fresh = planRows(plan.action, plan.rows.filter((r) => r.ok).map((r) => r.id), rows).rows
      const byId = new Map(rows.map((r) => [r.id, r]))
      const runnable = fresh.filter((r) => r.ok).map((r) => byId.get(r.id)!)
      const skipped: Outcome[] = fresh
        .filter((r) => !r.ok)
        .map((r) => ({ name: r.name, ok: false, message: tr`미리보기 뒤 바뀌어 건너뜀: ${r.reason}` }))
      const outcomes = [...(await run(plan.action, runnable, 'panel')), ...skipped]
      changed()
      return outcomes
    })

    orca.panels.handle('office.usage.read', () => readUsage())

    /** 고른 역할의 지침 구간. 지침 문안 파일을 읽지 못했으면 예시 문안으로 쓰지 않고 던짐 */
    const blockFor = (role: GuideRole, s: Settings) => {
      if (s.guidesError) throw new Error(tr`지침 문안 파일(${PROFILE_NAME})을 읽지 못해 지침을 바꾸지 않습니다: ${s.guidesError}`)
      return soulBlock(role, s)
    }

    const guides = async () => buildGuides(await settings())

    orca.panels.handle('guides.read', () => guides())

    orca.panels.handle('guides.copy', async ({ id }) => {
      const guide = (await guides()).find((g) => g.id === id)
      if (!guide) throw new Error(tr`지침을 찾지 못했습니다.`)
      await deps.copy(guide.text)
      return null
    })

    // ── 모델 목록 ──────────────────────────────────────────
    // `agent models`는 AI 쪽에 임시 세션을 열 수 있어(origin: probe) 저장해 두고 하루에 한 번만 다시 부른다. 받지 못한 AI는 1분 뒤부터 다시 부른다.
    let modelsTriedAt = 0
    /** 사용자가 적은 경로 앞의 ~를 홈 폴더로 */
    const fromTilde = (path: string) => (path.startsWith('~') ? join(deps.home, path.slice(1)) : path)
    const usedAgents = async () => {
      const [bots, autos] = await Promise.all([readBots().catch(() => []), readAutos().catch(() => [])])
      const used = [...bots.filter((b) => !b.server).map((b) => b.agent), ...autos.map((a) => a.bot?.agentSetup?.agent ?? a.agentId)]
      return [...new Set([...AGENTS, ...used.filter((agent) => typeof agent === 'string' && /^[a-z][a-z0-9-]*$/.test(agent))])] as string[]
    }
    const catalog = async (refresh = false): Promise<ModelCatalog> => {
      const stored = (await orca.storage.get('models')) as { version: 1; at?: number; catalog: ModelCatalog } | null
      const next: ModelCatalog = { agents: { ...stored?.catalog.agents }, errors: { ...stored?.catalog.errors } }
      const old = !stored || deps.now() - (stored.at ?? 0) >= MODELS_MS
      const due = refresh || !stored || deps.now() - modelsTriedAt >= MODELS_RETRY_MS ? (await usedAgents()).filter((agent) => refresh || old || agent in next.errors || !(agent in next.agents)) : []
      if (due.length === 0) return next
      modelsTriedAt = deps.now()
      for (const agent of due) {
        try {
          next.agents[agent] = parseModels(await deps.run(['agent', 'models', '--agent', agent]))
          delete next.errors[agent]
        } catch (error) {
          next.errors[agent] = error instanceof Error ? error.message : String(error)
        }
      }
      await orca.storage.set('models', { version: 1, at: old || refresh ? deps.now() : (stored.at ?? 0), catalog: next })
      return next
    }

    orca.panels.handle('models.read', ({ refresh }) => catalog(refresh === true))

    const records = async (): Promise<BotRecords> => {
      const stored = (await orca.storage.get('botRecords')) as BotRecords | null
      return stored && stored.version === 1 ? stored : { version: 1, bots: {} }
    }

    const readBots = async () => ((await deps.run(['bot', 'list'])) as { bots: RawBot[] }).bots ?? []
    const readAutos = async () => ((await deps.run(['automations', 'list'])) as { automations: RawAutomation[] }).automations ?? []
    /** 0.9.5 이 컴퓨터 봇마다 SOUL.md의 사무실 지침 구간. 다른 컴퓨터 봇과 읽지 못한 봇은 넣지 않는다(직책을 모름) */
    const readGuides = async (bots: RawBot[], unread: RawBot[] = []) => {
      const guides = new Map<string, SoulRole | 'broken' | null>()
      await Promise.all(
        bots
          .filter((b) => !b.server)
          .map(async (b) => {
            try {
              const home = await deps.soul.home(b.id)
              if (home) guides.set(b.id, guideRoleOf(await deps.soul.read(join(home, 'SOUL.md'))))
            } catch {
              unread.push(b)
            }
          })
      )
      return guides
    }

    /** 화면에 보일 직책. org.json에는 예전대로 이 컴퓨터 봇만 적는다. 다른 컴퓨터 봇은 그 컴퓨터가 남긴 상태 줄의 역할을 더한다(0.9.40) */
    const readRoles = async (bots: RawBot[]) => new Map([...org.remoteRoles(), ...(await readGuides(bots))])

    /**
     * 총괄 팀장은 한 명만 둔다. 이 컴퓨터 봇 가운데 다른 봇이 이미 총괄 팀장(옛 비서실장 구간 포함)이면 막는다.
     * 다른 컴퓨터 봇은 SOUL.md를 읽지 않아(readGuides) 셀 수 없다
     */
    const refuseSecondChief = async (botId: string) => {
      const bots = await readBots()
      const unread: RawBot[] = []
      const guides = await readGuides(bots, unread)
      const other = bots.find((b) => b.id !== botId && roleFromGuide(guides.get(b.id)) === '총괄 팀장')
      if (other) throw new Error(tr`「${other.name}」 봇이 이미 총괄 팀장입니다. 총괄 팀장은 한 명만 둘 수 있어 저장하지 않았습니다. 그 봇의 지침을 먼저 바꿔 주세요.`)
      const unknown = unread.find((b) => b.id !== botId)
      if (unknown) throw new Error(tr`「${unknown.name}」 봇의 SOUL.md를 읽지 못해 총괄 팀장이 이미 있는지 확인하지 못했습니다. 총괄 팀장은 한 명만 둘 수 있어 저장하지 않았습니다.`)
    }

    // ── 봇·자동화·새 폴더 미리보기 ─────────────────────────────

    const rowsOf = async (pending: Pending) => {
      if (pending.kind === 'bot') {
        const [bots, recs, cat] = await Promise.all([readBots(), records(), catalog()])
        return [botRow(localBot(bots, pending.name), pending.name, pending.want, recs, cat)]
      }
      if (pending.kind === 'automation') {
        const [autos, cat] = await Promise.all([readAutos(), catalog()])
        return pending.ids.map((id) => automationRow(autos.find((a) => a.id === id), id, pending.want, cat))
      }
      const folders = await readFolders()
      return pending.paths.map((path) => registerRow(folders.candidates.find((c) => c.path === path), path))
    }

    const makePlan = async (pending: Pending, title: string, notes: string[]): Promise<ChangePlan> => {
      const kind = pending.kind
      const plan: ChangePlan = { id: newId('c'), kind, title, rows: await rowsOf(pending), notes, createdAt: deps.now() }
      changePlans.set(plan.id, { plan, pending })
      return plan
    }

    orca.panels.handle('bots.preview', ({ bot, model, effort }) =>
      makePlan({ kind: 'bot', name: bot, want: { model, effort } }, tr`봇 모델·강도: ${bot}`, [
        tr`Orca에는 봇의 지금 모델·강도를 읽는 명령이 없어, 「전」은 이 플러그인이 마지막으로 적용한 값입니다.`,
        tr`그 봇의 기본값을 쓰는 열린 채팅은 다음 차례부터 바뀐 값을 씁니다.`
      ])
    )

    orca.panels.handle('automations.preview', ({ ids, agent, model, effort }) =>
      makePlan({ kind: 'automation', want: { agent, model, effort }, ids }, tr`자동화 AI·모델·강도`, [
        tr`되돌리려면 같은 화면에서 이전 AI·모델·강도로 다시 바꿉니다.`,
        tr`모델·강도를 비우면 그 AI의 기본값을 씁니다.`
      ])
    )

    // ── 새 폴더 후보 ──────────────────────────────────────────
    const dismissedList = async () => ((await orca.storage.get('folderDismissed')) as { version: 1; paths: string[] } | null)?.paths ?? []

    async function readFolders(): Promise<Folders> {
      const s = await settings()
      const dismissed = await dismissedList()
      const { watchDir } = await deps.options()
      const root = watchDir ? fromTilde(watchDir) : deps.workspaceRoot
      const base = { root, dismissed, autoRegister: s.autoRegister, scannedAt: deps.now() }
      try {
        const { repos } = (await deps.run(['repo', 'list'])) as { repos: RawRepo[] }
        const candidates = await deps.scan({ root, repos: repos ?? [], home: deps.home, dismissed, protectedPaths: s.protectedPaths })
        return { ...base, candidates, error: '' }
      } catch (error) {
        return { ...base, candidates: [], error: error instanceof Error ? error.message : String(error) }
      }
    }

    orca.panels.handle('folders.read', () => readFolders())

    const register = async (candidates: FolderCandidate[], source: JournalEntry['source']): Promise<Outcome[]> => {
      const { repos } = (await deps.run(['repo', 'list'])) as { repos: RawRepo[] }
      const known = new Set((repos ?? []).map((r) => r.id))
      const outcomes: Outcome[] = []
      for (const c of candidates) {
        const entry = await performRegister(deps.run, c, known, { source, now: deps.now(), id: newId('j') })
        outcomes.push({ name: c.name, ok: entry.ok, message: entry.message })
      }
      return outcomes
    }

    // ── 적용 ────────────────────────────────────────────────
    // 미리보기 뒤 상태가 바뀌었을 수 있어 다시 계산하고, 지금도 가능한 줄만 실행한다.
    orca.panels.handle('changes.apply', async ({ planId }) => {
      const saved = changePlans.get(planId)
      changePlans.delete(planId)
      if (!saved || deps.now() - saved.plan.createdAt > PLAN_TTL_MS) {
        throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.`)
      }
      const okKeys = new Set(saved.plan.rows.filter((r) => r.ok).map((r) => r.key))
      const fresh = (await rowsOf(saved.pending)).filter((r) => okKeys.has(r.key))
      const skipped: Outcome[] = fresh.filter((r) => !r.ok).map((r) => ({ name: r.name, ok: false, message: tr`미리보기 뒤 바뀌어 건너뜀: ${r.reason}` }))
      const runnable = fresh.filter((r) => r.ok)
      const outcomes: Outcome[] = []
      const pending = saved.pending
      if (pending.kind === 'bot' && runnable.length > 0) {
        const bots = await readBots()
        const bot = localBot(bots, pending.name)
        const before = bot ? await currentModel(bot.id, bot.name) : null
        const entry = await performBotSet(deps.run, pending.name, pending.want, before, {
          source: 'panel',
          now: deps.now(),
          id: newId('j')
        }, botRef(bots, pending.name))
        if (entry.ok) await saveBotRecord(entry)
        outcomes.push({ name: pending.name, ok: entry.ok, message: entry.message })
      } else if (pending.kind === 'automation') {
        for (const row of runnable) {
          const entry = await performAutomationEdit(deps.run, row.key, pending.want, { source: 'panel', now: deps.now(), id: newId('j') })
          outcomes.push({ name: row.name, ok: entry.ok, message: entry.message })
        }
      } else if (pending.kind === 'register') {
        const folders = await readFolders()
        const picked = runnable.map((r) => folders.candidates.find((c) => c.path === r.key)).filter((c): c is FolderCandidate => Boolean(c))
        outcomes.push(...(await register(picked, 'panel')))
      }
      changed()
      return [...outcomes, ...skipped]
    })

    /** 지금 모델·강도. Orca 저장소를 읽지 못하면 HOM 기록, 그것도 없으면 null(되돌릴 값 모름) */
    const currentModel = async (id: string, name: string) => {
      const launches = await readLaunches()
      const recs = await records()
      if (!launches && !recs.bots[name]) return null
      return botModel(id, name, launches, recs)
    }

    const saveBotRecord = async (entry: JournalEntry) => {
      if (entry.change?.kind !== 'bot') return
      const recs = await records()
      recs.bots[entry.change.bot] = { ...entry.change.after, at: entry.at }
      await orca.storage.set('botRecords', recs)
      // 저장소의 「바꾸기 전 값」은 앞서 기억한 것이 있으면 그 값(저장소가 아직 그대로라서)
      const change = entry.change
      const bot = localBot(await readBots(), change.bot)
      const before = bot ? (pendingSets.get(bot.id)?.before ?? change.before) : null
      if (bot && before) pendingSets.set(bot.id, { before: { model: before.model ?? null, effort: before.effort ?? null }, after: change.after })
    }

    // ── SOUL.md ─────────────────────────────────────────────
    // 0.9.28 이름으로 찾는 봇은 이 컴퓨터 봇뿐이다. 다른 컴퓨터 봇은 이름이 같아도 고르지 않고,
    // 패널이 봇 id와 컴퓨터로 골라 guide.ask(src/remoteguide.ts)로 부탁 글을 보낸다
    const botByName = async (name: string) => {
      const bots = await readBots()
      const bot = localBot(bots, name)
      if (!bot) throw new Error(tr`봇을 찾지 못했습니다: ${name}`)
      return { bot, ids: new Set(bots.map((b) => b.id)), ref: botRef(bots, name) }
    }

    const homeOf = async (botId: string) => {
      const home = await deps.soul.home(botId)
      if (!home) throw new Error(tr`봇 홈 폴더를 찾지 못했습니다.`)
      return home
    }

    orca.panels.handle('soul.preview', async ({ bot: name, role }) => {
      const { bot } = await botByName(name)
      if (role === '총괄 팀장') await refuseSecondChief(bot.id)
      const path = join(await homeOf(bot.id), 'SOUL.md')
      const before = await deps.soul.read(path)
      const { next, mode } = applyBlock(before, blockFor(role, await settings()))
      const plan: SoulPlan = {
        id: newId('s'),
        bot: name,
        role,
        path,
        mode,
        diff: compactDiff(diffLines(before, next)),
        createdAt: deps.now()
      }
      soulPlans.set(plan.id, { plan, botId: bot.id, before, next, beforeHash: hashText(before) })
      return plan
    })

    orca.panels.handle('soul.apply', async ({ planId }) => {
      const saved = soulPlans.get(planId)
      soulPlans.delete(planId)
      if (!saved || deps.now() - saved.plan.createdAt > PLAN_TTL_MS) throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.`)
      const { plan } = saved
      const entry = baseSoulEntry('soul-apply', plan.bot, null)
      try {
        if (plan.mode === 'same') throw new Error(tr`이미 같은 지침이 들어 있어 바꿀 것이 없습니다.`)
        const { ids } = await botByName(plan.bot)
        const now = await deps.soul.read(plan.path)
        if (hashText(now) !== saved.beforeHash) throw new Error(tr`미리보기 뒤 SOUL.md가 바뀌었습니다. 다시 미리보기 해 주세요.`)
        // 구간 밖 글은 그대로여야 함(끝에 더할 때 생기는 빈 줄만 다름)
        if (outside(saved.next).trimEnd() !== outside(now).trimEnd()) throw new Error(tr`구간 밖 글이 달라져 반영하지 않습니다.`)
        await deps.soul.backup(plan.bot, entry.at, now)
        await deps.soul.write(plan.path, saved.next, ids)
        const written = await deps.soul.read(plan.path)
        entry.change = { kind: 'soul', bot: plan.bot, path: plan.path, backup: now, beforeHash: saved.beforeHash, afterHash: hashText(written) }
        entry.ok = true
        entry.message = tr`${say(plan.role)} 지침을 ${plan.mode === 'insert' ? tr`더했습니다` : tr`바꿨습니다`}. 반영 전 원본은 OrcaBoard 자료 폴더의 backups/soul/에 남겼습니다.`
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      changed()
      return { name: plan.bot, ok: entry.ok, message: entry.message }
    })

    // 「지침 다시 적용」: guides.json을 고친 뒤, 저장된 역할 그대로 사무실 지침 구간만 새 문안으로 다시 씀.
    // 드롭다운은 같은 역할을 다시 고르면 쓰지 않아(nextSoul) 이 길을 따로 둔다.
    // 0.9.36 다른 컴퓨터 봇은 그 컴퓨터가 남긴 상태 줄로 미리 보이고, 적용하면 그 컴퓨터에 요청 줄을 남겨 그 컴퓨터가 자기 봇에 씀(src/remotereapply.ts)

    /** 이 컴퓨터 봇들의 다시 적용 줄과 쓸 글. 이 컴퓨터의 미리보기와 다른 컴퓨터에서 온 요청이 함께 씀 */
    const planLocalReapply = async (bots: RawBot[], s: Settings) => {
      const rows: ReapplyRow[] = []
      const writes: ReapplyWrite[] = []
      for (const b of bots) {
        const row: ReapplyRow = { name: b.name, computer: null, role: null, status: 'skip', reason: '' }
        rows.push(row)
        // 드롭다운(nextSoul)과 같은 까닭: 문안 파일이 없는 컴퓨터에서 구간을 예시 문안으로 덮지 않는다
        if (!s.sections) {
          row.reason = s.guidesError ? tr`지침 문안 파일(${PROFILE_NAME})을 읽지 못해 다시 적용하지 않습니다: ${s.guidesError}` : tr`이 컴퓨터에 지침 문안 파일(${PROFILE_NAME})이 없어 다시 적용하지 않습니다.`
          continue
        }
        try {
          const path = join(await homeOf(b.id), 'SOUL.md')
          const before = await deps.soul.read(path)
          const out = reapplyBlock(before, s)
          row.role = out.role
          if ('skip' in out) row.reason = out.skip
          else if (out.next === null) {
            row.status = 'same'
            row.reason = tr`이미 새 문안과 같아 쓰지 않습니다.`
          } else {
            row.status = 'change'
            row.reason = tr`${say(out.role)} 지침 구간을 새 문안으로 다시 씁니다.`
            writes.push({ name: b.name, path, before, next: out.next })
          }
        } catch (error) {
          row.reason = error instanceof Error ? error.message : String(error)
        }
      }
      return { rows, writes }
    }

    const writeReapply = async (writes: ReapplyWrite[], ids: Set<string>): Promise<Outcome[]> => {
      const outcomes: Outcome[] = []
      for (const w of writes) {
        // 구간 밖 글은 한 글자도 바뀌지 않아야 함. 미리보기 뒤 바뀐 파일은 writeSoulWithRecord가 해시로 거름
        if (outside(w.next) !== outside(w.before)) {
          outcomes.push({ name: `${w.name} · SOUL.md`, ok: false, message: tr`구간 밖 글이 달라져 쓰지 않았습니다.` })
          continue
        }
        outcomes.push(await writeSoulWithRecord(w.name, w.path, w.before, w.next, ids, tr`봇 지침 구간을 새 문안으로 다시 썼습니다. 바꾸기 전 원본은 OrcaBoard 자료 폴더의 backups/soul/에 남겼습니다.`))
      }
      return outcomes
    }

    /** 이 설치의 번호. 다른 컴퓨터가 요청의 받을 곳으로 쓴다. 처음 한 번 만들어 플러그인 저장소에 둠 */
    let selfPromise: Promise<string> | null = null
    const selfId = () =>
      (selfPromise ??= (async () => {
        const saved = await orca.storage.get('guideSelf')
        if (typeof saved === 'string' && SELF_ID.test(saved)) return saved
        const made = randomBytes(8).toString('hex')
        await orca.storage.set('guideSelf', made)
        return made
      })())

    /** 이 플러그인이 그 서버(null이면 이 컴퓨터)에 남긴 기록 줄. 읽지 못하면 throw */
    const logLines = async (on: string | null): Promise<string[]> => {
      if (!deps.pluginKey) throw new Error(tr`이 설치의 플러그인 key를 모릅니다.`)
      const key = on === null ? deps.pluginKey : ((await deps.keyOn?.(on)) ?? deps.pluginKey)
      const args = ['plugin', 'logs', key, ...(on === null ? [] : ['--environment', on])]
      const result = (await deps.run(args, { purpose: 'avatar' })) as { lines?: { line?: unknown }[] } | null
      return (result?.lines ?? []).map((entry) => String(entry?.line ?? ''))
    }

    /** 다른 컴퓨터 봇의 줄. 서버마다 그 컴퓨터의 최근 상태 줄을 읽어, 이 컴퓨터의 문안과 그 컴퓨터의 숫자로 만들 구간과 견줌 */
    const planRemoteReapply = async (bots: RawBot[], s: Settings) => {
      const rows: ReapplyRow[] = []
      const sends: ReapplySend[] = []
      const byServer = new Map<string, RawBot[]>()
      for (const b of bots) if (b.server) byServer.set(b.server.on, [...(byServer.get(b.server.on) ?? []), b])
      const me = deps.pluginKey ? await selfId() : ''
      for (const [on, list] of byServer) {
        const computer = screenName(list[0].server!.name)
        const skipAll = (reason: string) => list.forEach((b) => rows.push({ name: b.name, computer, role: null, status: 'skip', reason }))
        if (!deps.pluginKey) {
          skipAll(tr`이 설치의 플러그인 key를 몰라 다른 컴퓨터에 요청을 보낼 수 없습니다.`)
          continue
        }
        if (!s.sections) {
          skipAll(tr`이 컴퓨터에 지침 문안 파일(${PROFILE_NAME})이 없어 보낼 문안이 없습니다.`)
          continue
        }
        if (cleanJson(JSON.stringify(s.sections)).removed > 0) {
          skipAll(tr`지침 문안에 비밀값처럼 보이는 줄이 있어 다른 컴퓨터로 보내지 않습니다. 그 줄을 문안에서 빼 주세요.`)
          continue
        }
        let state: GuideState | null
        try {
          state = latestState(await logLines(on))
        } catch {
          skipAll(tr`연결 안 됨: 그 컴퓨터의 기록을 읽지 못했습니다.`)
          continue
        }
        if (!state) skipAll(tr`그 컴퓨터의 OrcaBoard가 남긴 상태가 없습니다. 설치되어 켜져 있는지, 옛 판(0.9.35 이하)은 아닌지 확인해 주세요. 방금 켰다면 1분 뒤 다시 눌러 주세요.`)
        else if (!state.reads.includes(me)) skipAll(tr`연결 안 됨: 그 컴퓨터가 이 컴퓨터의 기록을 읽지 못해 요청이 닿지 않습니다(한쪽 연결). 이 컴퓨터에서 방금 켰다면 1분 뒤 다시 눌러 주세요.`)
        else if (!state.receive) skipAll(tr`그 컴퓨터에서 「다른 컴퓨터의 지침 다시 적용 받기」 설정이 꺼져 있습니다.`)
        else {
          const stale = deps.now() - state.at > STATE_STALE_MS ? tr` 그 컴퓨터의 상태가 오래되어 적용할 때 다시 확인합니다.` : ''
          const asked: string[] = []
          for (const b of list) {
            const got = state.bots.find((x) => x.id === b.id)
            const row: ReapplyRow = { name: b.name, computer, role: got?.role ?? null, status: 'skip', reason: '' }
            rows.push(row)
            if (!got) row.reason = tr`그 컴퓨터가 남긴 상태에 없는 봇입니다. 잠시 뒤 다시 눌러 주세요.`
            else if (got.skip !== null || got.role === null) row.reason = got.skip ?? tr`역할을 알 수 없습니다.`
            else if (got.hash === expectedHash(got.role, state.numbers, s.sections)) {
              row.status = 'same'
              row.reason = tr`이미 새 문안과 같아 쓰지 않습니다.${stale}`
            } else {
              row.status = 'change'
              row.reason = tr`${say(got.role)} 지침 구간을 새 문안으로 다시 쓰도록 ${computer}에 요청합니다.${stale}`
              asked.push(b.id)
            }
          }
          for (let i = 0; i < asked.length; i += MAX_ASK_BOTS) sends.push({ on, computer, to: state.self, bots: asked.slice(i, i + MAX_ASK_BOTS) })
        }
      }
      return { rows, sends }
    }

    orca.panels.handle('guide.reapply.preview', async ({ bot: only, remoteId }) => {
      const s = await settings()
      const all = await readBots()
      const local = remoteId === undefined ? all.filter((b) => !b.server && (only === null || b.name === only)) : []
      const others = remoteId !== undefined ? all.filter((b) => b.server && b.id === remoteId) : only === null ? all.filter((b) => b.server) : []
      if ((only !== null || remoteId !== undefined) && local.length + others.length === 0) throw new Error(tr`봇을 찾지 못했습니다: ${only ?? remoteId}`)
      const mine = await planLocalReapply(local, s)
      const remote = await planRemoteReapply(others, s)
      const plan: ReapplyPlan = { id: newId('g'), rows: [...mine.rows, ...remote.rows], createdAt: deps.now() }
      // 보내는 문안은 미리보기 때의 것. 그 사이 guides.json을 고쳐도 확인한 문안을 보냄
      reapplyPlans.set(plan.id, { plan, writes: mine.writes, sends: remote.sends, sections: s.sections })
      return plan
    })

    /** 다른 컴퓨터에 요청 줄을 남기고, 결과를 기다리는 요청으로 기억함 */
    const sendAsks = async (sends: ReapplySend[], sections: GuideSection[] | null): Promise<Outcome[]> => {
      if (sends.length === 0 || !sections) return []
      const me = await selfId()
      const outcomes: Outcome[] = []
      for (const send of sends) {
        const id = newId('r')
        const at = deps.now()
        const lines = askLines({ id, at, from: me, to: send.to, bots: send.bots }, sections)
        if (!lines) {
          outcomes.push({ name: tr`${send.computer} · 요청`, ok: false, message: tr`지침 문안이 너무 길어 보내지 않았습니다.` })
          continue
        }
        for (const line of lines) orca.log(line)
        remoteAsks.set(id, { id, computer: send.computer, at, bots: send.bots.length, state: 'sent', outcomes: [], on: send.on, to: send.to })
        outcomes.push({ name: tr`${send.computer} · 요청`, ok: true, message: tr`봇 ${send.bots.length}개의 다시 적용을 요청했습니다. 그 컴퓨터가 1분 안팎에 읽고 쓰면 결과를 알림으로 알립니다.` })
      }
      for (const old of [...remoteAsks.keys()].slice(0, Math.max(0, remoteAsks.size - KEEP_ASKS))) remoteAsks.delete(old)
      return outcomes
    }

    orca.panels.handle('guide.reapply.apply', async ({ planId }) => {
      const saved = reapplyPlans.get(planId)
      reapplyPlans.delete(planId)
      if (!saved || deps.now() - saved.plan.createdAt > PLAN_TTL_MS) throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 눌러 주세요.`)
      const ids = new Set((await readBots()).map((b) => b.id))
      const outcomes = [...(await writeReapply(saved.writes, ids)), ...(await sendAsks(saved.sends, saved.sections))]
      if (outcomes.length === 0) outcomes.push({ name: tr`지침 다시 적용`, ok: true, message: tr`다시 쓸 봇이 없습니다.` })
      changed()
      return outcomes
    })

    const DONE_TEXT: Record<Done['state'], string> = {
      done: tr`처리했습니다.`,
      off: tr`그 컴퓨터에서 받기 설정이 꺼져 있어 쓰지 않았습니다.`,
      expired: tr`그 컴퓨터가 늦게 받아 시간 초과로 쓰지 않았습니다.`,
      older: tr`더 새 요청을 이미 적용해 쓰지 않았습니다.`,
      invalid: tr`요청을 온전히 받지 못해 쓰지 않았습니다.`
    }

    /** 그 서버의 기록에서 기다리는 요청의 결과 줄을 찾아 반영함. 결과가 오면 알림 한 번 */
    const WAITING = new Set<RemoteReapply['state']>(['sent', 'timeout'])
    const settleAsks = (on: string, lines: string[]) => {
      for (const line of lines) {
        const done = parseDone(line)
        const ask = done ? remoteAsks.get(done.id) : undefined
        if (!done || !ask || ask.on !== on || ask.to !== done.from || !WAITING.has(ask.state)) continue
        Object.assign(ask, { state: done.state, outcomes: done.outcomes })
        const failed = done.outcomes.filter((o) => !o.ok).length
        void notify(tr`지침 다시 적용`, `${ask.computer}: ${DONE_TEXT[done.state]}${done.state === 'done' && failed > 0 ? tr` 실패·제외 ${failed}건이 있습니다.` : ''}`)
        changed()
      }
    }

    const expireAsks = () => {
      for (const ask of remoteAsks.values()) if (ask.state === 'sent' && deps.now() - ask.at > ASK_WAIT_MS) ask.state = 'timeout'
    }

    const remoteAskList = (): RemoteReapply[] =>
      [...remoteAsks.values()].sort((a, b) => b.at - a.at).map(({ id, computer, at, bots, state, outcomes }) => ({ id, computer, at, bots, state, outcomes }))

    orca.panels.handle('guide.reapply.remote', async () => {
      const waiting = new Set([...remoteAsks.values()].filter((a) => a.state === 'sent').map((a) => a.on))
      for (const on of waiting) settleAsks(on, await logLines(on).catch(() => []))
      expireAsks()
      return remoteAskList()
    })

    // ── 0.9.36 받는 쪽: 다른 컴퓨터에서 온 요청 ───────────────────────

    /** 받은 문안으로 이 컴퓨터 guides.json의 sections만 바꿈. 바꾸기 전 파일은 backups/guides/에 남기고, sections 밖 값은 그대로 둠 */
    const writeGuides = async (sections: GuideSection[]): Promise<Outcome> => {
      const name = PROFILE_NAME
      try {
        const dir = await dataDir()
        const path = join(dir, PROFILE_NAME)
        const raw = await fs.read(path)
        let obj: Record<string, unknown> = { version: 1 }
        if (raw) {
          try {
            const value: unknown = JSON.parse(toText(raw))
            if (value && typeof value === 'object' && !Array.isArray(value)) obj = value as Record<string, unknown>
          } catch {}
        }
        if (JSON.stringify(obj.sections) === JSON.stringify(sections)) return { name, ok: true, message: tr`지침 문안이 이미 같아 쓰지 않았습니다.` }
        if (raw) await fs.write(join(dir, 'backups', 'guides', `guides-${deps.now()}.json`), raw)
        await fs.write(path, toBytes(`${JSON.stringify({ ...obj, sections }, null, 2)}\n`))
        return { name, ok: true, message: tr`지침 문안(sections)을 받은 문안으로 바꿨습니다. 바꾸기 전 파일은 OrcaBoard 자료 폴더의 backups/guides/에 남겼습니다.` }
      } catch (error) {
        return { name, ok: false, message: tr`지침 문안을 쓰지 못해 봇 지침도 바꾸지 않았습니다: ${error instanceof Error ? error.message : String(error)}` }
      }
    }

    /** 요청 하나 처리. 받기 꺼짐·시간 초과·틀림·더 새 요청 적용됨이면 쓰지 않음 */
    const receiveAsk = async (ask: Ask, me: string, lastAt: number): Promise<Done> => {
      const done = (state: Done['state'], outcomes: Outcome[] = []): Done => ({ id: ask.id, at: deps.now(), from: me, state, outcomes })
      if (!(await settings()).receiveGuides) return done('off')
      if (deps.now() - ask.at > ASK_TTL_MS) return done('expired')
      if (!ask.sections) return done('invalid')
      if (ask.at < lastAt) return done('older')
      const guides = await writeGuides(ask.sections)
      if (!guides.ok) return done('done', [guides])
      const s = await settings()
      const all = await readBots()
      const targets = all.filter((b) => !b.server && ask.bots.includes(b.id))
      const { rows, writes } = await planLocalReapply(targets, s)
      const written = await writeReapply(writes, new Set(all.map((b) => b.id)))
      const missing = ask.bots.filter((id) => !targets.some((b) => b.id === id)).map((id) => ({ name: id, ok: false, message: tr`이 컴퓨터에 없는 봇입니다.` }))
      const others = rows.filter((r) => r.status !== 'change').map((r) => ({ name: r.name, ok: r.status === 'same', message: r.reason }))
      const count = written.filter((o) => o.ok).length
      if (count > 0) {
        changed()
        void notify(tr`지침 다시 적용`, tr`다른 컴퓨터의 요청으로 봇 ${count}개의 봇 지침 구간을 다시 썼습니다. 바꾸기 전 원본은 backups/soul/에 있습니다.`)
      }
      return done('done', [guides, ...written, ...others, ...missing])
    }

    /** 처리한 요청 번호(최근 100개)와 적용한 가장 새 요청의 시각. 같은 요청을 두 번 쓰지 않고, 늦게 온 옛 요청이 새 문안을 덮지 않게 함 */
    type Received = { version: 1; ids: string[]; lastAt: number }
    const receiveAsks = async (asks: Ask[], me: string) => {
      const saved = (await orca.storage.get('guideReceived')) as Received | null
      const rec: Received = saved?.version === 1 ? saved : { version: 1, ids: [], lastAt: 0 }
      for (const ask of [...asks].sort((a, b) => a.at - b.at)) {
        if (rec.ids.includes(ask.id)) continue
        const done = await receiveAsk(ask, me, rec.lastAt)
        if (done.state === 'done') rec.lastAt = Math.max(rec.lastAt, ask.at)
        rec.ids = [...rec.ids, ask.id].slice(-100)
        await orca.storage.set('guideReceived', rec)
        orca.log(doneLine(done))
      }
    }

    /** 상태 줄을 바뀌었거나 30분이 지났거나 기록에서 사라졌을 때만 남김. mine은 기록에 자기 상태가 온전히 있는지 */
    const stateKeeper = (mine: (lines: string[]) => boolean) => {
      let lastKey = ''
      let at = -Infinity
      let checkedAt = -Infinity
      return async (key: string, make: () => string[] | null) => {
        let due = key !== lastKey || deps.now() - at >= STATE_BEAT_MS
        if (!due && deps.now() - checkedAt >= STATE_CHECK_MS) {
          checkedAt = deps.now()
          due = !mine(await logLines(null))
        }
        if (!due) return
        const lines = make() ?? [tr`이 컴퓨터의 봇이 너무 많아 다른 컴퓨터가 읽을 상태를 남기지 않았습니다.`]
        for (const line of lines) orca.log(line)
        lastKey = key
        at = deps.now()
      }
    }

    /** 자기 상태 줄: 이 컴퓨터 봇마다 역할과 구간 해시(또는 다시 쓰지 않는 까닭) */
    let self = ''
    const keepGuideState = stateKeeper((lines) => latestState(lines)?.self === self)
    const publishState = async (me: string, reads: string[]) => {
      const s = await settings()
      const bots: StateBot[] = []
      for (const b of (await readBots()).filter((x) => !x.server)) {
        try {
          const text = await deps.soul.read(join(await homeOf(b.id), 'SOUL.md'))
          const out = reapplyBlock(text, s)
          bots.push('skip' in out ? { id: b.id, name: b.name, role: null, hash: null, skip: out.skip } : { id: b.id, name: b.name, role: out.role, hash: blockHash(text), skip: null })
        } catch (error) {
          bots.push({ id: b.id, name: b.name, role: null, hash: null, skip: error instanceof Error ? error.message : String(error) })
        }
      }
      const state: GuideState = { at: deps.now(), self: me, receive: s.receiveGuides, numbers: { warn5h: s.warn5h, warnWeekly: s.warnWeekly, workerLimit: s.workerLimit }, bots, reads }
      self = me
      await keepGuideState(JSON.stringify({ ...state, at: 0 }), () => guideStateLines(state))
    }

    /** 다른 컴퓨터 self → 그 상태 줄을 마지막으로 읽은 시각. 잠깐 끊겨도 「한쪽 연결」로 흔들리지 않게 45분 동안 둠 */
    const seen = new Map<string, number>()

    /** 30초마다: 연결된 컴퓨터의 기록에서 이 컴퓨터로 온 요청과 보낸 요청의 결과를 읽고, 요청을 처리하고, 자기 상태 줄을 남김 */
    const tickRemoteGuide = async () => {
      if (!deps.pluginKey || deps.leader?.() === false) return
      try {
        const me = await selfId()
        const servers = new Map((await readBots()).flatMap((b) => (b.server?.on ? [[b.server.on, b.server.name] as const] : [])))
        const incoming: Ask[] = []
        const orgAsks: { packets: Packet[]; computer: string }[] = []
        for (const [on, server] of servers) {
          let lines: string[]
          try {
            lines = await logLines(on)
          } catch {
            continue
          }
          const state = latestState(lines)
          if (state) seen.set(state.self, deps.now())
          settleAsks(on, lines)
          incoming.push(...asksFor(lines, me))
          const packets = await org.scan(on, lines)
          if (packets.length > 0) orgAsks.push({ packets, computer: screenName(server) })
        }
        expireAsks()
        if (incoming.length > 0) await busy.run(() => receiveAsks(incoming, me))
        for (const { packets, computer } of orgAsks) await busy.run(() => org.receive(packets, computer))
        const reads = [...seen].filter(([, at]) => deps.now() - at <= STATE_STALE_MS).map(([self]) => self).sort()
        await publishState(me, reads)
        await org.publish(reads)
      } catch (error) {
        orca.log(`다른 컴퓨터 지침 요청 확인 실패: ${error}`)
      }
    }

    // ── 0.9.40 총괄 팀장의 조직 설정(src/office/orgcontrol.ts) ─────────────

    /** 이 컴퓨터 봇마다 지금 역할·SOUL.md·모델·강도. 읽지 못한 봇은 뺌 */
    const readOrgBots = async (): Promise<OrgNow[]> => {
      const [bots, launches, recs] = await Promise.all([readBots(), readLaunches(), records()])
      const rows = await Promise.all(
        bots
          .filter((b) => !b.server)
          .map(async (raw): Promise<OrgNow[]> => {
            try {
              const soul = await deps.soul.read(join(await homeOf(raw.id), 'SOUL.md'))
              return [{ id: raw.id, raw, soul, role: guideRoleOf(soul), hash: hashText(soul), ...botModel(raw.id, raw.name, launches, recs) }]
            } catch {
              return []
            }
          })
      )
      return rows.flat()
    }

    const org = createOrgControl({
      now: deps.now,
      newId: () => `o-${randomBytes(8).toString('hex')}`,
      selfId,
      log: (line) => orca.log(line),
      logLines,
      bots: readBots,
      local: readOrgBots,
      chats: async (botId) => ((await deps.run(['bot', 'chats', '--bot', botId], { purpose: 'org-caller' })) as { chats?: { id: string; closed?: boolean }[] }).chats ?? [],
      settings: async () => {
        const s = await settings()
        return { receive: s.receiveOrg, guides: s.sections !== null }
      },
      composeSoul: (now, set) => composeSoul(now.id, now.soul, set.soul, set.purpose, set.role ?? 'keep'),
      modelProblem: async (agent, model, effort) => choiceProblem(await catalog(), agent, model, effort),
      save: (input) => saveBot(input),
      notify: (title, body) => notify(title, body),
      publish: stateKeeper((lines) => latestOrgState(lines)?.self === self),
      storage: { get: (key) => orca.storage.get(key), set: (key, value) => orca.storage.set(key, value) }
    })
    const orgCommand: OrgCommand = (session, name, input) => busy.run(() => org.command(session, name, input))
    deps.orgCommand?.(orgCommand)

    orca.panels.handle('org.remote.preview', ({ id, role }) => org.previewRemoteRole(id, role))
    orca.panels.handle('org.remote.apply', async ({ planId }) => {
      await org.applyFromPanel(planId)
      return null
    })
    orca.panels.handle('org.remote.asks', () => org.sentAsks())

    // ── 0.9.37 지침이 바뀌면 자동 다시 적용 ─────────────────────
    // guides.json의 sections가 마지막으로 자동 적용한 것과 다르면(기억이 없으면 처음 켠 것으로 보고) 이 컴퓨터 봇에
    // 버튼과 같은 planLocalReapply·writeReapply로 다시 씀. 한 번 돈 문안은 봇별 실패가 있어도 다시 시도하지 않음

    type AutoSaved = { version: 1; hash: string; last: AutoReapply }

    const tickAutoReapply = async () => {
      if (deps.leader?.() === false) return
      try {
        const s = await settings()
        // 파일이 없거나 쓰는 중이라 JSON이 깨졌으면 sections가 null: 기억하지 않고 다음 확인 때 다시 봄
        if (!s.autoReapply || !s.sections) return
        const hash = hashText(JSON.stringify(s.sections))
        const saved = (await orca.storage.get('guideAuto')) as AutoSaved | null
        if (saved?.version === 1 && saved.hash === hash) return
        const last = await busy.run(async () => {
          const all = await readBots()
          const { rows, writes } = await planLocalReapply(all.filter((b) => !b.server), s)
          const written = await writeReapply(writes, new Set(all.map((b) => b.id)))
          const result: AutoReapply['rows'] = [
            ...writes.map((w, i) => ({ name: w.name, status: written[i].ok ? ('written' as const) : ('failed' as const), reason: written[i].message })),
            ...rows.filter((r) => r.status === 'skip').map((r) => ({ name: r.name, status: 'skip' as const, reason: r.reason }))
          ]
          const count = (status: string) => result.filter((r) => r.status === status).length
          return { at: deps.now(), written: count('written'), failed: count('failed'), same: rows.filter((r) => r.status === 'same').length, skipped: count('skip'), rows: result }
        })
        const next: AutoSaved = { version: 1, hash, last }
        await orca.storage.set('guideAuto', next)
        if (last.written + last.failed === 0) return
        changed()
        const failed = last.failed > 0 ? tr`, ${last.failed}개 실패` : ''
        await notify(tr`지침 다시 적용`, tr`${last.written}개 다시 씀, ${last.same}개 이미 같음, ${last.skipped}개 건너뜀${failed}. 바꾸기 전 원본은 backups/soul/에 있습니다.`)
      } catch (error) {
        orca.log(`지침 자동 다시 적용 실패: ${error}`)
      }
    }

    orca.panels.handle('guide.reapply.auto', async () => ((await orca.storage.get('guideAuto')) as AutoSaved | null)?.last ?? null)

    function baseSoulEntry(action: JournalAction, bot: string, undoOf: string | null): JournalEntry {
      return {
        id: newId('j'),
        at: deps.now(),
        action,
        source: undoOf ? 'undo' : 'panel',
        target: { repoId: '', name: bot, path: '', home: '', kind: 'folder' },
        before: { hidden: false, registered: true },
        after: { hidden: false, registered: true },
        ok: false,
        message: '',
        undoOf,
        undoneBy: null
      }
    }

    // ── 0.3.0 프로젝트: 고른 것에 바로 적용 ─────────────────────
    // 미리보기 없이 바로 하되, 보호 규칙에 걸린 줄은 하지 않고 까닭을 돌려준다. 기록과 되돌리기는 그대로
    orca.panels.handle('projects.act', async ({ action, ids }) => {
      const { rows } = await readProjects()
      const planned = planRows(action, ids, rows).rows
      const byId = new Map(rows.map((r) => [r.id, r]))
      const runnable = planned.filter((r) => r.ok).map((r) => byId.get(r.id)!)
      const skipped: Outcome[] = planned.filter((r) => !r.ok).map((r) => ({ name: r.name, ok: false, message: r.reason }))
      const outcomes = [...(await run(action, runnable, 'panel')), ...skipped]
      changed()
      return outcomes
    })

    // ── 0.3.0 조직: 봇 설정 ──────────────────────────────────
    const fs = deps.backup.fs
    const botHome = async (name: string) => {
      const found = await botByName(name)
      return { ...found, home: await homeOf(found.bot.id) }
    }

    const skillsOf = async (home: string) => (await fs.list(join(home, 'skills'))).filter((e) => e.kind === 'dir').map((e) => e.name).sort()

    /** 봇 자신의 도구와 받은 도구 수(orca bot tools). 읽지 못하면 null */
    const readTools = async (ref: string): Promise<BotDetail['tools']> => {
      try {
        const r = (await deps.run(['bot', 'tools', '--bot', ref])) as { own?: { name?: string; detail?: string }[]; inherited?: unknown[] }
        return {
          own: (r.own ?? []).filter((t) => typeof t.name === 'string').map((t) => ({ name: t.name!, detail: cleanDetail(t.detail ?? '') })),
          inherited: Array.isArray(r.inherited) ? r.inherited.length : 0
        }
      } catch {
        return null
      }
    }

    const botDetail = async (name: string): Promise<BotDetail> => {
      const { bot, home, ref } = await botHome(name)
      const path = join(home, 'SOUL.md')
      const soul = await deps.soul.read(path)
      const [launches, recs, autos, items, memory, tools] = await Promise.all([
        readLaunches(),
        records(),
        deps.run(['automations', 'list']) as Promise<{ automations: (RawAutomation & { rrule?: string | null })[] }>,
        deps.state.openItems(),
        fs.read(join(home, 'MEMORY.md')),
        readTools(ref)
      ])
      const memoryText = memory ? toText(memory) : null
      const now = botModel(bot.id, name, launches, recs)
      return {
        id: bot.id,
        name,
        agent: bot.agent,
        role: roleFromGuide(guideRoleOf(soul)),
        purpose: soulPurpose(soul) || bot.specialty || '',
        model: now.model,
        effort: now.effort,
        modelRead: launches !== null,
        paused: bot.paused === true,
        automations: (autos.automations ?? [])
          .filter((a) => a.bot?.botId === bot.id)
          .map((a) => ({
            id: a.id,
            name: a.name,
            agent: a.bot?.agentSetup?.agent ?? a.agentId ?? null,
            model: setupModel(a.bot?.agentSetup),
            effort: setupEffort(a.bot?.agentSetup),
            schedule: scheduleText(a.rrule),
            enabled: a.enabled !== false
          })),
        openItems: items ? (items.get(bot.id) ?? 0) : null,
        memory: memoryText,
        memoryHash: hashText(memoryText ?? ''),
        soulHash: hashText(soul),
        connectors: Array.isArray(bot.linked) ? bot.linked.filter((x) => typeof x === 'string') : [],
        tools,
        guide: guideRoleOf(soul),
        soul,
        skills: await skillsOf(home),
        path
      }
    }

    orca.panels.handle('bot.read', ({ bot }) => botDetail(bot))

    // 「Orca에서 열기」: 패널의 openExternal은 http·https·mailto만 받아 orca://bot/<id>를 못 씀 → 봇 Home 대화를 --focus로 엶
    orca.panels.handle('bot.open', async ({ bot: name }) => {
      try {
        const { ref } = await botByName(name)
        const { chats } = (await deps.run(['bot', 'chats', '--bot', ref], { purpose: 'open-bot' })) as { chats?: { id: string; title?: string; home?: boolean }[] }
        const chat = chats?.find((c) => c.home) ?? chats?.find((c) => c.title === 'Home') ?? chats?.[0]
        if (!chat) return { name, ok: false, message: tr`열 대화가 없습니다. Orca 왼쪽 봇 목록에서 여세요.` }
        await deps.run(['bot', 'chats', 'open', chat.id, '--bot', ref, '--focus'], { purpose: 'open-bot' })
        return { name, ok: true, message: tr`Orca에서 ${name}의 ${chat.title ?? ''} 대화를 열었습니다. 봇 설정은 그 화면의 봇 메뉴에 있습니다.` }
      } catch (error) {
        return { name, ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    })

    // 봇 id(없으면 이름) → 홈의 bot.json → 그림. 같은 내용이면 다시 읽지 않음
    // 0.9.1 이 컴퓨터에 홈이 없는 봇(원격)은 그 컴퓨터가 남긴 기록에서 찾는다. id로 찾아 이름이 같은 봇과 섞이지 않는다
    const avatarCache = new Map<string, Awaited<ReturnType<typeof readAvatar>>>()
    orca.panels.handle('office.avatar.read', async ({ bot: name, id }) => {
      const botId = typeof id === 'string' && id ? id : (await readBots()).find((b) => b.name === name)?.id
      if (!botId) return null
      const home = await deps.soul.home(botId)
      if (!home) return (await deps.remoteAvatar?.(botId)) ?? null
      const json = await fs.read(join(home, 'bot.json'))
      // 올린 사진은 bot.json이 같아도 파일이 바뀔 수 있어 크기도 본다(0.9.2)
      const key = `${home}|${json ? hashBytes(json) : ''}|${await fs.size(join(home, 'avatar.png')).catch(() => null)}`
      if (!avatarCache.has(key)) avatarCache.set(key, await readAvatar(fs, home, deps.assetsDir))
      return avatarCache.get(key) ?? null
    })

    /** 하는 일 문단과 지침 구간을 바꾼 SOUL.md */
    const nextSoul = async (botId: string, before: string, purpose: string | null, guide: GuideChoice) => {
      let next = before
      if (purpose !== null && purpose.trim() && purpose.trim() !== soulPurpose(before)) next = setSoulPurpose(next, purpose)
      if (guide === 'none') next = removeBlock(next)
      else if (guide !== 'keep' && guideRoleOf(next) !== guide) {
        if (guide === '총괄 팀장') await refuseSecondChief(botId)
        const s = await settings()
        // 사람마다 다른 문안은 guides.json에 있다. 그 파일이 없는 컴퓨터에서 이미 있는 구간을 예시 문안으로 조용히 덮지 않는다.
        if (!s.sections && !s.guidesError && findBlock(next)) throw new Error(tr`이 컴퓨터에 지침 문안 파일(${PROFILE_NAME})이 없어 이미 있는 지침 구간을 예시 문안으로 바꾸지 않습니다. 파일을 두거나 SOUL.md 칸에서 직접 고쳐 주세요.`)
        next = applyBlock(next, blockFor(guide, s)).next
      }
      return next
    }

    /** 저장할 SOUL.md 글. 편집 칸 글(soul, 없으면 null)이 먼저, 그 위에 하는 일·지침 드롭다운. 한 번에 써서 기록 하나로 되돌림 */
    const composeSoul = async (botId: string, before: string, soul: string | null, purpose: string | null, guide: GuideChoice) => {
      // 지침 구간은 「사무실 지침」 드롭다운으로만 바꿈. 편집 글의 구간이 지금 파일과 다르면 쓰지 않음
      if (soul !== null && blockText(soul) !== blockText(before)) throw new Error(tr`SOUL.md 칸에서 봇 지침 구간이 바뀌어 저장하지 않았습니다. 그 구간은 「봇 지침」 드롭다운으로만 바꿉니다.`)
      return nextSoul(botId, soul ?? before, purpose, guide)
    }

    /** SOUL.md 쓰기와 기록(soul-apply). 되돌리기는 0.2.0과 같은 restoreSoul */
    const writeSoulWithRecord = async (name: string, path: string, before: string, next: string, ids: Set<string>, message: string) => {
      const entry = baseSoulEntry('soul-apply', name, null)
      try {
        const now = await deps.soul.read(path)
        if (hashText(now) !== hashText(before)) throw new Error(tr`읽은 뒤 SOUL.md가 바뀌었습니다. 다시 열어 주세요.`)
        await deps.soul.backup(name, entry.at, now)
        await deps.soul.write(path, next, ids)
        const written = await deps.soul.read(path)
        entry.change = { kind: 'soul', bot: name, path, backup: now, beforeHash: hashText(now), afterHash: hashText(written) }
        entry.ok = true
        entry.message = message
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      return { name: `${name} · SOUL.md`, ok: entry.ok, message: entry.message }
    }

    // 저장 한 번으로 모델·강도(bot set)와 SOUL.md(하는 일·지침 구간)를 적용. 바뀐 것만 하고 각각 기록함
    // 0.9.40 총괄 팀장의 조직 설정 명령과 다른 컴퓨터에서 온 요청도 이 함수로 저장함
    const saveBot = async ({ bot: name, model, effort, purpose, guide, soul, soulHash, forget, add, memoryHash }: BotSave): Promise<BotSaveResult> => {
      const outcomes: Outcome[] = []
      const failed: BotSaveResult['failed'] = []
      const changedFiles: NonNullable<BotSaveResult['changed']> = []
      const { bot, ids, home, ref } = await botHome(name)
      const path = join(home, 'SOUL.md')
      // 읽지 못하면 모델만 바뀐 채 끝나지 않게 먼저 읽음
      const before = await deps.soul.read(path)
      const rec = await currentModel(bot.id, name)
      const differs = (want: string | null, now: string | null | undefined) => want !== null && want !== '' && want !== (now ?? RESET)
      if (differs(model, rec?.model) || differs(effort, rec?.effort)) {
        const problem = choiceProblem(await catalog(), bot.agent, model, effort)
        if (problem) {
          outcomes.push({ name: tr`${name} · 모델`, ok: false, message: problem })
          failed.push('model')
        }
        else {
          const entry = await performBotSet(deps.run, name, { model, effort }, rec, {
            source: 'panel',
            now: deps.now(),
            id: newId('j')
          }, ref)
          if (entry.ok) await saveBotRecord(entry)
          outcomes.push({ name: tr`${name} · 모델`, ok: entry.ok, message: entry.message })
          if (!entry.ok) failed.push('model')
        }
      }
      let next = before
      const wantsSoul = typeof soul === 'string' || (purpose !== null && purpose.trim() !== '') || guide !== 'keep'
      if (wantsSoul && soulHash && hashText(before) !== soulHash) {
        // 화면에 띄운 뒤 밖(봇이나 다른 편집기)에서 바뀜. 덮어쓰지 않고 패널이 새 글을 다시 보이게 함
        outcomes.push({ name: `${name} · SOUL.md`, ok: false, message: tr`화면에 띄운 뒤 SOUL.md가 밖에서 바뀌어 저장하지 않았습니다. 새로 읽은 글을 띄웠습니다. 고친 글은 아래 상자에 남아 있습니다.` })
        failed.push('soul')
        changedFiles.push('soul')
      } else try {
        next = await composeSoul(bot.id, before, soul ?? null, purpose, guide)
      } catch (error) {
        outcomes.push({ name: `${name} · SOUL.md`, ok: false, message: error instanceof Error ? error.message : String(error) })
        failed.push('soul')
      }
      if (next !== before) {
        const out = await writeSoulWithRecord(name, path, before, refreshNotice(next), ids, tr`SOUL.md를 바꿨습니다. 바꾸기 전 원본은 OrcaBoard 자료 폴더의 backups/soul/에 남겼습니다.`)
        outcomes.push(out)
        if (!out.ok) failed.push('soul')
      }
      const forgetLines = (forget ?? []).filter((l) => l.trim() !== '')
      const addLines = (add ?? []).map((l) => l.replace(/\r?\n/g, ' ').trim()).filter((l) => l !== '')
      if (forgetLines.length > 0 || addLines.length > 0) {
        const out = await editMemory(name, ref, home, ids, memoryHash, forgetLines, addLines)
        outcomes.push(out.outcome)
        if (!out.outcome.ok) failed.push('memory')
        if (out.changed) changedFiles.push('memory')
      }
      if (outcomes.length === 0) outcomes.push({ name, ok: true, message: tr`바꿀 것이 없습니다.` })
      changed()
      // 저장 뒤 상세를 함께 돌려줘 패널이 따로 다시 읽지 않게 함. 읽기 실패는 저장 결과를 가리지 않음
      const detail = await botDetail(name).catch(() => null)
      return { outcomes, detail, failed, changed: changedFiles }
    }
    orca.panels.handle('bot.save', saveBot)

    /**
     * MEMORY.md 줄 지우기·더하기. 지우기는 Orca 명령(bot memory forget)으로만 한다(다른 방법으로 지운 줄은 Orca가 되살림).
     * 화면에 띄운 뒤 밖에서 바뀌었으면 아무것도 하지 않는다. 되돌리기는 하지 않고 기록만 남긴다
     */
    const editMemory = async (name: string, ref: string, home: string, ids: Set<string>, memoryHash: string | undefined, forgetLines: string[], addLines: string[]) => {
      const entry = baseSoulEntry('memory-edit', name, null)
      const file = join(home, 'MEMORY.md')
      const label = `${name} · MEMORY.md`
      const nowText = async () => {
        const data = await fs.read(file)
        return data ? toText(data) : ''
      }
      let changedOutside = false
      const done: string[] = []
      try {
        if (memoryHash && hashText(await nowText()) !== memoryHash) {
          changedOutside = true
          throw new Error(tr`화면에 띄운 뒤 MEMORY.md가 밖에서 바뀌어 저장하지 않았습니다. 새로 읽은 글을 띄웠습니다.`)
        }
        for (const line of forgetLines) {
          const r = (await deps.run(['bot', 'memory', 'forget', '--bot', ref, '--fact', line], { purpose: 'memory' })) as { forgot?: boolean } | null
          if (r?.forgot !== true) throw new Error(tr`이 줄을 지우지 못했습니다: ${line}`)
          done.push(tr`지움: ${line}`)
        }
        if (addLines.length > 0) {
          const text = await nowText()
          const eol = text.includes('\r\n') ? '\r\n' : '\n'
          const body = text === '' || text.endsWith('\n') ? text : text + eol
          // 다른 봇 홈 파일 쓰기와 같은 확인(봇 목록의 봇 홈, 심볼릭 링크 아님)
          await guardedWrite({ fs, botsDir: deps.backup.botsDir, botIds: ids }, file, toBytes(body + addLines.join(eol) + eol))
          for (const line of addLines) done.push(tr`더함: ${line}`)
        }
        entry.ok = true
        entry.message = tr`MEMORY.md에서 ${forgetLines.length}줄을 지우고 ${addLines.length}줄을 더했습니다.`
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        entry.message = done.length > 0 ? tr`${why} (그 전에 한 것: ${done.join(' / ')})` : why
      }
      return { outcome: { name: label, ok: entry.ok, message: entry.message }, changed: changedOutside }
    }

    orca.panels.handle('bot.tools.add', async ({ bot: name, source, name: toolName }) => {
      const { ref } = await botByName(name)
      const src = source.trim()
      if (!src) throw new Error(tr`더할 도구의 주소나 명령을 적어 주세요.`)
      const args = ['bot', 'tools', 'add', src, '--bot', ref]
      if (toolName && toolName.trim()) args.push('--name', toolName.trim())
      return simpleBotWrite('tool-add', name, tr`${name} · 도구`, args, 'tools', tr`도구를 더했습니다: ${toolName?.trim() || cleanDetail(src)}`)
    })

    orca.panels.handle('bot.tools.rm', async ({ bot: name, name: toolName }) => {
      const { ref } = await botByName(name)
      return simpleBotWrite('tool-rm', name, tr`${name} · 도구`, ['bot', 'tools', 'rm', toolName, '--bot', ref], 'tools', tr`도구를 뺐습니다: ${toolName}`)
    })

    /** Orca 명령 하나로 끝나는 봇 설정 쓰기. 되돌리기 없이 기록만 남김 */
    const simpleBotWrite = async (action: JournalAction, name: string, label: string, args: string[], purpose: 'tools', message: string): Promise<Outcome> => {
      const entry = baseSoulEntry(action, name, null)
      try {
        await deps.run(args, { purpose })
        entry.ok = true
        entry.message = message
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      changed()
      return { name: label, ok: entry.ok, message: entry.message }
    }

    // ── 0.3.0 조직: 봇 추가(다른 봇 설정 복사) ──────────────────
    // `orca bot create`는 봇 대화에서만 되어(분리 런타임 확인) HOM은 봇을 만들지 않는다.
    // 주인이 Orca에서 같은 이름으로 봇을 만든 뒤 「설정 복사」를 누르면 SOUL.md·skills·모델을 씀
    orca.panels.handle('bot.template', async ({ source }) => {
      const d = await botDetail(source)
      return { source, name: '', purpose: d.purpose, agent: d.agent, model: d.model, effort: d.effort, guide: d.guide === '총괄 팀장' || d.guide === '팀원' ? d.guide : ('keep' as const), soul: d.soul, skills: d.skills }
    })

    orca.panels.handle('bot.copy', async (form: BotForm) => {
      const name = form.name.trim()
      if (!name) throw new Error(tr`새 봇 이름을 적어 주세요.`)
      if (name === form.source) throw new Error(tr`고른 봇과 다른 이름이어야 합니다.`)
      const bots = await readBots()
      const target = localBot(bots, name)
      if (!target) throw new Error(tr`「${name}」 봇이 아직 없습니다. Orca에서 이 이름으로 봇을 먼저 만든 뒤 다시 누르세요.`)
      const { home: srcHome } = await botHome(form.source)
      const { home } = await botHome(name)
      const planned: Planned[] = []
      const mk = (what: string, action: Planned['action']): Planned => ({
        item: { key: what, group: '봇', name, what, status: 'changed', before: '', after: '', diff: [], selectable: true, note: '' },
        action
      })
      // SOUL.md: 양식 글에서 제목을 새 이름으로, 하는 일·지침 구간을 양식대로
      let soul = form.soul.replace(/^# .*$/m, `# ${name}`)
      soul = await nextSoul(target.id, soul, form.purpose, form.guide)
      // 「그대로」로 복사해도 원본이 총괄 팀장이면 새 봇도 총괄 팀장이 되므로 따로 막음
      if (roleFromGuide(guideRoleOf(soul)) === '총괄 팀장') await refuseSecondChief(target.id)
      const nowSoul = await fs.read(join(home, 'SOUL.md'))
      planned.push(mk('SOUL.md', { type: 'files', bot: name, home, files: [{ rel: 'SOUL.md', data: toBytes(soul), beforeHash: nowSoul ? hashBytes(nowSoul) : null }] }))
      for (const skill of form.skills) {
        const files: FileWrite[] = []
        const walkSkill = async (dir: string, rel: string) => {
          for (const e of await fs.list(dir)) {
            if (e.kind === 'link' || e.name === '.DS_Store') continue
            if (e.kind === 'dir') await walkSkill(join(dir, e.name), `${rel}/${e.name}`)
            else {
              const data = await fs.read(join(dir, e.name))
              if (!data) continue
              const now = await fs.read(join(home, ...`${rel}/${e.name}`.split('/')))
              if (now && hashBytes(now) === hashBytes(data)) continue
              files.push({ rel: `${rel}/${e.name}`, data, beforeHash: now ? hashBytes(now) : null, executable: await fs.executable(join(dir, e.name)) })
            }
          }
        }
        await walkSkill(join(srcHome, 'skills', skill), `skills/${skill}`)
        if (files.length > 0) planned.push(mk(`skills/${skill}`, { type: 'files', bot: name, home, files }))
      }
      const outcomes: Outcome[] = []
      if ((form.model || form.effort) && form.agent === target.agent) planned.push(mk(tr`모델·강도`, { type: 'bot-model', bot: name, model: form.model, effort: form.effort }))
      else if (form.agent !== target.agent) outcomes.push({ name: `${name} · AI`, ok: false, message: tr`AI 종류가 다릅니다(양식 ${form.agent}, 만든 봇 ${target.agent}). 바꾸는 명령이 없어 모델·강도는 맞추지 않습니다.` })
      const result = await applyPlanned(planned, tr`봇 설정 복사(${form.source} → ${name})`, 'bot-copy', name, form.source)
      changed()
      return [...result, ...outcomes]
    })

    // ── 0.3.0 워커 정리 ──────────────────────────────────────
    const readCleanup = async (): Promise<CleanupRow[]> => {
      const [workers, ps] = await Promise.all([
        readWorkers<RawWorkerRow>(),
        deps.run(['worktree', 'ps', ...ALL_ROWS]) as Promise<{ worktrees: RawWorkspaceRow[] }>
      ])
      return buildCleanupRows(workers, ps.worktrees ?? [])
    }

    orca.panels.handle('cleanup.read', () => readCleanup())

    orca.panels.handle('cleanup.apply', async ({ ids }) => {
      const rows = await readCleanup()
      const outcomes: Outcome[] = []
      for (const id of ids) {
        const row = rows.find((r) => r.id === id)
        if (!row) {
          outcomes.push({ name: id, ok: false, message: tr`지금 정리 대상이 아닙니다.` })
          continue
        }
        if (!row.ok) {
          outcomes.push({ name: row.name, ok: false, message: row.reason })
          continue
        }
        const entry = await performCleanup(deps.run, row, { source: 'panel', now: deps.now(), id: newId('j') })
        outcomes.push({ name: row.name, ok: entry.ok, message: entry.message })
      }
      changed()
      return outcomes
    })

    // ── 0.3.0 백업·복원 ──────────────────────────────────────
    const exportPlans = new Map<string, { plan: ExportPlan; bundle: Bundle }>()
    const restorePlans = new Map<string, { plan: RestorePlan; planned: Planned[]; bundle: ReadBundle; at: number; local: LocalState; allNames: string[] }>()

    const orcaVersion = async () => {
      try {
        const status = (await deps.run(['status'])) as { runtime?: { appVersion?: string } }
        return status.runtime?.appVersion ?? ''
      } catch {
        return ''
      }
    }

    const backupSettings = (s: Settings): BackupSettings => ({
      warn5h: s.warn5h,
      warnWeekly: s.warnWeekly,
      workerLimit: s.workerLimit,
      idleHours: s.idleHours,
      autoUnregister: s.autoUnregister,
      autoRegister: s.autoRegister,
      protectedPaths: s.protectedPaths
    })

    /** 봇 id → 그 봇의 도구. 읽지 못한 봇은 뺌 */
    const readBotTools = async (bots: RawBot[], all: RawBot[]) => {
      const tools = new Map<string, RawMcp[]>()
      for (const bot of bots) {
        try {
          tools.set(bot.id, ((await deps.run(['bot', 'tools', '--bot', botRef(all, bot.name)])) as { own?: RawMcp[] }).own ?? [])
        } catch {}
      }
      return tools
    }

    /**
     * 이 컴퓨터의 사무실(이 컴퓨터 봇만)을 백업 묶음으로 모음. 읽기만 함.
     * raw면 비밀값을 빼지 않음: 이 컴퓨터에만 두는 복구 지점에만 씀
     */
    const collectOffice = async ({ raw = false } = {}): Promise<{ bundle: Bundle; stats: Omit<ExportPlan, 'id' | 'dir' | 'createdAt'> }> => {
      const s = await settings()
      const [allBots, recs, autos, ps, repos, plugins, mcp, google, orcaV] = await Promise.all([
        readBots(),
        records(),
        deps.run(['automations', 'list']) as Promise<{ automations: RawFullAutomation[] }>,
        deps.run(['worktree', 'ps', ...ALL_ROWS]) as Promise<{ worktrees: RawWorkspaceRow[] }>,
        deps.run(['repo', 'list']) as Promise<{ repos: RawRepo[] }>,
        (deps.run(['plugin', 'list']) as Promise<{ plugins: RawPlugin[] }>).catch(() => ({ plugins: [] as RawPlugin[] })),
        (deps.run(['mcp', 'list']) as Promise<{ servers: RawMcp[] }>).catch(() => ({ servers: [] as RawMcp[] })),
        (deps.run(['google', 'status']) as Promise<RawGoogle>).catch(() => null),
        orcaVersion()
      ])
      const files = new Map<string, Uint8Array>()
      const removed: Record<string, number> = {}
      const skipped: string[] = []
      const executable: string[] = []
      const botFiles = new Map<string, { folder: string; files: string[] }>()
      const bots = allBots.filter(isLocalBot)
      const folders = botFolders(bots.map((b) => b.name))
      for (const [i, bot] of bots.entries()) {
        const folder = folders[i]
        const home = await deps.soul.home(bot.id)
        const names: string[] = []
        if (home) {
          const got = await collectBot(fs, home, raw)
          for (const [rel, data] of got.files) {
            files.set(`bots/${folder}/${rel}`, data)
            names.push(rel)
          }
          for (const [rel, n] of Object.entries(got.removed)) removed[`bots/${folder}/${rel}`] = n
          skipped.push(...got.skipped.map((x) => `bots/${folder}/${x}`))
          executable.push(...got.executable.map((x) => `bots/${folder}/${x}`))
        }
        botFiles.set(bot.id, { folder, files: names })
      }
      const botTools = await readBotTools(bots, allBots)
      // 지침 문안·조직 정책(guides.json). 컴퓨터마다 경로가 달라 백업 안에서는 settings/guides.json에 둠
      const guides = await fs.read(join(await dataDir(), PROFILE_NAME))
      if (guides) {
        const clean = raw ? null : cleanJson(toText(guides))
        files.set(GUIDES_REL, clean?.removed ? toBytes(clean.text) : guides)
        if (clean?.removed) removed[GUIDES_REL] = clean.removed
      }
      const remotes = new Map<string, string | null>()
      for (const r of repos.repos ?? []) {
        const config = await fs.read(join(r.path, '.git', 'config'))
        remotes.set(r.path, config ? remoteOf(toText(config)) : null)
      }
      const { office, removed: officeRemoved } = buildOffice({
        home: deps.home,
        settings: backupSettings(s),
        guides: buildGuides(s),
        policy: s.policy.notes,
        bots,
        records: recs,
        botFiles,
        automations: localAutomations(autos.automations ?? [], allBots),
        workspaces: ps.worktrees ?? [],
        repos: repos.repos ?? [],
        remotes,
        plugins: plugins.plugins ?? [],
        mcp: mcp.servers ?? [],
        botTools,
        google,
        raw
      })
      // 원본 그대로인 복구 지점에서 뺀 것은 되돌리는 데 쓰지 않는 도구의 값뿐이라 세지 않음
      if (!raw) Object.assign(removed, officeRemoved)
      const at = deps.now()
      const bundle = makeBundle(backupFolderName(deps.backup.hostname, at), office, files, {
        hom: HOM_VERSION,
        orca: orcaV,
        computer: deps.backup.hostname,
        os: deps.backup.platform,
        at,
        removed,
        skipped,
        executable,
        raw
      })
      let bytes = 0
      for (const data of bundle.files.values()) bytes += data.length
      return {
        bundle,
        stats: {
          // 만들 zip 파일 이름. 같은 이름이 있으면 내보낼 때 -2 등이 붙음
          folder: `${bundle.folder}.zip`,
          bots: office.bots.length,
          automations: office.automations.length,
          projects: office.projects.length,
          plugins: office.plugins.length,
          tools: office.tools.length,
          files: bundle.files.size + 1,
          bytes,
          removed: bundle.manifest.filtered.lines,
          removedByFile: removed,
          skipped
        }
      }
    }

    const checkDir = (dir: string) => {
      if (!dir) throw new Error(tr`백업 폴더를 먼저 정해 주세요. 여러 컴퓨터가 함께 보는 동기화 폴더 안을 권장합니다.`)
      if (!isAbsolute(dir) && !dir.startsWith('~')) throw new Error(tr`백업 폴더는 전체 경로로 적어 주세요.`)
      return dir.startsWith('~') ? join(deps.home, dir.slice(1)) : dir
    }

    const backupInfo = async (): Promise<BackupInfo> => {
      const s = await settings()
      const last = ((await orca.storage.get('autoExport')) as { version: 1; at: number } | null)?.at ?? null
      const info: BackupInfo = { dir: s.backupDir, autoHours: s.autoExportHours, lastAuto: last, backups: [], error: '' }
      if (!s.backupDir) return info
      try {
        info.backups = (await listBundles(fs, checkDir(s.backupDir))).map((b) => ({
          path: b.path,
          name: b.name,
          computer: b.manifest?.computer ?? '',
          createdAt: b.manifest?.createdAtMs ?? 0,
          hom: b.manifest?.hom ?? ''
        }))
      } catch (error) {
        info.error = error instanceof Error ? error.message : String(error)
      }
      return info
    }

    orca.panels.handle('backup.read', () => backupInfo())

    // 플러그인 API에 폴더 선택 창이 없어 탭 안에서 폴더를 따라가며 고른다. 읽기만 한다
    orca.panels.handle('backup.browse', ({ path }) =>
      browse(path ?? '', { home: deps.home, platform: deps.backup.platform, fs: deps.backup.browse })
    )

    orca.panels.handle('backup.setDir', async ({ dir }) => {
      const clean = dir.trim()
      if (clean) checkDir(clean)
      await orca.settings.set('backupDir', clean)
      return backupInfo()
    })

    orca.panels.handle('backup.previewExport', async ({ dir }) => {
      const s = await settings()
      const target = checkDir((dir ?? s.backupDir).trim())
      const { bundle, stats } = await collectOffice()
      const plan: ExportPlan = { id: newId('e'), dir: target, createdAt: deps.now(), ...stats }
      exportPlans.set(plan.id, { plan, bundle })
      return plan
    })

    const doExport = async (target: string, bundle: Bundle, source: JournalEntry['source']) => {
      const entry = baseEntry('backup-export', bundle.folder, { source, now: deps.now(), id: newId('j') })
      try {
        // 0.8.8부터 zip 파일 하나로 씀. change.dir에는 만든 파일 경로가 들어감(기록 모양은 그대로)
        const file = await writeZip(fs, target, bundle)
        entry.target.path = file
        entry.change = { kind: 'export', dir: file, files: bundle.files.size + 1, removed: bundle.manifest.filtered.lines }
        entry.ok = true
        entry.message = tr`내보냈습니다: ${file}${bundle.manifest.filtered.lines > 0 ? tr` (비밀값처럼 보인 ${bundle.manifest.filtered.lines}곳 뺌)` : ''}`
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      return entry
    }

    orca.panels.handle('backup.export', async ({ planId }) => {
      const saved = exportPlans.get(planId)
      exportPlans.delete(planId)
      if (!saved || deps.now() - saved.plan.createdAt > PLAN_TTL_MS) throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.`)
      const entry = await doExport(saved.plan.dir, saved.bundle, 'panel')
      // 결과 줄 이름은 실제로 만든 zip 파일 이름(-2 등이 붙었으면 그것)
      const made = entry.ok ? entry.target.path.split(/[\\/]/).pop() || saved.plan.folder : saved.plan.folder
      const out: Outcome[] = [{ name: made, ok: entry.ok, message: entry.message }]
      // 패널에서 내보내기에 성공한 폴더를 설정의 백업 폴더로 기억함(0.8.7, 주인 결정). 미리보기·찾아보기·자동 내보내기는 바꾸지 않음.
      // backup.setDir처럼 설정만 바꾸고 변경 기록에는 따로 남기지 않음. 같은 폴더면(~ 풀이 포함) 그대로 둠
      if (entry.ok) {
        const s = await settings()
        const same = s.backupDir !== '' && pathKey(s.backupDir, deps.home) === pathKey(saved.plan.dir, deps.home)
        if (!same) {
          await orca.settings.set('backupDir', saved.plan.dir)
          out.push({ name: tr`백업 폴더`, ok: true, message: tr`이 폴더를 백업 폴더로 저장했습니다.` })
        }
      }
      changed()
      return out
    })

    const localState = async (): Promise<LocalState> => {
      const s = await settings()
      const [allBots, recs, autos, repos, plugins, mcp, google] = await Promise.all([
        readBots(),
        records(),
        deps.run(['automations', 'list']) as Promise<{ automations: RawFullAutomation[] }>,
        deps.run(['repo', 'list']) as Promise<{ repos: RawRepo[] }>,
        (deps.run(['plugin', 'list']) as Promise<{ plugins: RawPlugin[] }>).catch(() => ({ plugins: [] as RawPlugin[] })),
        (deps.run(['mcp', 'list']) as Promise<{ servers: RawMcp[] }>).catch(() => ({ servers: [] as RawMcp[] })),
        (deps.run(['google', 'status']) as Promise<RawGoogle>).catch(() => null)
      ])
      const botHomes = new Map<string, string | null>()
      // 0.9.0 복구 대상은 이 컴퓨터의 봇만
      const bots = allBots.filter(isLocalBot)
      for (const b of bots) botHomes.set(b.id, await deps.soul.home(b.id))
      const botTools = await readBotTools(bots, allBots)
      const { office } = buildOffice({
        home: deps.home,
        settings: backupSettings(s),
        guides: [],
        policy: [],
        bots,
        records: recs,
        botFiles: new Map(),
        automations: [],
        workspaces: [],
        repos: [],
        remotes: new Map(),
        plugins: [],
        mcp: mcp.servers ?? [],
        botTools,
        google
      })
      return {
        home: deps.home,
        platform: deps.backup.platform,
        settings: backupSettings(s),
        bots,
        records: recs,
        botHomes,
        automations: localAutomations(autos.automations ?? [], allBots),
        repos: repos.repos ?? [],
        plugins: plugins.plugins ?? [],
        tools: office.tools,
        connectors: office.connectors,
        guidesPath: join(await dataDir(), PROFILE_NAME)
      }
    }

    /** 미리보기(봇마다 고른 처리 방법으로 다시 만듦) */
    const restorePlan = async (base: Omit<RestorePlan, 'items' | 'bots' | 'targets' | 'outside' | 'folders' | 'confirmed' | 'choiceProblems'>, bundle: ReadBundle, local: LocalState, allNames: string[], choices: BotChoice[], confirmed: boolean, folders: FolderPair[] = []) => {
      const sources = bundle.office.bots.map((b) => b.name)
      const targets = local.bots.map((b) => b.name)
      const problems = choiceProblems(choices, sources, targets, allNames)
      const planned = await planRestore(bundle, local, fs, choices, folders)
      const plan: RestorePlan = {
        ...base,
        items: planned.map((p) => p.item),
        bots: bundle.office.bots.map((b) => {
          const c = choices.find((x) => x.source === b.name)
          return { source: b.name, agent: b.agent, recommended: recommendTarget(b.name, targets), mode: c?.mode ?? 'skip', target: c?.target ?? null, newName: c?.newName ?? null }
        }),
        targets,
        outside: outsideFolders(bundle.office.projects),
        folders,
        confirmed: confirmed && problems.length === 0,
        choiceProblems: problems
      }
      restorePlans.set(plan.id, { plan, planned, bundle, at: deps.now(), local, allNames })
      return plan
    }

    orca.panels.handle('backup.inspect', async ({ path }) => {
      const dir = checkDir(path.trim())
      const bundle = await readBundle(fs, dir)
      const named = splitSameNames(bundle.office.bots, bundle.files.keys())
      bundle.office.bots = named.bots
      const versions = [...versionNotes(bundle.manifest, { hom: HOM_VERSION, orca: await orcaVersion() }), ...named.notes]
      const [local, all] = await Promise.all([localState(), readBots()])
      // 0.9.0 봇은 이름으로 바로 짝짓지 않음. 추천 대상을 미리 골라 두고 주인이 확인해야 적용함
      const choices = defaultChoices(bundle.office.bots.map((b) => b.name), local.bots.map((b) => b.name))
      return restorePlan(
        {
          id: newId('r'),
          dir,
          computer: bundle.manifest.computer,
          createdAt: bundle.manifest.createdAtMs,
          versions,
          problems: bundle.problems,
          extra: bundle.extra,
          removed: bundle.manifest.filtered?.lines ?? 0,
          removedByFile: bundle.manifest.filtered?.byFile ?? {}
        },
        bundle,
        local,
        all.map((b) => b.name),
        choices,
        bundle.office.bots.length === 0
      )
    })

    /** 봇 처리 방법이나 폴더 짝을 바꿔 미리보기를 새로 만듦. 이 컴퓨터의 봇 목록과 파일을 다시 읽음 */
    const replan = async (planId: string, change: { choices?: BotChoice[]; folders?: FolderPair[] }) => {
      const saved = restorePlans.get(planId)
      if (!saved || deps.now() - saved.at > RESTORE_TTL_MS) throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 열어 주세요.`)
      restorePlans.delete(planId)
      const { items: _i, bots, targets: _t, outside: _o, folders, confirmed, choiceProblems: _p, ...base } = saved.plan
      const [local, all] = await Promise.all([localState(), readBots()])
      return restorePlan(
        { ...base, id: newId('r') },
        saved.bundle,
        local,
        all.map((b) => b.name),
        change.choices ?? bots.map(({ source, mode, target, newName }) => ({ source, mode, target, newName })),
        confirmed || change.choices !== undefined,
        change.folders ?? folders
      )
    }

    orca.panels.handle('backup.bots', ({ planId, choices }) => replan(planId, { choices }))

    orca.panels.handle('backup.folders', ({ planId, folders }) => {
      const pairs = folders.map(({ from, to }) => ({ from: String(from), to: String(to).trim() })).filter(({ to }) => to)
      const wrong = pairs.find(({ to }) => !isAbsolute(to) && !to.startsWith('~'))
      if (wrong) throw new Error(tr`이 컴퓨터의 폴더는 전체 경로로 적어 주세요: ${wrong.to}`)
      return replan(planId, { folders: pairs.map(({ from, to }) => ({ from, to: fromTilde(to) })) })
    })

    /** 다른 컴퓨터로 함께 올라가는 폴더(설정한 백업 폴더, 잘 알려진 동기화 폴더) 안인지. 링크를 따라간 실제 경로로 봄 */
    const isShared = async (dir: string) => {
      const real = async (path: string) => pathKey((await fs.real(path)) ?? path, deps.home)
      const here = await real(dir)
      if (/\/(?:dropbox|onedrive|google ?drive|cloudstorage|mobile documents|icloud ?drive)(?:[ (-][^/]*)?(?:\/|$)/.test(here)) return true
      const { backupDir } = await settings()
      return backupDir !== '' && within(here, await real(checkDir(backupDir)))
    }

    /** 고른 항목 적용. 적용 직전 이 컴퓨터 상태를 복구 지점(가져오기로 다시 읽는 백업 모양)으로 남김 */
    async function applyPlanned(planned: Planned[], title: string, action: 'restore' | 'bot-copy', target: string, backupDir: string): Promise<Outcome[]> {
      const at = deps.now()
      const points = join(await dataDir(), 'restore-points')
      const pointDir = join(points, `${computerName(deps.backup.hostname)}-${stamp(at)}-${newId('p')}`)
      const outcomes: Outcome[] = []
      let pointBundle = ''
      let shared = false
      try {
        // 복구 지점: 지금 이 컴퓨터의 사무실(가져오기로 다시 읽을 수 있는 백업 모양). pointDir 아래 백업 폴더 하나로 씀.
        // 원본 그대로 되돌리려고 비밀값을 빼지 않으므로 본인만 읽는 폴더에 둠. 함께 쓰는 폴더 안이면 백업처럼 뺌
        await fs.lock(points)
        shared = await isShared(points)
        const { bundle } = await collectOffice({ raw: !shared })
        pointBundle = await writeBundle(fs, pointDir, bundle)
      } catch (error) {
        return [{ name: title, ok: false, message: tr`복구 지점을 만들지 못해 아무것도 바꾸지 않았습니다: ${error instanceof Error ? error.message : String(error)}` }]
      }
      const bots = await readBots()
      const recs = await records()
      const { repos } = (await deps.run(['repo', 'list'])) as { repos: RawRepo[] }
      const steps: RestoreStep[] = []
      const ctx = {
        run: deps.run,
        fs,
        botsDir: deps.backup.botsDir,
        botIds: new Set(bots.map((b) => b.id)),
        pointDir,
        guidesPath: join(await dataDir(), PROFILE_NAME),
        botRef: (name: string) => botRef(bots, name),
        setSetting: (key: string, value: SettingValue) => orca.settings.set(key, value),
        knownRepoIds: new Set((repos ?? []).map((r) => r.id)),
        botRecord: (bot: string) => {
          const r = recs.bots[bot]
          return r ? { model: r.model, effort: r.effort } : null
        }
      }
      for (const p of planned) {
        const result = await applyOne(p, ctx)
        steps.push(...result.steps)
        outcomes.push({ name: result.name, ok: result.ok, message: result.message })
        for (const step of result.steps) {
          if (step.type === 'bot-model') {
            const r = await records()
            r.bots[step.bot] = { ...step.after, at: deps.now() }
            await orca.storage.set('botRecords', r)
          }
        }
      }
      // 이 기록을 못 남겨도 이미 적용한 결과는 보여야 함
      await fs.write(join(pointDir, 'steps.json'), toBytes(JSON.stringify(steps, null, 2) + '\n')).catch((error) => orca.log(`적용 기록(steps.json)을 쓰지 못함: ${error}`))
      // 0.9.2 변경 기록이 없어져, 되돌리는 방법(복구 지점 가져오기)을 결과 줄로 알림
      const secret = shared ? tr`복구 지점이 백업·동기화 폴더 안에 있어 비밀값처럼 보이는 줄은 뺐습니다. ` : tr`복구 지점에는 비밀값도 원본 그대로 있으니 공유 폴더로 옮기지 마세요. `
      if (steps.length > 0) outcomes.push({ name: tr`복구 지점`, ok: true, message: tr`${secret}되돌리려면 백업 탭 「가져오기」에서 이 폴더를 고릅니다: ${pointBundle}` })
      orca.log(`${title}(${action}, ${target}, ${backupDir}): ${outcomes.length}줄. 복구 지점 ${pointDir}`)
      return outcomes
    }

    orca.panels.handle('backup.apply', async ({ planId, keys }) => {
      const saved = restorePlans.get(planId)
      if (!saved || deps.now() - saved.at > RESTORE_TTL_MS) throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 열어 주세요.`)
      if (saved.plan.problems.length > 0) throw new Error(tr`해시 검사를 통과하지 못한 백업이라 적용하지 않습니다: ${saved.plan.problems.slice(0, 3).join(', ')}`)
      if (saved.plan.choiceProblems.length > 0) throw new Error(saved.plan.choiceProblems.join(' '))
      if (!saved.plan.confirmed) throw new Error(tr`백업의 봇마다 처리 방법을 확인해 주세요(「봇 선택 확인」).`)
      restorePlans.delete(planId)
      const picked = saved.planned.filter((p) => keys.includes(p.item.key) && p.action && p.item.selectable)
      if (picked.length === 0) throw new Error(tr`적용할 항목을 골라 주세요.`)
      const outcomes = await applyPlanned(picked, tr`백업 복원(${saved.plan.computer})`, 'restore', saved.plan.computer, saved.plan.dir)
      changed()
      return outcomes
    })

    // 1시간마다 확인해 설정한 주기가 지났으면 백업 폴더로 내보냄(기본 꺼짐, AI를 부르지 않음)
    let exportError = ''
    const tickExport = async () => {
      // 업데이트를 설치하는 중이면 다음 차례(1시간 뒤)로 넘김
      if (busy.locked()) return
      // 같은 컴퓨터의 다른 설치가 자동 작업을 맡고 있으면 그쪽에 맡김
      if (deps.leader && !deps.leader()) return
      await busy.run(async () => {
      try {
        const s = await settings()
        if (s.autoExportHours <= 0 || !s.backupDir) return
        const last = ((await orca.storage.get('autoExport')) as { version: 1; at: number } | null)?.at ?? 0
        if (deps.now() - last < s.autoExportHours * 3_600_000) return
        const { bundle } = await collectOffice()
        const entry = await doExport(checkDir(s.backupDir), bundle, 'auto')
        // 실패하면 시각을 적지 않아 다음 확인(1시간 뒤) 때 다시 하고, 같은 까닭은 한 번만 알림
        if (entry.ok) await orca.storage.set('autoExport', { version: 1, at: deps.now() })
        else if (entry.message !== exportError) await notify(tr`자동 내보내기 실패`, entry.message)
        exportError = entry.ok ? '' : entry.message
        changed()
      } catch (error) {
        orca.log(`자동 내보내기 실패: ${error}`)
      }
      }).catch((error) => orca.log(`자동 내보내기 미룸: ${error}`))
    }

    const writeOrg = async () => {
      try {
        const [bots, autos, recs, launches] = await Promise.all([readBots(), readAutos(), records(), readLaunches()])
        const { policy } = await settings()
        await deps.writeOrgFile(orgFileText(buildOrg(bots, autos, recs, deps.now(), launches, await readGuides(bots)), lastUsage, deps.now(), policy.notes))
      } catch (error) {
        orca.log(`org.json을 쓰지 못함: ${error}`)
      }
    }

    // 상태 표시줄 「사무실」. 작업 현황과 같은 패널이라 사무실 탭(마지막으로 본 사무실 탭, 없으면 조직)을 보이고 연다.
    orca.commands.register('office.open', async () => {
      const saved = await orca.storage.get('tab')
      const tab = typeof saved === 'string' && saved !== 'board' ? saved : 'org'
      await orca.storage.set('tab', tab)
      orca.panels.post('panel.tab', { tab })
      await deps.run(['plugin', 'open', await findPluginKey((args) => deps.run(args)), '--panel', 'board'])
      return null
    })

    async function readUsage(): Promise<Usage> {
      const s = await settings()
      const [account, workers] = await Promise.all([
        deps.run(['account', 'list']) as Promise<RawAccount>,
        readWorkers<RawWorker>()
      ])
      lastUsage = buildUsage(account, countLiveWorkers(workers), s, deps.now())
      return lastUsage
    }

    const notify = (title: string, body: string) =>
      orca.host.call('notifications.show', { title, body }).catch((error) => orca.log(`알림 실패: ${error}`))

    const updateStatus = async () => {
      const status = statusText(lastUsage, lastCandidates, 0)
      await orca.host.call('statusBar.update', { id: 'office', ...status }).catch(() => {})
    }

    const tickUsage = async () => {
      try {
        const usage = await readUsage()
        const sent = ((await orca.storage.get('alerts')) as { version: 1; sent: Record<string, number> } | null)?.sent ?? {}
        const { keys, messages } = newAlerts(usage, sent)
        await orca.storage.set('alerts', { version: 1, sent: keys })
        if (messages.length > 0) await notify(tr`AI 사용량 경고`, messages.join('\n'))
        // org.json은 경고가 바뀌거나 10분이 지나면 다시 씀
        const key = usage.warnings.join('|')
        if (key !== orgKey || deps.now() - orgAt >= 10 * 60_000) {
          orgKey = key
          orgAt = deps.now()
          await writeOrg()
        }
      } catch (error) {
        orca.log(`사용량을 읽지 못함: ${error}`)
      }
      await updateStatus()
    }

    const tickIdle = async () => {
      try {
        const s = await settings()
        const projects = await readProjects()
        const candidates = projects.rows.filter((r) => r.candidate)
        const known = ((await orca.storage.get('idleNotified')) as { version: 1; ids: string[] } | null)?.ids ?? []
        const fresh = candidates.filter((r) => !known.includes(r.id))
        await orca.storage.set('idleNotified', { version: 1, ids: candidates.map((r) => r.id) })
        if (s.autoUnregister && projects.unregisterEnabled) {
          // 숨긴 프로젝트는 주인이 두기로 한 것으로 보고 저절로 해제하지 않음
          const runnable = candidates.filter((r) => !r.hidden && r.unregisterBlocks.length === 0)
          if (runnable.length > 0) {
            const outcomes = await run('unregister', runnable, 'auto')
            const done = outcomes.filter((o) => o.ok).map((o) => o.name)
            if (done.length > 0) await notify(tr`미사용 프로젝트 등록 해제`, tr`${done.join(', ')}. 파일은 그대로이며, 다시 쓰려면 Orca에서 그 폴더를 프로젝트로 다시 추가합니다.`)
            changed()
          }
        } else if (fresh.length > 0) {
          await notify(
            tr`${s.idleHours}시간 미사용 프로젝트 ${fresh.length}개`,
            tr`${fresh.map((r) => r.name).join(', ')}. OrcaBoard 패널에서 미리보기 뒤 숨기거나 등록 해제할 수 있습니다.`
          )
        }
      } catch (error) {
        orca.log(`미사용 판정 실패: ${error}`)
      }
      await updateStatus()
    }

    // 0.3.0: 새 폴더 후보 화면은 없앰. 「새 폴더 자동 등록」 설정이 켜져 있을 때만 10분마다 `~/workspace` 바로 아래 새 폴더를 등록하고 기록함(기본 꺼짐)
    const tickFolders = async () => {
      try {
        const s = await settings()
        if (!s.autoRegister) return
        const folders = await readFolders()
        if (folders.error) throw new Error(folders.error)
        if (folders.candidates.length > 0) {
          const outcomes = await register(folders.candidates, 'auto')
          const done = outcomes.filter((o) => o.ok).map((o) => o.name)
          if (done.length > 0) await notify(tr`새 폴더 자동 등록`, tr`${done.join(', ')}. 원하지 않으면 프로젝트 탭에서 숨기거나 등록 해제합니다.`)
          changed()
        }
      } catch (error) {
        orca.log(`새 폴더 검사 실패: ${error}`)
      }
    }

    // ── 0.8.9 켤 때 한 번: 자료 폴더 옮기기, SOUL.md 구간 표시 바꾸기 ─────────────

    /** 자료 폴더를 옮겼거나 옮기지 못했으면 로그에 남기고, 옛 폴더가 남았거나 실패면 한 번 알림 */
    const noteDataDir = async () => {
      const data = await deps.data()
      if (!data.message) return
      orca.log(data.message)
      const key = `${data.outcome}:${data.dir}`
      if ((await orca.storage.get('dataDirNote')) === key) return
      // 0.9.2 변경 기록 탭이 없어져, 옛 폴더가 남았거나 옮기지 못한 것은 알림으로 한 번 알림(옮긴 것은 로그만)
      if (data.outcome === 'both' || data.outcome === 'failed') await notify(tr`OrcaBoard 자료 폴더`, data.message)
      await orca.storage.set('dataDirNote', key)
    }

    /**
     * 0.8.8까지의 구간 표시(<!-- HOM 지침 시작·끝 -->) 두 줄만 새 표시로 바꿈. 처음 켤 때 한 번(storage soulMarkers).
     * 바꾸기 전 원본은 SOUL.md를 바꿀 때처럼 사본(backups/soul/)에 남김. 표시가 없거나 한 쌍이 아니거나 쓰지 못하면 건너뛰고 로그에 남김
     */
    const migrateMarkers = async () => {
      if ((await orca.storage.get('soulMarkers')) === 1) return
      for (const bot of await readBots()) {
        const skip = (why: string) => orca.log(`구간 표시 바꾸기 건너뜀(${bot.name}): ${why}`)
        const home = await deps.soul.home(bot.id)
        if (!home) {
          skip(tr`봇 홈 폴더를 찾지 못했습니다.`)
          continue
        }
        const path = join(home, 'SOUL.md')
        let raw: Uint8Array | null
        try {
          raw = await fs.read(path)
        } catch (error) {
          skip(tr`SOUL.md를 읽지 못했습니다: ${error}`)
          continue
        }
        if (raw === null) {
          skip(tr`SOUL.md가 없습니다.`)
          continue
        }
        const now = await deps.soul.read(path)
        const out = renameMarkers(now)
        if ('skip' in out) {
          skip(out.skip)
          continue
        }
        try {
          await deps.soul.backup(bot.name, deps.now(), now)
          await deps.soul.write(path, out.next, new Set([bot.id]))
          orca.log(`구간 표시 바꿈(${bot.name}): 두 줄만 새 표시로 바꿨고 구간 안팎 글은 그대로입니다. 바꾸기 전 원본은 backups/soul/에 있습니다.`)
        } catch (error) {
          skip(tr`구간 표시를 바꾸지 못했습니다: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      await orca.storage.set('soulMarkers', 1)
    }

    const startup = busy.run(async () => {
      try {
        await noteDataDir()
      } catch (error) {
        orca.log(`자료 폴더 확인 실패: ${error}`)
      }
      try {
        await migrateMarkers()
      } catch (error) {
        orca.log(`구간 표시 바꾸기 실패: ${error}`)
      }
      // 실패해도 켜기를 막지 않고 로그에 한 줄만 남김. 다음에 켤 때 다시 봄
      try {
        const done = await deps.removeSyncLeftovers?.(await dataDir())
        if (done) orca.log(done)
      } catch (error) {
        orca.log(`남은 동기화 폴더를 지우지 않았습니다: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    deps.started?.(startup)
    deps.remoteTick?.(tickRemoteGuide)
    deps.autoTick?.(tickAutoReapply)
    deps.hourTicks?.({ idle: tickIdle, export: tickExport })
    /**
     * 원격 요청을 먼저 처리한 뒤 자동 적용. 받은 요청으로 guides.json이 바뀌면 같은 차례에 나머지 봇도 맞춤(이미 쓴 봇은 이미 같음).
     * 한 차례가 30초를 넘기면 다음 차례는 건너뜀(같은 문안을 두 번 쓰지 않게)
     */
    let guiding = false
    const tickGuides = async () => {
      if (guiding) return
      guiding = true
      try {
        await tickRemoteGuide()
        await tickAutoReapply()
      } finally {
        guiding = false
      }
    }

    deps.startUpdater?.()

    if (deps.timers) {
      void tickUsage()
      void tickIdle()
      void tickFolders()
      // 자동 작업을 맡았는지 정해진 뒤에 봐야 함. 그 전에는 다른 설치가 맡은 것으로 보여 1시간 뒤로 밀림
      void Promise.resolve(deps.leaderReady).then(tickExport)
      // 켤 때 할 일(구간 표시 바꾸기 등)이 끝난 뒤 첫 확인
      void startup.then(tickGuides)
      const a = setInterval(tickUsage, USAGE_MS)
      const b = setInterval(tickIdle, IDLE_MS)
      const c = setInterval(tickFolders, FOLDER_MS)
      const d = setInterval(tickExport, AUTO_EXPORT_MS)
      const e = setInterval(tickGuides, REMOTE_GUIDE_MS)
      let stopped = false
      let stopCommands: (() => void) | null = null
      // 자료 폴더를 옮기는 일이 끝난 뒤에 켬
      void startup
        .then(async () => deps.startOrgCommands?.(await dataDir(), orgCommand, () => deps.leader?.() !== false))
        .then((stop) => {
          if (stopped) stop?.()
          else stopCommands = stop ?? null
        })
        .catch((error) => orca.log(`조직 설정 명령을 켜지 못함: ${error}`))
      stopTimers = () => {
        stopped = true
        stopCommands?.()
        clearInterval(a)
        clearInterval(b)
        clearInterval(c)
        clearInterval(d)
        clearInterval(e)
      }
    }
  }
}

const ORCA_DIR = join(homedir(), '.orca')
const BOTS_DIR = join(homedir(), '.orca', 'bots')
/** 지침 문안과 조직 정책(사용자 자료). 저장소에 넣지 않는다 */
const PROFILE_NAME = 'guides.json'
const safeName = (name: string) => name.replace(/[\\/:*?"<>|\s]+/g, '_')

/** 사무실 관리(옛 HOM) 탭의 워커 부분. src/worker.ts가 작업 현황과 함께 켠다 */
export function activateOffice(
  orca: OrcaWorkerApi,
  startUpdater?: () => void,
  leader?: () => boolean,
  remoteAvatar?: (botId: string) => Promise<Avatar | null>,
  pluginKey?: string | null,
  leaderReady?: Promise<unknown>,
  options: () => Promise<Options> = async () => NEW_OPTIONS,
  keyOn?: (on: string) => Promise<string>
): void {
  // 자료 폴더는 처음 부를 때 한 번 정함(옛 폴더 옮기기 포함). 기록·사본·org.json·guides.json은 모두 그 뒤에 씀
  let settled: Promise<DataDir> | null = null
  const data = () => (settled ??= settleDataDir(nodeDirFs, ORCA_DIR))
  const dir = async () => (await data()).dir
  activateWith({
    run: runOrca,
    now: () => Date.now(),
    home: homedir(),
    copy: copyText,
    workspaceRoot: join(homedir(), 'workspace'),
    scan: scanFolders,
    soul: {
      home: (botId) => findBotHome(BOTS_DIR, botId),
      read: readSoul,
      write: (path, text, botIds) => writeSoul(path, text, { botsDir: BOTS_DIR, botIds }),
      backup: async (bot, at, text) => {
        const soulDir = join(await dir(), 'backups', 'soul')
        await mkdir(soulDir, { recursive: true })
        await replaceFile(join(soulDir, `${safeName(bot)}-${at}.md`), toBytes(text))
      }
    },
    backup: {
      fs: nodeFs,
      botsDir: BOTS_DIR,
      hostname: hostname(),
      platform: process.platform,
      browse: nodeBrowseFs
    },
    state: createOrcaState(),
    assetsDir: findAssets(),
    writeOrgFile: async (text) => {
      const d = await dir()
      await mkdir(d, { recursive: true })
      await replaceFile(join(d, 'org.json'), toBytes(text))
    },
    data,
    timers: true,
    profile: async () => readProfile(join(await dir(), PROFILE_NAME)),
    busy: sharedBusy,
    startUpdater,
    leader,
    leaderReady,
    remoteAvatar,
    options,
    keyOn,
    removeSyncLeftovers: (dataDir) => removeSyncLeftovers(nodeLeftoverFs, dataDir),
    pluginKey,
    startOrgCommands: (dataDir, handle, active) => startOrgCommands({ dataDir, handle, active, log: (line) => orca.log(line) })
  })(orca)
}

export function deactivate(): void {
  stopTimers?.()
  stopTimers = null
}
