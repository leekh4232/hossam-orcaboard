// HOM 워커. 패널의 요청에 답하고, 타이머로 사용량(1분)·미사용 프로젝트(1시간)·새 폴더(10분)·자동 내보내기(1시간)를 살핀다.
// AI를 부르지 않는다. orca CLI는 cli.ts의 허용 목록을 거쳐서만 부른다.
import type { OrcaWorkerApi } from 'orca/worker'
import { busy as sharedBusy, createBusy, type Busy } from '../busy'
import type { UpdateTools } from '../update'
import { findAssets } from '../cli'
import { findPluginKey } from '../tab'
import { runOrca, type Run } from './cli'
import { readAvatar } from './avatars'
import {
  automationRow,
  botRow,
  choiceProblem,
  parseModels,
  performAutomationEdit,
  performBotSet,
  performRegister,
  registerRow,
  undoAutomationEdit,
  undoBotSet,
  undoRegister,
  type AutomationTarget
} from './changes'
import { browse, nodeBrowseFs, type BrowseFs } from './browse'
import { copyText } from './clipboard'
import { backupFolderName, computerName, HOM_VERSION, stamp, remoteOf, safeName as safeFolderName, versionNotes, type BackupSettings } from './backup'
import { collectBot, hashBytes, listBundles, makeBundle, nodeFs, readBundle, toBytes, toText, writeBundle, writeZip, type Bundle, type Fs, type ReadBundle } from './backupfs'
import { buildCleanupRows, performCleanup, undoCleanup, type RawWorkerRow, type RawWorkspaceRow } from './cleanup'
import { buildOffice, type RawFullAutomation, type RawGoogle, type RawMcp, type RawPlugin } from './office'
import { orgFileText } from './orgfile'
import { applyOne, GUIDES_REL, guardedWrite, planRestore, undoStep, type LocalState, type Planned } from './restore'
import { choiceProblems, defaultChoices, recommendTarget, type BotChoice } from './pairing'
import { scanFolders } from './folders'
import { buildGuides } from './guides'
import {
  addEntry,
  baseEntry,
  journalFileName,
  journalLine,
  markUndone,
  perform,
  readJournal,
  undoActionOf,
  undoTarget,
  type JournalStore
} from './journal'
import { buildOrg, botModel, roleOf, scheduleText, settleLaunches, setupEffort, setupModel, type BotRecords, type PendingSet, type RawAutomation, type RawBot } from './org'
import { createOrcaState, type OrcaState } from './orcastate'
import {
  buildRows,
  parseProtectedPaths,
  planRows,
  VERIFY0,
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
  BotSaveResult,
  LookAround,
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
  JournalAction,
  JournalEntry,
  ModelCatalog,
  ModelChoice,
  Outcome,
  Plan,
  ProjectRow,
  Projects,
  SoulPlan,
  Usage,
  Avatar
} from './protocol'
import {
  applyBlock,
  compactDiff,
  diffLines,
  findBlock,
  findBotHome,
  guideRoleOf,
  hashText,
  outside,
  readSoul,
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
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { DATA_DIR_NAME, movedPath, nodeDirFs, settleDataDir, type DataDir } from './datadir'
import { homedir, hostname, tmpdir } from 'node:os'
import { applyChanges } from './sync/runner'
import { createSyncService, type SyncService } from './sync/service'
import { nodeStoreFs, nodeTool, type StoreFs, type Tool } from './sync/store'
import type { Location, ReviewChoice, SyncConfig } from './sync/engine'
import { isAbsolute, join } from 'node:path'

export type Deps = {
  run: Run
  now: () => number
  home: string
  /** 기록 파일에 한 줄 더하기. 지우는 동작은 없음 */
  writeJournal: (entry: JournalEntry) => Promise<void>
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
  /** 0.9.0 자동 업데이트에 변경 기록 쓰기를 넘김 */
  updateTools?: (tools: UpdateTools) => void
  /** 0.9.0 같은 컴퓨터에 이 플러그인이 둘 켜졌을 때 자동 작업을 이쪽이 맡았는지(없으면 늘 맡음) */
  leader?: () => boolean
  /** 0.9.0 동기화의 파일·git·gh 접근. 없으면(시험) 동기화를 켜지 않음 */
  syncIo?: { storeFs: StoreFs; tool: Tool; tmpDir: string; exists: (path: string) => Promise<boolean>; plugin: string }
  /** 0.9.0 동기화 문제 한 줄이 바뀌면 알림(작업 현황 위 줄) */
  syncNotice?: (notice: () => string | null) => void
  /** 0.9.1 다른 컴퓨터 봇의 그림(그 컴퓨터가 남긴 기록에서). 없으면 첫 글자 */
  remoteAvatar?: (botId: string) => Promise<Avatar | null>
}

/** 0.9.0 중간에 끊기면 안 되는 요청(백업·복원·봇 저장·설정 쓰기 등). 진행 중이면 자동 업데이트가 끝날 때까지 미룸 */
export const WRITE_HANDLERS = new Set([
  'sync.setLocation',
  'sync.setCategories',
  'sync.setPair',
  'sync.setLocalOnly',
  'projects.apply',
  'projects.act',
  'journal.undo',
  'changes.apply',
  'soul.apply',
  'bot.save',
  'bot.lookAround',
  'bot.tools.add',
  'bot.tools.rm',
  'bot.copy',
  'cleanup.apply',
  'backup.setDir',
  'backup.export',
  'backup.apply'
])

/** 쓰기 요청 처리기를 busy로 감싼 orca. 나머지는 그대로 */
function withBusy(orca: OrcaWorkerApi, busy: Busy): OrcaWorkerApi {
  const panels = orca.panels
  type Handler = (input: unknown, context: unknown) => unknown
  const raw = panels.handle as unknown as (name: string, handler: Handler) => { dispose(): void }
  const handle = ((name: string, handler: Handler) =>
    raw.call(panels, name, WRITE_HANDLERS.has(name) ? (input, context) => busy.run(async () => handler(input, context)) : handler)) as unknown as OrcaWorkerApi['panels']['handle']
  return { ...orca, panels: { ...panels, handle, post: panels.post.bind(panels) } }
}

const USAGE_MS = 60_000
const IDLE_MS = 3_600_000
const FOLDER_MS = 10 * 60_000
const AGENTS = ['claude', 'codex']
const PLAN_TTL_MS = 10 * 60_000
const RESTORE_TTL_MS = 30 * 60_000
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
  /** 지침 문안(guides.json). null이면 일반 예시 문안 */
  sections: GuideSection[] | null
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
    const orca = withBusy(given, busy)
    const plans = new Map<string, Plan>()
    let seq = 0
    const newId = (prefix: string) => `${prefix}-${deps.now().toString(36)}-${(seq++).toString(36)}`
    let lastUsage: Usage | null = null
    let lastCandidates = 0
    let orgKey: string | null = null
    let orgAt = 0
    const changePlans = new Map<string, { plan: ChangePlan; pending: Pending }>()
    const soulPlans = new Map<string, { plan: SoulPlan; botId: string; before: string; next: string; beforeHash: string }>()
    /** 봇 id → 성공했지만 Orca 저장소에 아직 안 보이는 bot set(settleLaunches) */
    const pendingSets = new Map<string, PendingSet>()
    const readLaunches = async () => settleLaunches(await deps.state.launches(), pendingSets)

    const settings = async (): Promise<Settings> => {
      const [all, profile] = (await Promise.all([orca.settings.get(), deps.profile?.() ?? null])) as [Record<string, unknown>, OfficeProfile | null]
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
        sections: profile?.sections ?? null,
        policy: profile?.policy ?? NO_POLICY
      }
    }

    const unregisterEnabled = () => VERIFY0.passed && orca.api.major === VERIFY0.apiMajor

    const readProjects = async (): Promise<Projects> => {
      const s = await settings()
      const [repos, worktrees, ps, workers, automations] = await Promise.all([
        deps.run(['repo', 'list']) as Promise<{ repos: RawRepo[] }>,
        deps.run(['worktree', 'list']) as Promise<{ worktrees: RawWorktree[] }>,
        deps.run(['worktree', 'ps']) as Promise<{ worktrees: RawPs[] }>,
        deps.run(['orchestration', 'worker-list']) as Promise<{ workers: RawWorker[] }>,
        deps.run(['automations', 'list']) as Promise<{ automations: RawProjectAutomation[] }>
      ])
      const enabled = unregisterEnabled()
      const rows = buildRows({
        repos: repos.repos ?? [],
        worktrees: worktrees.worktrees ?? [],
        ps: ps.worktrees ?? [],
        workers: workers.workers ?? [],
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
          ? `0단계 검증 통과(Orca ${VERIFY0.orca}, ${VERIFY0.date}). 파일은 지우지 않습니다.`
          : '0단계 검증 표시가 없어 숨김만 할 수 있습니다.',
        readAt: deps.now()
      }
    }

    const dataDir = async () => (await deps.data()).dir

    const journal = async (): Promise<JournalStore> => readJournal(await orca.storage.get('journal'))

    // 켤 때 하는 일(자료 폴더·구간 표시)과 패널 요청이 함께 기록해도 서로 지우지 않게 한 줄씩 씀
    let recording: Promise<void> = Promise.resolve()
    const record = (entry: JournalEntry, undoOf?: string): Promise<void> => {
      const next = recording.then(async () => {
        let store = addEntry(await journal(), entry)
        if (undoOf && entry.ok) store = markUndone(store, undoOf, entry.id)
        await orca.storage.set('journal', store)
        try {
          await deps.writeJournal(entry)
        } catch (error) {
          orca.log(`기록 파일에 쓰지 못함: ${error}`)
        }
      })
      recording = next.catch(() => {})
      return next
    }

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
        await record(entry)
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
      return buildOrg(bots.bots ?? [], autos.automations ?? [], records as BotRecords | null, deps.now(), launches)
    })

    orca.panels.handle('projects.read', () => readProjects())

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
        throw new Error('미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.')
      }
      const { rows } = await readProjects()
      const fresh = planRows(plan.action, plan.rows.filter((r) => r.ok).map((r) => r.id), rows).rows
      const byId = new Map(rows.map((r) => [r.id, r]))
      const runnable = fresh.filter((r) => r.ok).map((r) => byId.get(r.id)!)
      const skipped: Outcome[] = fresh
        .filter((r) => !r.ok)
        .map((r) => ({ name: r.name, ok: false, message: `미리보기 뒤 바뀌어 건너뜀: ${r.reason}` }))
      const outcomes = [...(await run(plan.action, runnable, 'panel')), ...skipped]
      changed()
      return outcomes
    })

    orca.panels.handle('office.usage.read', () => readUsage())

    orca.panels.handle('journal.read', async () => (await journal()).entries.map((e) => ({ ...e, undoable: typeof undoActionOf(e) === 'string' })))

    orca.panels.handle('journal.undo', async ({ id }) => {
      const original = (await journal()).entries.find((e) => e.id === id)
      if (!original) throw new Error('기록을 찾지 못했습니다.')
      const action = undoActionOf(original)
      if (typeof action !== 'string') return { name: original.target.name, ok: false, message: action.refused }
      const opts = { source: 'undo' as const, now: deps.now(), id: newId('j'), undoOf: original.id }
      let entry: JournalEntry
      if (original.action === 'register') entry = await undoRegister(deps.run, original, opts)
      else if (original.action === 'bot-set') entry = await undoBotSet(deps.run, original, opts)
      else if (original.action === 'automation-edit') entry = await undoAutomationEdit(deps.run, original, opts)
      else if (original.action === 'soul-apply') entry = await restoreSoul(original)
      else if (original.action === 'restore' || original.action === 'bot-copy' || original.action === 'sync') entry = await undoRestore(original)
      else if (original.action === 'worker-cleanup') entry = await undoCleanup(deps.run, original, opts)
      else if (action === 'hide' || action === 'unhide' || action === 'unregister' || action === 'reregister') {
        entry = await perform(deps.run, action, undoTarget(original), { verified: unregisterEnabled(), ...opts })
      } else return { name: original.target.name, ok: false, message: '되돌릴 수 없는 기록입니다.' }
      await record(entry, original.id)
      if (entry.ok && entry.action === 'bot-set') await saveBotRecord(entry)
      changed()
      return { name: original.target.name, ok: entry.ok, message: entry.message }
    })

    const guides = async () => buildGuides(await settings())

    orca.panels.handle('guides.read', () => guides())

    orca.panels.handle('guides.copy', async ({ id }) => {
      const guide = (await guides()).find((g) => g.id === id)
      if (!guide) throw new Error('지침을 찾지 못했습니다.')
      await deps.copy(guide.text)
      return null
    })

    // ── 모델 목록 ──────────────────────────────────────────
    // `agent models`는 AI 쪽에 임시 세션을 열 수 있어(origin: probe) 저장해 두고, 「새로 받기」를 누를 때만 다시 부른다.
    const catalog = async (refresh = false): Promise<ModelCatalog> => {
      const stored = ((await orca.storage.get('models')) as { version: 1; catalog: ModelCatalog } | null)?.catalog
      if (stored && !refresh) return stored
      const next: ModelCatalog = { agents: { ...(stored?.agents ?? {}) }, errors: {} }
      for (const agent of AGENTS) {
        try {
          next.agents[agent] = parseModels(await deps.run(['agent', 'models', '--agent', agent]))
        } catch (error) {
          next.errors[agent] = error instanceof Error ? error.message : String(error)
        }
      }
      await orca.storage.set('models', { version: 1, catalog: next })
      return next
    }

    orca.panels.handle('models.read', ({ refresh }) => catalog(refresh === true))

    const records = async (): Promise<BotRecords> => {
      const stored = (await orca.storage.get('botRecords')) as BotRecords | null
      return stored && stored.version === 1 ? stored : { version: 1, bots: {} }
    }

    const readBots = async () => ((await deps.run(['bot', 'list'])) as { bots: RawBot[] }).bots ?? []
    const readAutos = async () => ((await deps.run(['automations', 'list'])) as { automations: RawAutomation[] }).automations ?? []

    // ── 봇·자동화·새 폴더 미리보기 ─────────────────────────────

    const rowsOf = async (pending: Pending) => {
      if (pending.kind === 'bot') {
        const [bots, recs, cat] = await Promise.all([readBots(), records(), catalog()])
        return [botRow(bots.find((b) => b.name === pending.name), pending.name, pending.want, recs, cat)]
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
      makePlan({ kind: 'bot', name: bot, want: { model, effort } }, `봇 모델·강도: ${bot}`, [
        'Orca에는 봇의 지금 모델·강도를 읽는 명령이 없어, 「전」은 이 플러그인이 마지막으로 적용한 값입니다.',
        '그 봇의 기본값을 쓰는 열린 채팅은 다음 차례부터 바뀐 값을 씁니다.'
      ])
    )

    orca.panels.handle('automations.preview', ({ ids, agent, model, effort }) =>
      makePlan({ kind: 'automation', want: { agent, model, effort }, ids }, '자동화 AI·모델·강도', [
        '바꾸기 전 `automations show` 사본을 기록에 남기고, 되돌리기는 그 사본대로 합니다.',
        '모델·강도를 비우면 그 AI의 기본값을 씁니다.'
      ])
    )

    // ── 새 폴더 후보 ──────────────────────────────────────────
    const dismissedList = async () => ((await orca.storage.get('folderDismissed')) as { version: 1; paths: string[] } | null)?.paths ?? []

    async function readFolders(): Promise<Folders> {
      const s = await settings()
      const dismissed = await dismissedList()
      const base = { root: deps.workspaceRoot, dismissed, autoRegister: s.autoRegister, scannedAt: deps.now() }
      try {
        const { repos } = (await deps.run(['repo', 'list'])) as { repos: RawRepo[] }
        const candidates = await deps.scan({ root: deps.workspaceRoot, repos: repos ?? [], home: deps.home, dismissed, protectedPaths: s.protectedPaths })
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
        await record(entry)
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
        throw new Error('미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.')
      }
      const okKeys = new Set(saved.plan.rows.filter((r) => r.ok).map((r) => r.key))
      const fresh = (await rowsOf(saved.pending)).filter((r) => okKeys.has(r.key))
      const skipped: Outcome[] = fresh.filter((r) => !r.ok).map((r) => ({ name: r.name, ok: false, message: `미리보기 뒤 바뀌어 건너뜀: ${r.reason}` }))
      const runnable = fresh.filter((r) => r.ok)
      const outcomes: Outcome[] = []
      const pending = saved.pending
      if (pending.kind === 'bot' && runnable.length > 0) {
        const bot = (await readBots()).find((b) => b.name === pending.name)
        const before = bot ? await currentModel(bot.id, bot.name) : null
        const entry = await performBotSet(deps.run, pending.name, pending.want, before, {
          source: 'panel',
          now: deps.now(),
          id: newId('j')
        })
        await record(entry)
        if (entry.ok) await saveBotRecord(entry)
        outcomes.push({ name: pending.name, ok: entry.ok, message: entry.message })
      } else if (pending.kind === 'automation') {
        for (const row of runnable) {
          const entry = await performAutomationEdit(deps.run, row.key, pending.want, { source: 'panel', now: deps.now(), id: newId('j') })
          await record(entry)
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
      const bot = (await readBots()).find((b) => b.name === change.bot)
      const before = bot ? (pendingSets.get(bot.id)?.before ?? change.before) : null
      if (bot && before) pendingSets.set(bot.id, { before: { model: before.model ?? null, effort: before.effort ?? null }, after: change.after })
    }

    // ── SOUL.md ─────────────────────────────────────────────
    const botByName = async (name: string) => {
      const bots = await readBots()
      const bot = bots.find((b) => b.name === name)
      if (!bot) throw new Error(`봇을 찾지 못했습니다: ${name}`)
      return { bot, ids: new Set(bots.map((b) => b.id)) }
    }

    const soulPath = async (botId: string) => {
      const home = await deps.soul.home(botId)
      if (!home) throw new Error('봇 홈 폴더를 찾지 못했습니다.')
      return join(home, 'SOUL.md')
    }

    orca.panels.handle('soul.preview', async ({ bot: name, role }) => {
      const { bot } = await botByName(name)
      const path = await soulPath(bot.id)
      const before = await deps.soul.read(path)
      const { next, mode } = applyBlock(before, soulBlock(role, await settings()))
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
      if (!saved || deps.now() - saved.plan.createdAt > PLAN_TTL_MS) throw new Error('미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.')
      const { plan } = saved
      const entry = baseSoulEntry('soul-apply', plan.bot, null)
      try {
        if (plan.mode === 'same') throw new Error('이미 같은 지침이 들어 있어 바꿀 것이 없습니다.')
        const { ids } = await botByName(plan.bot)
        const now = await deps.soul.read(plan.path)
        if (hashText(now) !== saved.beforeHash) throw new Error('미리보기 뒤 SOUL.md가 바뀌었습니다. 다시 미리보기 해 주세요.')
        // 구간 밖 글은 그대로여야 함(끝에 더할 때 생기는 빈 줄만 다름)
        if (outside(saved.next).trimEnd() !== outside(now).trimEnd()) throw new Error('구간 밖 글이 달라져 반영하지 않습니다.')
        await deps.soul.backup(plan.bot, entry.at, now)
        await deps.soul.write(plan.path, saved.next, ids)
        const written = await deps.soul.read(plan.path)
        entry.change = { kind: 'soul', bot: plan.bot, path: plan.path, backup: now, beforeHash: saved.beforeHash, afterHash: hashText(written) }
        entry.ok = true
        entry.message = `${plan.role} 지침을 ${plan.mode === 'insert' ? '더했습니다' : '바꿨습니다'}. 반영 전 원본을 기록에 남겼습니다.`
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      await record(entry)
      changed()
      return { name: plan.bot, ok: entry.ok, message: entry.message }
    })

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

    /** 반영 뒤 주인이 SOUL.md를 또 고쳤으면 덮어쓰지 않음 */
    const restoreSoul = async (original: JournalEntry): Promise<JournalEntry> => {
      const entry = baseSoulEntry('soul-restore', original.target.name, original.id)
      try {
        if (original.change?.kind !== 'soul') throw new Error('SOUL.md 기록이 아닙니다.')
        const change = original.change
        const { ids } = await botByName(change.bot)
        const now = await deps.soul.read(change.path)
        if (hashText(now) !== change.afterHash) throw new Error('반영 뒤 SOUL.md가 또 바뀌어 되돌리지 않습니다. 기록 파일의 백업을 보고 직접 고쳐 주세요.')
        await deps.soul.write(change.path, change.backup, ids)
        entry.change = { kind: 'soul', bot: change.bot, path: change.path, backup: now, beforeHash: change.afterHash, afterHash: hashText(change.backup) }
        entry.ok = true
        entry.message = '반영 전 원본으로 되돌렸습니다.'
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      return entry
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
      const { bot, ids } = await botByName(name)
      const home = await deps.soul.home(bot.id)
      if (!home) throw new Error('봇 홈 폴더를 찾지 못했습니다.')
      return { bot, ids, home }
    }

    const skillsOf = async (home: string) => (await fs.list(join(home, 'skills'))).filter((e) => e.kind === 'dir').map((e) => e.name).sort()

    /** 봇 자신의 도구와 받은 도구 수(orca bot tools). 읽지 못하면 null */
    const readTools = async (name: string): Promise<BotDetail['tools']> => {
      try {
        const r = (await deps.run(['bot', 'tools', '--bot', name])) as { own?: { name?: string; detail?: string }[]; inherited?: unknown[] }
        return {
          own: (r.own ?? []).filter((t) => typeof t.name === 'string').map((t) => ({ name: t.name!, detail: t.detail ?? '' })),
          inherited: Array.isArray(r.inherited) ? r.inherited.length : 0
        }
      } catch {
        return null
      }
    }

    const botDetail = async (name: string): Promise<BotDetail> => {
      const { bot, home } = await botHome(name)
      const path = join(home, 'SOUL.md')
      const soul = await deps.soul.read(path)
      const [launches, recs, autos, items, memory, tools] = await Promise.all([
        readLaunches(),
        records(),
        deps.run(['automations', 'list']) as Promise<{ automations: (RawAutomation & { rrule?: string | null })[] }>,
        deps.state.openItems(),
        fs.read(join(home, 'MEMORY.md')),
        readTools(name)
      ])
      const memoryText = memory ? toText(memory) : null
      const now = botModel(bot.id, name, launches, recs)
      return {
        id: bot.id,
        name,
        agent: bot.agent,
        role: roleOf(name),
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
        await botByName(name)
        const { chats } = (await deps.run(['bot', 'chats', '--bot', name], { purpose: 'open-bot' })) as { chats?: { id: string; title?: string }[] }
        const chat = chats?.find((c) => c.title === 'Home') ?? chats?.[0]
        if (!chat) return { name, ok: false, message: '열 대화가 없습니다. Orca 왼쪽 봇 목록에서 여세요.' }
        await deps.run(['bot', 'chats', 'open', chat.id, '--bot', name, '--focus'], { purpose: 'open-bot' })
        return { name, ok: true, message: `Orca에서 ${name}의 ${chat.title ?? ''} 대화를 열었습니다. 봇 설정은 그 화면의 봇 메뉴에 있습니다.` }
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
    const nextSoul = async (before: string, purpose: string | null, guide: GuideChoice) => {
      let next = before
      if (purpose !== null && purpose.trim() && purpose.trim() !== soulPurpose(before)) next = setSoulPurpose(next, purpose)
      if (guide === 'none') next = removeBlock(next)
      else if (guide !== 'keep' && guideRoleOf(next) !== guide) {
        const s = await settings()
        // 사람마다 다른 문안은 guides.json에 있다. 그 파일이 없는 컴퓨터에서 이미 있는 구간을 예시 문안으로 조용히 덮지 않는다.
        if (!s.sections && findBlock(next)) throw new Error(`이 컴퓨터에 지침 문안 파일(${PROFILE_NAME})이 없어 이미 있는 지침 구간을 예시 문안으로 바꾸지 않습니다. 파일을 두거나 SOUL.md 칸에서 직접 고쳐 주세요.`)
        next = applyBlock(next, soulBlock(guide, s)).next
      }
      return next
    }

    /** SOUL.md 쓰기와 기록(soul-apply). 되돌리기는 0.2.0과 같은 restoreSoul */
    const writeSoulWithRecord = async (name: string, path: string, before: string, next: string, ids: Set<string>, message: string) => {
      const entry = baseSoulEntry('soul-apply', name, null)
      try {
        const now = await deps.soul.read(path)
        if (hashText(now) !== hashText(before)) throw new Error('읽은 뒤 SOUL.md가 바뀌었습니다. 다시 열어 주세요.')
        await deps.soul.backup(name, entry.at, now)
        await deps.soul.write(path, next, ids)
        const written = await deps.soul.read(path)
        entry.change = { kind: 'soul', bot: name, path, backup: now, beforeHash: hashText(now), afterHash: hashText(written) }
        entry.ok = true
        entry.message = message
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      await record(entry)
      return { name: `${name} · SOUL.md`, ok: entry.ok, message: entry.message }
    }

    // 저장 한 번으로 모델·강도(bot set)와 SOUL.md(하는 일·지침 구간)를 적용. 바뀐 것만 하고 각각 기록함
    orca.panels.handle('bot.save', async ({ bot: name, model, effort, purpose, guide, soul, soulHash, forget, add, memoryHash }) => {
      const outcomes: Outcome[] = []
      const failed: BotSaveResult['failed'] = []
      const changedFiles: NonNullable<BotSaveResult['changed']> = []
      const { bot, ids, home } = await botHome(name)
      const rec = await currentModel(bot.id, name)
      const wantModel = model ?? rec?.model ?? null
      const wantEffort = effort ?? rec?.effort ?? null
      if ((model || effort) && (wantModel !== (rec?.model ?? null) || wantEffort !== (rec?.effort ?? null))) {
        const problem = choiceProblem(await catalog(), bot.agent, model, effort)
        if (problem) {
          outcomes.push({ name: `${name} · 모델`, ok: false, message: problem })
          failed.push('model')
        }
        else {
          const entry = await performBotSet(deps.run, name, { model, effort }, rec, {
            source: 'panel',
            now: deps.now(),
            id: newId('j')
          })
          await record(entry)
          if (entry.ok) await saveBotRecord(entry)
          outcomes.push({ name: `${name} · 모델`, ok: entry.ok, message: entry.message })
          if (!entry.ok) failed.push('model')
        }
      }
      const path = join(home, 'SOUL.md')
      const before = await deps.soul.read(path)
      let next = before
      const wantsSoul = typeof soul === 'string' || (purpose !== null && purpose.trim() !== '') || guide !== 'keep'
      if (wantsSoul && soulHash && hashText(before) !== soulHash) {
        // 화면에 띄운 뒤 밖(봇이나 다른 편집기)에서 바뀜. 덮어쓰지 않고 패널이 새 글을 다시 보이게 함
        outcomes.push({ name: `${name} · SOUL.md`, ok: false, message: '화면에 띄운 뒤 SOUL.md가 밖에서 바뀌어 저장하지 않았습니다. 새로 읽은 글을 띄웠습니다. 고친 글은 아래 상자에 남아 있습니다.' })
        failed.push('soul')
        changedFiles.push('soul')
      } else try {
        // 지침 구간은 「사무실 지침」 드롭다운으로만 바꿈. 편집 글의 구간이 지금 파일과 다르면 쓰지 않음
        if (typeof soul === 'string' && blockOf(soul) !== blockOf(before)) throw new Error('SOUL.md 칸에서 사무실 지침 구간이 바뀌어 저장하지 않았습니다. 그 구간은 「사무실 지침」 드롭다운으로만 바꿉니다.')
        // 편집 칸 글이 먼저, 그 위에 하는 일·지침 드롭다운. 한 번에 써서 기록 하나로 되돌림
        next = await nextSoul(typeof soul === 'string' ? soul : before, purpose, guide)
      } catch (error) {
        outcomes.push({ name: `${name} · SOUL.md`, ok: false, message: error instanceof Error ? error.message : String(error) })
        failed.push('soul')
      }
      if (next !== before) {
        const out = await writeSoulWithRecord(name, path, before, refreshNotice(next), ids, 'SOUL.md를 바꿨습니다. 바꾸기 전 원본을 기록에 남겼습니다.')
        outcomes.push(out)
        if (!out.ok) failed.push('soul')
      }
      const forgetLines = (forget ?? []).filter((l) => l.trim() !== '')
      const addLines = (add ?? []).map((l) => l.replace(/\r?\n/g, ' ').trim()).filter((l) => l !== '')
      if (forgetLines.length > 0 || addLines.length > 0) {
        const out = await editMemory(name, home, ids, memoryHash, forgetLines, addLines)
        outcomes.push(out.outcome)
        if (!out.outcome.ok) failed.push('memory')
        if (out.changed) changedFiles.push('memory')
      }
      if (outcomes.length === 0) outcomes.push({ name, ok: true, message: '바꿀 것이 없습니다.' })
      changed()
      // 저장 뒤 상세를 함께 돌려줘 패널이 따로 다시 읽지 않게 함. 읽기 실패는 저장 결과를 가리지 않음
      const detail = await botDetail(name).catch(() => null)
      return { outcomes, detail, failed, changed: changedFiles }
    })

    /** SOUL.md의 사무실 지침 구간 글. 없으면 '' */
    const blockOf = (text: string) => {
      const found = findBlock(text)
      return found ? text.slice(found.start, found.end).replace(/\r\n/g, '\n') : ''
    }

    /**
     * MEMORY.md 줄 지우기·더하기. 지우기는 Orca 명령(bot memory forget)으로만 한다(다른 방법으로 지운 줄은 Orca가 되살림).
     * 화면에 띄운 뒤 밖에서 바뀌었으면 아무것도 하지 않는다. 되돌리기는 하지 않고 기록만 남긴다
     */
    const editMemory = async (name: string, home: string, ids: Set<string>, memoryHash: string | undefined, forgetLines: string[], addLines: string[]) => {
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
          throw new Error('화면에 띄운 뒤 MEMORY.md가 밖에서 바뀌어 저장하지 않았습니다. 새로 읽은 글을 띄웠습니다.')
        }
        for (const line of forgetLines) {
          const r = (await deps.run(['bot', 'memory', 'forget', '--bot', name, '--fact', line], { purpose: 'memory' })) as { forgot?: boolean } | null
          if (r?.forgot !== true) throw new Error(`이 줄을 지우지 못했습니다: ${line}`)
          done.push(`지움: ${line}`)
        }
        if (addLines.length > 0) {
          const text = await nowText()
          const eol = text.includes('\r\n') ? '\r\n' : '\n'
          const body = text === '' || text.endsWith('\n') ? text : text + eol
          // 다른 봇 홈 파일 쓰기와 같은 확인(봇 목록의 봇 홈, 심볼릭 링크 아님)
          await guardedWrite({ fs, botsDir: deps.backup.botsDir, botIds: ids }, file, toBytes(body + addLines.join(eol) + eol))
          for (const line of addLines) done.push(`더함: ${line}`)
        }
        entry.ok = true
        entry.message = `MEMORY.md에서 ${forgetLines.length}줄을 지우고 ${addLines.length}줄을 더했습니다.`
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        entry.message = done.length > 0 ? `${why} (그 전에 한 것: ${done.join(' / ')})` : why
      }
      if (done.length > 0 || !changedOutside) await record(entry)
      return { outcome: { name: label, ok: entry.ok, message: entry.message }, changed: changedOutside }
    }

    // 둘러보기 바꾸기(orca bot look-around set). 지금 값을 읽는 공식 명령이 없어 고른 것만 넘긴다
    orca.panels.handle('bot.lookAround', async ({ bot: name, on, every, weekdaysOnly, focus }: LookAround) => {
      await botByName(name)
      const args = ['bot', 'look-around', 'set', '--bot', name]
      if (on !== null) args.push(on ? '--on' : '--off')
      if (every !== null) args.push('--every', every)
      if (weekdaysOnly !== null) args.push(weekdaysOnly ? '--weekdays-only' : '--every-day')
      if (focus !== null) args.push('--focus', focus.trim())
      return simpleBotWrite('look-around', name, `${name} · 둘러보기`, args, 'look-around', '둘러보기를 바꿨습니다. 지금 값은 Orca의 봇 설정에서 확인하세요.', args.length === 5)
    })

    orca.panels.handle('bot.tools.add', async ({ bot: name, source, name: toolName }) => {
      await botByName(name)
      const src = source.trim()
      if (!src) throw new Error('더할 도구의 주소나 명령을 적어 주세요.')
      const args = ['bot', 'tools', 'add', src, '--bot', name]
      if (toolName && toolName.trim()) args.push('--name', toolName.trim())
      return simpleBotWrite('tool-add', name, `${name} · 도구`, args, 'tools', `도구를 더했습니다: ${toolName?.trim() || src}`, false)
    })

    orca.panels.handle('bot.tools.rm', async ({ bot: name, name: toolName }) => {
      await botByName(name)
      return simpleBotWrite('tool-rm', name, `${name} · 도구`, ['bot', 'tools', 'rm', toolName, '--bot', name], 'tools', `도구를 뺐습니다: ${toolName}`, false)
    })

    /** Orca 명령 하나로 끝나는 봇 설정 쓰기. 되돌리기 없이 기록만 남김 */
    const simpleBotWrite = async (action: JournalAction, name: string, label: string, args: string[], purpose: 'look-around' | 'tools', message: string, empty: boolean): Promise<Outcome> => {
      if (empty) return { name: label, ok: true, message: '바꿀 것이 없습니다.' }
      const entry = baseSoulEntry(action, name, null)
      try {
        await deps.run(args, { purpose })
        entry.ok = true
        entry.message = message
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      await record(entry)
      changed()
      return { name: label, ok: entry.ok, message: entry.message }
    }

    // ── 0.3.0 조직: 봇 추가(다른 봇 설정 복사) ──────────────────
    // `orca bot create`는 봇 대화에서만 되어(분리 런타임 확인) HOM은 봇을 만들지 않는다.
    // 주인이 Orca에서 같은 이름으로 봇을 만든 뒤 「설정 복사」를 누르면 SOUL.md·skills·모델을 씀
    orca.panels.handle('bot.template', async ({ source }) => {
      const d = await botDetail(source)
      return { source, name: '', purpose: d.purpose, agent: d.agent, model: d.model, effort: d.effort, guide: (d.guide === 'broken' || d.guide === null ? 'keep' : d.guide) as GuideChoice, soul: d.soul, skills: d.skills }
    })

    orca.panels.handle('bot.copy', async (form: BotForm) => {
      const name = form.name.trim()
      if (!name) throw new Error('새 봇 이름을 적어 주세요.')
      if (name === form.source) throw new Error('고른 봇과 다른 이름이어야 합니다.')
      const bots = await readBots()
      const target = bots.find((b) => b.name === name)
      if (!target) throw new Error(`「${name}」 봇이 아직 없습니다. Orca에서 이 이름으로 봇을 먼저 만든 뒤 다시 누르세요.`)
      const { home: srcHome } = await botHome(form.source)
      const { home } = await botHome(name)
      const planned: Planned[] = []
      const mk = (what: string, action: Planned['action']): Planned => ({
        item: { key: what, group: '봇', name, what, status: 'changed', before: '', after: '', diff: [], selectable: true, note: '' },
        action
      })
      // SOUL.md: 양식 글에서 제목을 새 이름으로, 하는 일·지침 구간을 양식대로
      let soul = form.soul.replace(/^# .*$/m, `# ${name}`)
      soul = await nextSoul(soul, form.purpose, form.guide)
      const nowSoul = await fs.read(join(home, 'SOUL.md'))
      planned.push(mk('SOUL.md', { type: 'files', bot: name, home, files: [{ rel: 'SOUL.md', data: toBytes(soul), beforeHash: nowSoul ? hashBytes(nowSoul) : null }] }))
      for (const skill of form.skills) {
        const files: { rel: string; data: Uint8Array; beforeHash: string | null }[] = []
        const walkSkill = async (dir: string, rel: string) => {
          for (const e of await fs.list(dir)) {
            if (e.kind === 'link' || e.name === '.DS_Store') continue
            if (e.kind === 'dir') await walkSkill(join(dir, e.name), `${rel}/${e.name}`)
            else {
              const data = await fs.read(join(dir, e.name))
              if (!data) continue
              const now = await fs.read(join(home, ...`${rel}/${e.name}`.split('/')))
              if (now && hashBytes(now) === hashBytes(data)) continue
              files.push({ rel: `${rel}/${e.name}`, data, beforeHash: now ? hashBytes(now) : null })
            }
          }
        }
        await walkSkill(join(srcHome, 'skills', skill), `skills/${skill}`)
        if (files.length > 0) planned.push(mk(`skills/${skill}`, { type: 'files', bot: name, home, files }))
      }
      const outcomes: Outcome[] = []
      if ((form.model || form.effort) && form.agent === target.agent) planned.push(mk('모델·강도', { type: 'bot-model', bot: name, model: form.model, effort: form.effort }))
      else if (form.agent !== target.agent) outcomes.push({ name: `${name} · AI`, ok: false, message: `AI 종류가 다릅니다(양식 ${form.agent}, 만든 봇 ${target.agent}). 바꾸는 명령이 없어 모델·강도는 맞추지 않습니다.` })
      const result = await applyPlanned(planned, `봇 설정 복사(${form.source} → ${name})`, 'bot-copy', name, form.source)
      changed()
      return [...result, ...outcomes]
    })

    // ── 0.3.0 워커 정리 ──────────────────────────────────────
    const readCleanup = async (): Promise<CleanupRow[]> => {
      const [workers, ps] = await Promise.all([
        deps.run(['orchestration', 'worker-list']) as Promise<{ workers: RawWorkerRow[] }>,
        deps.run(['worktree', 'ps']) as Promise<{ worktrees: RawWorkspaceRow[] }>
      ])
      return buildCleanupRows(workers.workers ?? [], ps.worktrees ?? [])
    }

    orca.panels.handle('cleanup.read', () => readCleanup())

    orca.panels.handle('cleanup.apply', async ({ ids }) => {
      const rows = await readCleanup()
      const outcomes: Outcome[] = []
      for (const id of ids) {
        const row = rows.find((r) => r.id === id)
        if (!row) {
          outcomes.push({ name: id, ok: false, message: '지금 정리 대상이 아닙니다.' })
          continue
        }
        if (!row.ok) {
          outcomes.push({ name: row.name, ok: false, message: row.reason })
          continue
        }
        const entry = await performCleanup(deps.run, row, { source: 'panel', now: deps.now(), id: newId('j') })
        await record(entry)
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

    /** 이 컴퓨터의 사무실을 백업 묶음으로 모음. 읽기만 함 */
    const collectOffice = async (): Promise<{ bundle: Bundle; stats: Omit<ExportPlan, 'id' | 'dir' | 'createdAt'> }> => {
      const s = await settings()
      const [bots, recs, autos, ps, repos, plugins, mcp, google, orcaV] = await Promise.all([
        readBots(),
        records(),
        deps.run(['automations', 'list']) as Promise<{ automations: RawFullAutomation[] }>,
        deps.run(['worktree', 'ps']) as Promise<{ worktrees: RawWorkspaceRow[] }>,
        deps.run(['repo', 'list']) as Promise<{ repos: RawRepo[] }>,
        (deps.run(['plugin', 'list']) as Promise<{ plugins: RawPlugin[] }>).catch(() => ({ plugins: [] as RawPlugin[] })),
        (deps.run(['mcp', 'list']) as Promise<{ servers: RawMcp[] }>).catch(() => ({ servers: [] as RawMcp[] })),
        (deps.run(['google', 'status']) as Promise<RawGoogle>).catch(() => null),
        orcaVersion()
      ])
      const files = new Map<string, Uint8Array>()
      const removed: Record<string, number> = {}
      const skipped: string[] = []
      const botFiles = new Map<string, { folder: string; files: string[] }>()
      const used = new Set<string>()
      const botTools = new Map<string, RawMcp[]>()
      for (const bot of bots) {
        let folder = safeFolderName(bot.name)
        for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${safeFolderName(bot.name)}-${n}`
        used.add(folder.toLowerCase())
        const home = await deps.soul.home(bot.id)
        const names: string[] = []
        if (home) {
          const got = await collectBot(fs, home)
          for (const [rel, data] of got.files) {
            files.set(`bots/${folder}/${rel}`, data)
            names.push(rel)
          }
          for (const [rel, n] of Object.entries(got.removed)) removed[`bots/${folder}/${rel}`] = n
          skipped.push(...got.skipped.map((x) => `bots/${folder}/${x}`))
        }
        botFiles.set(bot.name, { folder, files: names })
        try {
          botTools.set(bot.name, ((await deps.run(['bot', 'tools', '--bot', bot.name])) as { own?: RawMcp[] }).own ?? [])
        } catch {}
      }
      // 지침 문안·조직 정책(guides.json). 컴퓨터마다 경로가 달라 백업 안에서는 settings/guides.json에 둠
      const guides = await fs.read(join(await dataDir(), PROFILE_NAME))
      if (guides) files.set(GUIDES_REL, guides)
      const remotes = new Map<string, string | null>()
      for (const r of repos.repos ?? []) {
        const config = await fs.read(join(r.path, '.git', 'config'))
        remotes.set(r.path, config ? remoteOf(toText(config)) : null)
      }
      const { office, removed: promptRemoved } = buildOffice({
        home: deps.home,
        settings: backupSettings(s),
        guides: buildGuides(s),
        policy: s.policy.notes,
        bots,
        records: recs,
        botFiles,
        automations: autos.automations ?? [],
        workspaces: ps.worktrees ?? [],
        repos: repos.repos ?? [],
        remotes,
        plugins: plugins.plugins ?? [],
        mcp: mcp.servers ?? [],
        botTools,
        google
      })
      if (promptRemoved > 0) removed['office.json'] = promptRemoved
      const at = deps.now()
      const bundle = makeBundle(backupFolderName(deps.backup.hostname, at), office, files, {
        hom: HOM_VERSION,
        orca: orcaV,
        computer: deps.backup.hostname,
        os: deps.backup.platform,
        at,
        removed,
        skipped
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
      if (!dir) throw new Error('백업 폴더를 먼저 정해 주세요. 여러 컴퓨터가 함께 보는 동기화 폴더(Dropbox 등) 안을 권장합니다.')
      if (!isAbsolute(dir) && !dir.startsWith('~')) throw new Error('백업 폴더는 전체 경로로 적어 주세요.')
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
        entry.message = `내보냈습니다: ${file}${bundle.manifest.filtered.lines > 0 ? ` (비밀값처럼 보인 ${bundle.manifest.filtered.lines}줄 뺌)` : ''}`
      } catch (error) {
        entry.message = error instanceof Error ? error.message : String(error)
      }
      await record(entry)
      return entry
    }

    orca.panels.handle('backup.export', async ({ planId }) => {
      const saved = exportPlans.get(planId)
      exportPlans.delete(planId)
      if (!saved || deps.now() - saved.plan.createdAt > PLAN_TTL_MS) throw new Error('미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.')
      const entry = await doExport(saved.plan.dir, saved.bundle, 'panel')
      // 결과 줄 이름은 실제로 만든 zip 파일 이름(-2 등이 붙었으면 그것)
      const made = entry.ok ? entry.target.path.split(/[\\/]/).pop() || saved.plan.folder : saved.plan.folder
      const out: Outcome[] = [{ name: made, ok: entry.ok, message: entry.message }]
      // 패널에서 내보내기에 성공한 폴더를 설정의 백업 폴더로 기억함(0.8.7, 주인 결정). 미리보기·찾아보기·자동 내보내기는 바꾸지 않음.
      // backup.setDir처럼 설정만 바꾸고 변경 기록에는 따로 남기지 않음. 같은 폴더면(~ 풀이 포함) 그대로 둠
      if (entry.ok) {
        const s = await settings()
        const same = s.backupDir !== '' && checkDir(s.backupDir) === saved.plan.dir
        if (!same) {
          await orca.settings.set('backupDir', saved.plan.dir)
          out.push({ name: '백업 폴더', ok: true, message: '이 폴더를 백업 폴더로 저장했습니다.' })
        }
      }
      changed()
      return out
    })

    const localState = async (): Promise<LocalState> => {
      const s = await settings()
      const [bots, recs, autos, repos, plugins, mcp, google] = await Promise.all([
        readBots(),
        records(),
        deps.run(['automations', 'list']) as Promise<{ automations: RawFullAutomation[] }>,
        deps.run(['repo', 'list']) as Promise<{ repos: RawRepo[] }>,
        (deps.run(['plugin', 'list']) as Promise<{ plugins: RawPlugin[] }>).catch(() => ({ plugins: [] as RawPlugin[] })),
        (deps.run(['mcp', 'list']) as Promise<{ servers: RawMcp[] }>).catch(() => ({ servers: [] as RawMcp[] })),
        (deps.run(['google', 'status']) as Promise<RawGoogle>).catch(() => null)
      ])
      const botHomes = new Map<string, string | null>()
      const botTools = new Map<string, RawMcp[]>()
      for (const b of bots) {
        botHomes.set(b.name, await deps.soul.home(b.id))
        try {
          botTools.set(b.name, ((await deps.run(['bot', 'tools', '--bot', b.name])) as { own?: RawMcp[] }).own ?? [])
        } catch {}
      }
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
        // 0.9.0 복구 대상은 이 컴퓨터의 봇만(bot list에는 연결된 컴퓨터의 봇도 server와 함께 나옴)
        bots: bots.filter((b) => !b.server),
        records: recs,
        botHomes,
        automations: autos.automations ?? [],
        repos: repos.repos ?? [],
        plugins: plugins.plugins ?? [],
        tools: office.tools,
        connectors: office.connectors,
        guidesPath: join(await dataDir(), PROFILE_NAME)
      }
    }

    /** 미리보기(봇마다 고른 처리 방법으로 다시 만듦) */
    const restorePlan = async (base: Omit<RestorePlan, 'items' | 'bots' | 'targets' | 'confirmed' | 'choiceProblems'>, bundle: ReadBundle, local: LocalState, allNames: string[], choices: BotChoice[], confirmed: boolean) => {
      const sources = bundle.office.bots.map((b) => b.name)
      const targets = local.bots.map((b) => b.name)
      const problems = choiceProblems(choices, sources, targets, allNames)
      const planned = await planRestore(bundle, local, fs, choices)
      const plan: RestorePlan = {
        ...base,
        items: planned.map((p) => p.item),
        bots: bundle.office.bots.map((b) => {
          const c = choices.find((x) => x.source === b.name)
          return { source: b.name, agent: b.agent, recommended: recommendTarget(b.name, targets), mode: c?.mode ?? 'skip', target: c?.target ?? null, newName: c?.newName ?? null }
        }),
        targets,
        confirmed: confirmed && problems.length === 0,
        choiceProblems: problems
      }
      restorePlans.set(plan.id, { plan, planned, bundle, at: deps.now(), local, allNames })
      return plan
    }

    orca.panels.handle('backup.inspect', async ({ path }) => {
      const dir = checkDir(path.trim())
      const bundle = await readBundle(fs, dir)
      const versions = versionNotes(bundle.manifest, { hom: HOM_VERSION, orca: await orcaVersion() })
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
          removed: bundle.manifest.filtered?.lines ?? 0
        },
        bundle,
        local,
        all.map((b) => b.name),
        choices,
        bundle.office.bots.length === 0
      )
    })

    orca.panels.handle('backup.bots', async ({ planId, choices }) => {
      const saved = restorePlans.get(planId)
      if (!saved || deps.now() - saved.at > RESTORE_TTL_MS) throw new Error('미리보기가 오래되었거나 없습니다. 다시 열어 주세요.')
      restorePlans.delete(planId)
      const { items: _i, bots: _b, targets: _t, confirmed: _c, choiceProblems: _p, ...base } = saved.plan
      // 이 컴퓨터의 봇 목록과 파일을 다시 읽어 미리보기를 새로 만듦
      const [local, all] = await Promise.all([localState(), readBots()])
      return restorePlan({ ...base, id: newId('r') }, saved.bundle, local, all.map((b) => b.name), choices, true)
    })

    /** 고른 항목 적용. 적용 직전 이 컴퓨터 상태를 복구 지점으로 남기고, 단계를 한 기록에 모음 */
    async function applyPlanned(planned: Planned[], title: string, action: 'restore' | 'bot-copy', target: string, backupDir: string): Promise<Outcome[]> {
      const at = deps.now()
      const pointDir = join(await dataDir(), 'restore-points', `${computerName(deps.backup.hostname)}-${stamp(at)}-${newId('p')}`)
      const entry = baseEntry(action, target, { source: 'panel', now: at, id: newId('j') })
      const outcomes: Outcome[] = []
      try {
        // 복구 지점: 지금 이 컴퓨터의 사무실(가져오기로 다시 읽을 수 있는 백업 모양)
        const { bundle } = await collectOffice()
        await writeBundle(fs, pointDir, bundle)
      } catch (error) {
        entry.message = `복구 지점을 만들지 못해 아무것도 바꾸지 않았습니다: ${error instanceof Error ? error.message : String(error)}`
        await record(entry)
        return [{ name: title, ok: false, message: entry.message }]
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
      await fs.write(join(pointDir, 'steps.json'), toBytes(JSON.stringify(steps, null, 2) + '\n'))
      entry.target.path = backupDir
      entry.change = { kind: 'restore', backup: backupDir, point: pointDir, steps }
      entry.ok = steps.length > 0
      const failed = outcomes.filter((o) => !o.ok).length
      entry.message = `${title}: ${outcomes.length - failed}개 적용${failed > 0 ? `, ${failed}개 못 함` : ''}. 복구 지점 ${pointDir}`
      await record(entry)
      return outcomes
    }

    // 0.9.0 복원 적용과 동기화가 겹치지 않게
    let restoring = 0
    orca.panels.handle('backup.apply', async ({ planId, keys }) => {
      if (sync?.running()) throw new Error('동기화하는 중입니다. 끝난 뒤 다시 눌러 주세요.')
      const saved = restorePlans.get(planId)
      if (!saved || deps.now() - saved.at > RESTORE_TTL_MS) throw new Error('미리보기가 오래되었거나 없습니다. 다시 열어 주세요.')
      if (saved.plan.problems.length > 0) throw new Error(`해시 검사를 통과하지 못한 백업이라 적용하지 않습니다: ${saved.plan.problems.slice(0, 3).join(', ')}`)
      if (saved.plan.choiceProblems.length > 0) throw new Error(saved.plan.choiceProblems.join(' '))
      if (!saved.plan.confirmed) throw new Error('백업의 봇마다 처리 방법을 확인해 주세요(「봇 선택 확인」).')
      restorePlans.delete(planId)
      const picked = saved.planned.filter((p) => keys.includes(p.item.key) && p.action && p.item.selectable)
      if (picked.length === 0) throw new Error('적용할 항목을 골라 주세요.')
      restoring++
      try {
        const outcomes = await applyPlanned(picked, `백업 복원(${saved.plan.computer})`, 'restore', saved.plan.computer, saved.plan.dir)
        changed()
        return outcomes
      } finally {
        restoring--
      }
    })

    /** 복원·봇 복사 되돌리기: 단계를 거꾸로. 지울 수 없는 것(새 파일·자동화)은 손으로 할 것으로 알림 */
    const undoRestore = async (original: JournalEntry): Promise<JournalEntry> => {
      const entry = baseEntry('restore-undo', original.target.name, { source: 'undo', now: deps.now(), id: newId('j'), undoOf: original.id })
      if (original.change?.kind !== 'restore') {
        entry.message = '복원 기록이 아닙니다.'
        return entry
      }
      const bots = await readBots()
      const ctx = {
        run: deps.run,
        fs,
        botsDir: deps.backup.botsDir,
        botIds: new Set(bots.map((b) => b.id)),
        // 0.8.8까지의 기록은 옛 자료 폴더 경로를 담고 있어 옮긴 곳으로 바꿔 읽음(0.8.9)
        pointDir: movedPath(original.change.point, await deps.data()),
        guidesPath: join(await dataDir(), PROFILE_NAME),
        getSetting: async (key: string) => ((await orca.settings.get()) as Record<string, unknown>)[key],
        setSetting: (key: string, value: SettingValue) => orca.settings.set(key, value)
      }
      const results: string[] = []
      let failed = 0
      let manual = 0
      const data = await deps.data()
      for (const raw of [...original.change.steps].reverse()) {
        const step = raw.type === 'guides' ? { ...raw, path: movedPath(raw.path, data) } : raw
        const r = await undoStep(step, ctx)
        if (r.manual) manual++
        else if (!r.ok) failed++
        if (r.ok && step.type === 'bot-model' && step.before) {
          const recs = await records()
          recs.bots[step.bot] = { ...step.before, at: deps.now() }
          await orca.storage.set('botRecords', recs)
        }
        results.push(r.message)
      }
      entry.ok = failed === 0
      entry.message = `되돌림 ${original.change.steps.length - failed - manual}개${manual > 0 ? `, 손으로 할 것 ${manual}개` : ''}${failed > 0 ? `, 실패 ${failed}개` : ''}. ${results.join(' / ')}`
      return entry
    }

    // 1시간마다 확인해 설정한 주기가 지났으면 백업 폴더로 내보냄(기본 꺼짐, AI를 부르지 않음)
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
        await orca.storage.set('autoExport', { version: 1, at: deps.now() })
        if (!entry.ok) await notify('사무실 자동 내보내기 실패', entry.message)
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
        await deps.writeOrgFile(orgFileText(buildOrg(bots, autos, recs, deps.now(), launches), lastUsage, deps.now(), policy.notes))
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
        deps.run(['orchestration', 'worker-list']) as Promise<{ workers: RawWorker[] }>
      ])
      lastUsage = buildUsage(account, countLiveWorkers(workers.workers ?? []), s, deps.now())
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
        if (messages.length > 0) await notify('사무실 사용량 경고', messages.join('\n'))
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
          const runnable = candidates.filter((r) => r.unregisterBlocks.length === 0)
          if (runnable.length > 0) {
            const outcomes = await run('unregister', runnable, 'auto')
            const done = outcomes.filter((o) => o.ok).map((o) => o.name)
            if (done.length > 0) await notify('미사용 프로젝트 등록 해제', `${done.join(', ')}. 변경 기록에서 되돌릴 수 있습니다.`)
            changed()
          }
        } else if (fresh.length > 0) {
          await notify(
            `${s.idleHours}시간 미사용 프로젝트 ${fresh.length}개`,
            `${fresh.map((r) => r.name).join(', ')}. 사무실 관리 패널에서 미리보기 뒤 숨기거나 등록 해제할 수 있습니다.`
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
          if (done.length > 0) await notify('새 폴더 자동 등록', `${done.join(', ')}. 변경 기록에서 되돌릴 수 있습니다.`)
          changed()
        }
      } catch (error) {
        orca.log(`새 폴더 검사 실패: ${error}`)
      }
    }

    // ── 0.8.9 켤 때 한 번: 자료 폴더 옮기기, SOUL.md 구간 표시 바꾸기 ─────────────

    /** 자료 폴더를 옮겼거나 옮기지 못했으면 로그와 기록에 남김. 같은 알림은 한 번만 기록함 */
    const noteDataDir = async () => {
      const data = await deps.data()
      if (!data.message) return
      orca.log(data.message)
      const key = `${data.outcome}:${data.dir}`
      if ((await orca.storage.get('dataDirNote')) === key) return
      const entry = baseEntry('data-move', DATA_DIR_NAME, { source: 'auto', now: deps.now(), id: newId('j') })
      entry.target.path = data.dir
      entry.ok = data.outcome === 'moved'
      entry.message = data.message
      await record(entry)
      startupRecorded = true
      await orca.storage.set('dataDirNote', key)
    }

    /**
     * 0.8.8까지의 구간 표시(<!-- HOM 지침 시작·끝 -->) 두 줄만 새 표시로 바꿈. 처음 켤 때 한 번(storage soulMarkers).
     * 바꾸기 전 원본은 SOUL.md를 바꿀 때처럼 사본과 기록에 남김. 표시가 없거나 한 쌍이 아니거나 쓰지 못하면 건너뛰고 로그에 남김
     */
    const migrateMarkers = async () => {
      if ((await orca.storage.get('soulMarkers')) === 1) return
      for (const bot of await readBots()) {
        const skip = (why: string) => orca.log(`구간 표시 바꾸기 건너뜀(${bot.name}): ${why}`)
        const home = await deps.soul.home(bot.id)
        if (!home) {
          skip('봇 홈 폴더를 찾지 못했습니다.')
          continue
        }
        const path = join(home, 'SOUL.md')
        let raw: Uint8Array | null
        try {
          raw = await fs.read(path)
        } catch (error) {
          skip(`SOUL.md를 읽지 못했습니다: ${error}`)
          continue
        }
        if (raw === null) {
          skip('SOUL.md가 없습니다.')
          continue
        }
        const now = await deps.soul.read(path)
        const out = renameMarkers(now)
        if ('skip' in out) {
          skip(out.skip)
          continue
        }
        const entry = baseSoulEntry('soul-markers', bot.name, null)
        entry.source = 'auto'
        try {
          await deps.soul.backup(bot.name, entry.at, now)
          await deps.soul.write(path, out.next, new Set([bot.id]))
          const written = await deps.soul.read(path)
          entry.change = { kind: 'soul', bot: bot.name, path, backup: now, beforeHash: hashText(now), afterHash: hashText(written) }
          entry.ok = true
          entry.message = '구간 표시 두 줄을 새 표시(<!-- 사무실 지침 시작·끝 -->)로 바꿨습니다. 구간 안팎 글은 그대로입니다. 바꾸기 전 원본을 기록에 남겼습니다.'
        } catch (error) {
          entry.message = `구간 표시를 바꾸지 못했습니다: ${error instanceof Error ? error.message : String(error)}`
          skip(entry.message)
        }
        await record(entry)
        startupRecorded = true
      }
      await orca.storage.set('soulMarkers', 1)
    }

    // 켤 때 하는 일이 기록을 남겼는지(열린 패널에 알릴지)
    let startupRecorded = false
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
      // 기록을 남겼을 때만 열린 패널에 알림
      if (startupRecorded) changed()
    })

    /** 변경 기록 탭 아래 줄: 기록 파일 폴더와, 옛 자료 폴더가 남았거나 옮기지 못했을 때의 알림 */
    orca.panels.handle('data.info', async () => {
      await startup
      const data = await deps.data()
      const short = (p: string) => (p === deps.home || p.startsWith(deps.home + '/') || p.startsWith(deps.home + '\\') ? '~' + p.slice(deps.home.length) : p)
      return { dir: short(data.dir), warning: data.outcome === 'both' || data.outcome === 'failed' ? data.message : '' }
    })

    // ── 0.9.0 동기화 ────────────────────────────────────────
    let sync: SyncService | null = null
    if (deps.syncIo) {
      const io = deps.syncIo
      sync = createSyncService({
        dataDir,
        fs,
        storeFs: io.storeFs,
        run: deps.run,
        tool: io.tool,
        exists: io.exists,
        computerName: computerName(deps.backup.hostname),
        plugin: io.plugin,
        home: deps.home,
        platform: deps.backup.platform,
        tmpDir: io.tmpDir,
        readBots: async () => {
          const out: { id: string; name: string; home: string | null }[] = []
          for (const b of (await readBots()).filter((x) => !x.server)) out.push({ id: b.id, name: b.name, home: await deps.soul.home(b.id) })
          return out
        },
        guidesPath: async () => join(await dataDir(), PROFILE_NAME),
        // 바꾸기 전 원본을 복구 지점에 남기고 단계를 한 기록에 모음(복원과 같은 방법으로 되돌림)
        apply: async (changes, label) => {
          const at = deps.now()
          const pointDir = join(await dataDir(), 'restore-points', `${computerName(deps.backup.hostname)}-${stamp(at)}-sync-${newId('p')}`)
          const bots = (await readBots()).filter((x) => !x.server)
          const ctx = {
            run: deps.run,
            fs,
            botsDir: deps.backup.botsDir,
            botIds: new Set(bots.map((b) => b.id)),
            pointDir,
            setSetting: (key: string, value: SettingValue) => orca.settings.set(key, value),
            knownRepoIds: new Set<string>(),
            guidesPath: join(await dataDir(), PROFILE_NAME),
            botRecord: () => null
          }
          const r = await applyChanges(changes, ctx, ctx.guidesPath)
          if (r.steps.length > 0) await fs.write(join(pointDir, 'steps.json'), toBytes(JSON.stringify(r.steps, null, 2) + '\n'))
          const entry = baseEntry('sync', label, { source: 'auto', now: at, id: newId('j') })
          entry.change = { kind: 'restore', backup: label, point: pointDir, steps: r.steps }
          entry.ok = r.done.length > 0 && r.failed.length === 0
          const names = changes.filter((c) => r.done.includes(c.key)).map((c) => `${c.botName ?? '사무실'} ${c.rel}${c.from.length ? `(${c.from.join(', ')})` : ''}`)
          entry.message = `동기화로 ${r.done.length}개를 바꿨습니다${r.failed.length ? `, ${r.failed.length}개 못 함: ${r.failed.map((f) => f.message).join(' / ')}` : ''}. ${names.join(', ')}. 바꾸기 전 원본: ${pointDir}`
          await record(entry)
          return r
        },
        busy,
        leader: () => (deps.leader ? deps.leader() : true),
        now: deps.now,
        log: (m) => orca.log(m),
        changed: () => {
          changed()
          deps.syncNotice?.(() => sync?.notice() ?? null)
        }
      })
    }
    const needSync = () => {
      if (!sync) throw new Error('이 실행에서는 동기화를 쓸 수 없습니다.')
      return sync
    }
    orca.panels.handle('sync.read', async () => (sync ? sync.view() : null))
    orca.panels.handle('sync.setLocation', async ({ location }: { location: Location | null }) => {
      await needSync().setLocation(location)
      return needSync().view()
    })
    orca.panels.handle('sync.setCategories', async ({ categories }: { categories: SyncConfig['categories'] }) => {
      await needSync().setCategories(categories)
      return needSync().view()
    })
    orca.panels.handle('sync.setPair', async ({ botId, pair, auto }: { botId: string; pair: string | null; auto: boolean }) => {
      await needSync().setPair(botId, auto ? undefined : pair)
      return needSync().view()
    })
    orca.panels.handle('sync.setLocalOnly', async ({ key, lines }: { key: string; lines: string[] }) => {
      await needSync().setLocalOnly(key, lines)
      return needSync().view()
    })
    orca.panels.handle('sync.now', async ({ massOk }: { massOk?: boolean }) => {
      if (restoring > 0) throw new Error('복원을 적용하는 중입니다. 끝난 뒤 다시 눌러 주세요.')
      await needSync().now({ massOk: massOk === true })
      return needSync().view()
    })
    orca.panels.handle('sync.review', async ({ remoteId, choices, localOnly }: { remoteId: string; choices: Record<string, ReviewChoice>; localOnly: Record<string, string[]> }) => {
      await needSync().review(remoteId, choices, localOnly)
      return needSync().view()
    })
    orca.panels.handle('sync.resolve', async ({ key, remoteId, choice }: { key: string; remoteId: string; choice: 'mine' | 'theirs' }) => {
      await needSync().resolve(key, remoteId, choice)
      return needSync().view()
    })

    // 0.9.0 자동 업데이트가 끝나면 변경 기록에 한 줄(되돌리지 않음)
    deps.updateTools?.({
      record: async (message) => {
        const entry = baseEntry('plugin-update', 'hossam-orcaboard', { source: 'auto', now: deps.now(), id: newId('j') })
        entry.ok = true
        entry.message = message
        await record(entry)
        changed()
      }
    })

    if (deps.timers) {
      void tickUsage()
      void tickIdle()
      void tickFolders()
      void tickExport()
      const a = setInterval(tickUsage, USAGE_MS)
      const b = setInterval(tickIdle, IDLE_MS)
      const c = setInterval(tickFolders, FOLDER_MS)
      const d = setInterval(tickExport, AUTO_EXPORT_MS)
      // 동기화: 켤 때 한 번(잠시 뒤), 그 뒤 1분마다 잠잠한지·5분이 지났는지 봄
      const syncTick = (force: boolean) => void sync?.tick(force).catch((error) => orca.log(`동기화 실패: ${error}`))
      const e0 = setTimeout(() => syncTick(true), 20_000)
      const e = setInterval(() => syncTick(false), 60_000)
      stopTimers = () => {
        clearInterval(a)
        clearInterval(b)
        clearInterval(c)
        clearInterval(d)
        clearTimeout(e0)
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
  updateTools?: (tools: UpdateTools) => void,
  leader?: () => boolean,
  sync?: { plugin: string; notice: (notice: () => string | null) => void; remoteAvatar?: (botId: string) => Promise<Avatar | null> }
): void {
  // 자료 폴더는 처음 부를 때 한 번 정함(옛 폴더 옮기기 포함). 기록·사본·org.json·guides.json은 모두 그 뒤에 씀
  let settled: Promise<DataDir> | null = null
  const data = () => (settled ??= settleDataDir(nodeDirFs, ORCA_DIR))
  const dir = async () => (await data()).dir
  activateWith({
    run: runOrca,
    now: () => Date.now(),
    home: homedir(),
    writeJournal: async (entry) => {
      const journalDir = join(await dir(), 'journal')
      await mkdir(journalDir, { recursive: true })
      await appendFile(join(journalDir, journalFileName(entry.at)), journalLine(entry), 'utf8')
    },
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
        await writeFile(join(soulDir, `${safeName(bot)}-${at}.md`), text, 'utf8')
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
      await writeFile(join(d, 'org.json'), text, 'utf8')
    },
    data,
    timers: true,
    profile: async () => readProfile(join(await dir(), PROFILE_NAME)),
    busy: sharedBusy,
    updateTools,
    leader,
    syncIo: sync ? { storeFs: nodeStoreFs, tool: nodeTool, tmpDir: tmpdir(), exists: async (p) => (await nodeDirFs.kind(p)) !== null, plugin: sync.plugin } : undefined,
    syncNotice: sync?.notice,
    remoteAvatar: sync?.remoteAvatar
  })(orca)
}

export function deactivate(): void {
  stopTimers?.()
  stopTimers = null
}
