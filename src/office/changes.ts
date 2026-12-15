// 봇 모델·강도, 자동화 AI, 새 폴더 등록의 미리보기 줄과 실행·되돌리기.
// orca 호출은 넘겨받은 run(허용 목록을 거침)으로만 하고, 쓰기마다 적용 경로(purpose)를 붙인다.
import type { Run } from './cli'
import { baseEntry, perform } from './journal'
import type { RawAutomation, RawBot, BotRecords } from './org'
import { automationLock, setupEffort, setupModel } from './org'
import type { ChangeRow, FolderCandidate, JournalEntry, ModelCatalog, ModelChoice } from './protocol'

type Opts = { source: JournalEntry['source']; now: number; id: string; undoOf?: string | null }

const show = (v: string | null | undefined) => v ?? '기본값'
const choiceText = (agent: string | null, model: string | null, effort: string | null) =>
  `${agent ?? '봇의 AI'} / ${show(model)} / ${show(effort)}`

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
  if (!list || list.models.length === 0) return `${agent} 모델 목록이 없습니다. 「모델 목록 새로 받기」를 눌러 주세요.`
  if (model) {
    const found = list.models.find((m) => m.id === model)
    if (!found) return `${agent} 목록에 없는 모델입니다: ${model}`
    if (effort && !found.efforts.includes(effort)) return `${model}이 받지 않는 강도입니다: ${effort}`
  } else if (effort && !list.models.some((m) => m.efforts.includes(effort))) {
    return `${agent} 모델이 받지 않는 강도입니다: ${effort}`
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
  const before = record ? `${show(record.model)} / ${show(record.effort)}` : '알 수 없음(이 플러그인의 기록 없음)'
  const after = `${show(want.model ?? record?.model)} / ${show(want.effort ?? record?.effort)}`
  const base = { key: name, name, before, after, undo: record ? '이전 기록값으로' : '되돌릴 값 없음' }
  if (!bot) return { ...base, ok: false, reason: '지금 없는 봇' }
  if (!want.model && !want.effort) return { ...base, ok: false, reason: '모델이나 강도를 골라 주세요' }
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
  opts: Opts
): Promise<JournalEntry> {
  const entry = baseEntry('bot-set', name, opts)
  const after = { model: want.model ?? before?.model ?? null, effort: want.effort ?? before?.effort ?? null }
  entry.change = { kind: 'bot', bot: name, before, after }
  try {
    await run(botSetArgs(name, want), { purpose: 'bot' })
    entry.ok = true
    entry.message = `모델·강도를 ${show(after.model)} / ${show(after.effort)}(으)로 바꿨습니다.${before ? '' : ' 이전 값을 몰라 되돌릴 수 없습니다.'}`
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
  if (!raw) return { key: id, name: id, before: '-', after: '-', ok: false, reason: '지금 없는 자동화', undo: '-' }
  const now = automationChoice(raw)
  const base = {
    key: raw.id,
    name: raw.name,
    before: choiceText(now.agent ?? raw.agentId ?? null, now.model, now.effort),
    after: choiceText(want.agent, want.model, want.effort),
    undo: '바꾸기 전 사본으로'
  }
  const lock = automationLock(raw)
  if (lock) return { ...base, ok: false, reason: lock }
  if (now.agent === want.agent && now.model === want.model && now.effort === want.effort) {
    return { ...base, ok: false, reason: '이미 같은 값' }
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

const sameChoice = (a: { agent: string | null; model: string | null; effort: string | null }, b: typeof a) =>
  a.agent === b.agent && a.model === b.model && a.effort === b.effort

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
    await run(automationEditArgs(id, want), { purpose: 'automation' })
    entry.ok = true
    entry.message = `AI·모델·강도를 ${choiceText(want.agent, want.model, want.effort)}(으)로 바꿨습니다. 바꾸기 전 사본을 기록에 남겼습니다.`
  } catch (error) {
    entry.message = errorText(error)
  }
  return entry
}

/** 자동화 되돌리기. 적용 뒤 주인이 또 바꿨으면 덮어쓰지 않음 */
export async function undoAutomationEdit(run: Run, original: JournalEntry, opts: Opts): Promise<JournalEntry> {
  const change = original.change
  const entry = baseEntry('automation-edit', original.target.name, opts)
  try {
    if (change?.kind !== 'automation') throw new Error('자동화 기록이 아닙니다.')
    const { automation } = (await run(['automations', 'show', change.id])) as { automation: RawAutomation }
    const current = automationChoice(automation)
    if (!sameChoice(current, change.after)) {
      throw new Error(`적용 뒤 자동화가 또 바뀌어(지금 ${choiceText(current.agent, current.model, current.effort)}) 되돌리지 않습니다.`)
    }
    entry.change = { kind: 'automation', id: change.id, name: change.name, before: current, after: { ...change.before, agent: change.before.agent ?? 'bot' }, snapshot: JSON.stringify(automation) }
    await run(automationEditArgs(change.id, change.before), { purpose: 'automation' })
    entry.ok = true
    entry.message = `바꾸기 전 사본대로 ${choiceText(change.before.agent, change.before.model, change.before.effort)}(으)로 되돌렸습니다.`
  } catch (error) {
    entry.message = errorText(error)
  }
  return entry
}

// ── 새 폴더 등록 ─────────────────────────────────────────────

export function registerRow(candidate: FolderCandidate | undefined, path: string): ChangeRow {
  if (!candidate) return { key: path, name: path, before: '-', after: '-', ok: false, reason: '지금 후보가 아님(이미 등록했거나 폴더가 없음)', undo: '-' }
  return {
    key: candidate.path,
    name: candidate.name,
    before: '등록 안 됨',
    after: `등록(${candidate.kind === 'git' ? 'git' : '폴더'})`,
    ok: true,
    reason: '',
    undo: '숨김으로(등록 해제는 하지 않음)'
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
    entry.message = reused ? '이미 등록된 기록을 그대로 썼습니다.' : `등록했습니다(${candidate.kind === 'git' ? 'git' : '폴더'}).`
  } catch (error) {
    entry.message = errorText(error)
  }
  return entry
}

/** 새로 등록한 것은 숨김으로 되돌림(등록 해제는 파일 보존 확인이 필요한 별도 동작이라 하지 않음) */
export async function undoRegister(run: Run, original: JournalEntry, opts: Opts): Promise<JournalEntry> {
  if (original.change?.kind === 'register' && original.change.reused) {
    const entry = baseEntry('hide', original.target.name, opts)
    entry.message = '이미 있던 기록을 쓴 등록이라 되돌릴 것이 없습니다.'
    return entry
  }
  return perform(run, 'hide', { ...original.target, hidden: false }, { verified: false, ...opts })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 봇 되돌리기: 적용 전 HOM 기록값으로. 이전 값을 모르면 하지 않음 */
export async function undoBotSet(run: Run, original: JournalEntry, opts: Opts): Promise<JournalEntry> {
  const change = original.change
  if (change?.kind !== 'bot' || !change.before || (!change.before.model && !change.before.effort)) {
    const entry = baseEntry('bot-set', original.target.name, opts)
    entry.message = '되돌릴 값 없음: 적용 전 모델·강도를 이 플러그인이 몰랐습니다.'
    return entry
  }
  return performBotSet(run, change.bot, change.before, change.after, opts)
}
