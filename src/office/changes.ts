// 봇 모델·강도, 자동화 AI, 새 폴더 등록의 미리보기 줄과 실행·되돌리기.
// orca 호출은 넘겨받은 run(허용 목록을 거침)으로만 하고, 쓰기마다 적용 경로(purpose)를 붙인다.
import type { Run } from './cli'
import { baseEntry } from './journal'
import type { RawAutomation, RawBot, BotRecords } from './org'
import { automationLock, setupEffort, setupModel } from './org'
import type { ChangeRow, FolderCandidate, JournalEntry, ModelCatalog, ModelChoice } from './protocol'
import { tr } from '../../panel/i18n.js'

/** 모델이나 강도를 Orca 기본값으로 되돌리는 값(`orca bot set --model default`). null은 그대로 둠 */
export const RESET = 'default'
const orNull = (value: string | null) => (value === RESET ? null : value)

type Opts = { source: JournalEntry['source']; now: number; id: string; undoOf?: string | null }

const show = (v: string | null | undefined) => v ?? tr`기본값`
const choiceText = (agent: string | null, model: string | null, effort: string | null) =>
  `${agent ?? tr`봇의 AI`} / ${show(model)} / ${show(effort)}`

/** `agent models --json` 결과를 필요한 것만 남겨 저장 */
export function parseModels(raw: unknown): ModelCatalog['agents'][string] {
  const r = raw as { models?: { id: string; label?: string; isDefault?: boolean; efforts?: { value: string }[] }[]; fetchedAt?: number }
  return {
    models: (r.models ?? []).map((m) => ({
      id: m.id,
      label: m.label ?? m.id,
      isDefault: m.isDefault === true,
      efforts: (m.efforts ?? []).map((e) => e.value)
    })),
    fetchedAt: typeof r.fetchedAt === 'number' ? r.fetchedAt : 0
  }
}

/** 고른 모델·강도가 그 AI 목록에 있는지. 맞으면 null */
export function choiceProblem(catalog: ModelCatalog, agent: string, model: string | null, effort: string | null): string | null {
  const list = catalog.agents[agent]
  model = orNull(model)
  effort = orNull(effort)
  if (!model && !effort) return null
  if (!list || list.models.length === 0) return tr`${agent} 모델 목록이 없습니다. 1분 뒤 조직 탭을 다시 열면 새로 받습니다.`
  if (model) {
    const found = list.models.find((m) => m.id === model)
    if (!found) return tr`${agent} 목록에 없는 모델입니다: ${model}`
    if (effort && !found.efforts.includes(effort)) return tr`${model}이 받지 않는 강도입니다: ${effort}`
  } else if (effort && !list.models.some((m) => m.efforts.includes(effort))) {
    return tr`${agent} 모델이 받지 않는 강도입니다: ${effort}`
  }
  return null
}

// ── 봇 모델·강도 ─────────────────────────────────────────────

export function botRow(
  bot: RawBot | undefined,
  name: string,
  want: ModelChoice,
  records: BotRecords | null,
  catalog: ModelCatalog
): ChangeRow {
  const record = records?.bots[name] ?? null
  const before = record ? `${show(record.model)} / ${show(record.effort)}` : tr`알 수 없음(이 플러그인의 기록 없음)`
  const after = `${show(want.model ?? record?.model)} / ${show(want.effort ?? record?.effort)}`
  const base = { key: name, name, before, after, undo: record ? tr`이전 기록값으로` : tr`되돌릴 값 없음` }
  if (!bot) return { ...base, ok: false, reason: tr`지금 없는 봇` }
  if (!want.model && !want.effort) return { ...base, ok: false, reason: tr`모델이나 강도를 골라 주세요` }
  const problem = choiceProblem(catalog, bot.agent, want.model, want.effort)
  if (problem) return { ...base, ok: false, reason: problem }
  return { ...base, ok: true, reason: '' }
}

export function botSetArgs(name: string, choice: ModelChoice): string[] {
  return [
    'bot',
    'set',
    '--bot',
    name,
    ...(choice.model ? ['--model', choice.model] : []),
    ...(choice.effort ? ['--effort', choice.effort] : [])
  ]
}

/** 봇 모델·강도 적용. before는 HOM 기록값(없으면 null), after는 적용 뒤 값(빠진 것은 기록값으로 채움) */
export async function performBotSet(
  run: Run,
  name: string,
  want: ModelChoice,
  before: ModelChoice | null,
  opts: Opts,
  /** --bot에 넣을 값(org.ts botRef) */
  ref = name
): Promise<JournalEntry> {
  const entry = baseEntry('bot-set', name, opts)
  // 모델을 되돌리면 Orca가 강도도 함께 되돌린다
  const effort = want.effort ?? (want.model === RESET ? null : (before?.effort ?? null))
  const after = { model: orNull(want.model ?? before?.model ?? null), effort: orNull(effort) }
  entry.change = { kind: 'bot', bot: name, before, after }
  try {
    await run(botSetArgs(ref, want), { purpose: 'bot' })
    entry.ok = true
    entry.message = tr`모델·강도를 ${show(after.model)} / ${show(after.effort)}(으)로 바꿨습니다.`
  } catch (error) {
    entry.message = errorText(error)
  }
  return entry
}

// ── 자동화 AI·모델·강도 ──────────────────────────────────────

export type AutomationTarget = { agent: string; model: string | null; effort: string | null }

/** 사본에서 이 자동화가 따로 정한 AI·모델·강도. agent가 null이면 봇의 AI를 따름 */
export function automationChoice(raw: RawAutomation): { agent: string | null; model: string | null; effort: string | null } {
  const setup = raw.bot?.agentSetup ?? null
  return { agent: setup?.agent ?? null, model: setupModel(setup), effort: setupEffort(setup) }
}

export function automationRow(raw: RawAutomation | undefined, id: string, want: AutomationTarget, catalog: ModelCatalog): ChangeRow {
  if (!raw) return { key: id, name: id, before: '-', after: '-', ok: false, reason: tr`지금 없는 자동화`, undo: '-' }
  const now = automationChoice(raw)
  const base = {
    key: raw.id,
    name: raw.name,
    before: choiceText(now.agent ?? raw.agentId ?? null, now.model, now.effort),
    after: choiceText(want.agent, want.model, want.effort),
    undo: tr`바꾸기 전 사본으로`
  }
  const lock = automationLock(raw)
  if (lock) return { ...base, ok: false, reason: lock }
  if (now.agent === want.agent && now.model === want.model && now.effort === want.effort) {
    return { ...base, ok: false, reason: tr`이미 같은 값` }
  }
  if (want.model || want.effort) {
    const problem = choiceProblem(catalog, want.agent, want.model, want.effort)
    if (problem) return { ...base, ok: false, reason: problem }
  }
  return { ...base, ok: true, reason: '' }
}

export function automationEditArgs(id: string, target: { agent: string | null; model: string | null; effort: string | null }): string[] {
  // agent가 null이면 자동화가 봇의 AI를 따르던 상태 → `--agent bot`으로 돌려놓음(CLI 도움말)
  return [
    'automations',
    'edit',
    id,
    '--agent',
    target.agent ?? 'bot',
    ...(target.model ? ['--model', target.model] : []),
    ...(target.effort ? ['--effort', target.effort] : [])
  ]
}

/**
 * 같은 AI에서 모델이나 강도만 기본값으로 되돌리는 인자가 Orca에 없어, 앞에 정한 값(봇의 AI를 따르던 자동화는 봇의 값)이 남는다.
 * 그럴 때 먼저 잠깐 다른 AI로 바꾸면 그 값이 지워진다
 */
function clearingAgent(raw: RawAutomation, want: AutomationTarget): string | null {
  const now = automationChoice(raw)
  if (want.agent !== (now.agent ?? raw.agentId)) return null
  const stays = now.agent === null ? !want.model || !want.effort : (now.model && !want.model) || (now.effort && !want.effort)
  return stays ? (want.agent === 'claude' ? 'codex' : 'claude') : null
}

/** 바꾸기 전 `automations show` 사본을 떠 두고 바꾼다 */
export async function performAutomationEdit(run: Run, id: string, want: AutomationTarget, opts: Opts): Promise<JournalEntry> {
  const entry = baseEntry('automation-edit', id, opts)
  try {
    const { automation } = (await run(['automations', 'show', id])) as { automation: RawAutomation }
    entry.target.name = automation.name
    const lock = automationLock(automation)
    if (lock) throw new Error(lock)
    const before = automationChoice(automation)
    entry.change = { kind: 'automation', id, name: automation.name, before, after: want, snapshot: JSON.stringify(automation) }
    const clearing = clearingAgent(automation, want)
    if (clearing) await run(automationEditArgs(id, { agent: clearing, model: null, effort: null }), { purpose: 'automation' })
    try {
      await run(automationEditArgs(id, want), { purpose: 'automation' })
    } catch (error) {
      // 잠깐 바꾼 AI로 남지 않게 되돌린다
      if (clearing) await run(automationEditArgs(id, before), { purpose: 'automation' })
      throw error
    }
    entry.ok = true
    entry.message = tr`AI·모델·강도를 ${choiceText(want.agent, want.model, want.effort)}(으)로 바꿨습니다.`
  } catch (error) {
    entry.message = errorText(error)
  }
  return entry
}


// ── 새 폴더 등록 ─────────────────────────────────────────────

export function registerRow(candidate: FolderCandidate | undefined, path: string): ChangeRow {
  if (!candidate) return { key: path, name: path, before: '-', after: '-', ok: false, reason: tr`지금 후보가 아님(이미 등록했거나 폴더가 없음)`, undo: '-' }
  return {
    key: candidate.path,
    name: candidate.name,
    before: tr`등록 안 됨`,
    after: tr`등록(${candidate.kind === 'git' ? 'git' : tr`폴더`})`,
    ok: true,
    reason: '',
    undo: tr`숨김으로(등록 해제는 하지 않음)`
  }
}

/** repo add. 같은 경로가 이미 있으면 Orca가 기존 기록을 돌려줌(0단계 확인) → reused로 남기고 되돌리지 않음 */
export async function performRegister(run: Run, candidate: FolderCandidate, knownIds: Set<string>, opts: Opts): Promise<JournalEntry> {
  const entry = baseEntry('register', candidate.name, opts)
  entry.target = { repoId: '', name: candidate.name, path: candidate.path, home: candidate.home, kind: candidate.kind }
  entry.before = { hidden: false, registered: false }
  try {
    const { repo } = (await run(['repo', 'add', '--path', candidate.path, '--kind', candidate.kind], { purpose: 'register' })) as {
      repo: { id: string }
    }
    const reused = knownIds.has(repo.id)
    entry.target.repoId = repo.id
    entry.after = { hidden: false, registered: true }
    entry.change = { kind: 'register', reused }
    entry.ok = true
    entry.message = reused ? tr`이미 등록된 기록을 그대로 썼습니다.` : tr`등록했습니다(${candidate.kind === 'git' ? 'git' : tr`폴더`}).`
  } catch (error) {
    entry.message = errorText(error)
  }
  return entry
}


function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

