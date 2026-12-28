// AI별 남은 사용량. Orca가 이미 받아 둔 값만 읽고, 자격 증명이나 각 회사의 API는 쓰지 않는다.
// 명령 출력과 오류 글에는 계정 정보가 섞일 수 있어 여기서 고른 숫자와, 0.9.0부터 그 숫자를 읽은 계정의 이메일만 화면으로 보낸다.
// 이메일은 화면에만 보이고 저장소·백업·org.json에는 남기지 않는다. 0.9.2부터 연결된 컴퓨터의 화면에 같은 값을 보이려고
// 플러그인 기록 한 줄(src/remoteusage.ts, Orca 메모리에만 있고 연결된 컴퓨터의 Orca만 읽음)로만 보낸다.
// 0.9.15부터 쓰지 않는 계정과 시스템 기본 계정도 이메일·원본 계정 id(Claude organizationUuid, Codex providerAccountId·workspaceAccountId)·
// 사용량과 Codex 작업 공간 이름을 함께 보낸다(주인 결정). 토큰, 계정 홈 폴더, 오류 글은 여전히 보내지 않는다.
import type { RunOrca } from './cli'
import type { AiAccount, Usage, UsageLimit, UsageReport, UsageWindow } from './protocol'
import type { UsageMemory } from './usagememory'
import { tr } from '../panel/i18n.js'

type Fields = Record<string, unknown>

const MINUTE = 60_000
/** 오류여도 고장이 아니라 이 컴퓨터에서 그 AI의 구독을 쓰지 않는다는 뜻인 것 */
const NOT_USED = ['missing-credentials', 'no-subscription']

function fields(value: unknown): Fields {
  return typeof value === 'object' && value ? (value as Fields) : {}
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function windowOf(value: unknown): UsageWindow | null {
  const { usedPercent, resetsAt } = fields(value)
  const used = numberOf(usedPercent)
  if (used === null) return null
  const at = numberOf(resetsAt)
  // 00:10에 풀리는 것이 00:09:59.5로 와서 분 단위로 맞춘다.
  return { used, resetsAt: at === null ? null : Math.round(at / MINUTE) * MINUTE }
}

/** 단기 제한의 이름. Orca가 창 길이를 주면 그대로 쓴다 */
export function sessionName(value: unknown): string {
  const minutes = numberOf(fields(value).windowMinutes)
  return minutes && minutes % 60 === 0 && minutes < 24 * 60 ? `${minutes / 60}시간` : '5시간'
}

/** 기간마다 한 줄. 단기와 주간은 하나만 와도 둘 다 두어 빠진 쪽을 「확인 불가」로 보인다 */
function limitsOf(ai: Fields): UsageLimit[] {
  const limits: UsageLimit[] = []
  if (ai.session || ai.weekly) {
    limits.push({ name: sessionName(ai.session), kind: 'session', window: windowOf(ai.session) })
    limits.push({ name: '주간', kind: 'weekly', window: windowOf(ai.weekly) })
  }
  // fableWeekly처럼 「모델 이름 + Weekly」인 것은 그 모델만의 주간 제한이다.
  for (const [key, value] of Object.entries(ai)) {
    const model = /^([a-z]+)Weekly$/.exec(key)?.[1]
    if (model && value) {
      const name = `${model[0].toUpperCase()}${model.slice(1)} 주간`
      limits.push({ name, kind: 'model', window: windowOf(value) })
    }
  }
  if (ai.monthly) limits.push({ name: '월간', kind: 'monthly', window: windowOf(ai.monthly) })
  return limits
}

function extraOf(value: unknown): Usage['extra'] {
  const { enabled, spent, spendLimit, currencyCode } = fields(value)
  if (enabled !== true) return null
  const currency = /^[A-Z]{3}$/.test(String(currencyCode)) ? String(currencyCode) : 'USD'
  return { spent: numberOf(spent), limit: numberOf(spendLimit), currency }
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)

/**
 * 0.9.18 Orca는 시스템 기본 계정의 id를 readingAccount에서는 null이나 「<agent>-system-default」로,
 * 쓰지 않는 계정의 사용량(inactive…Accounts)에서는 「<agent>-system-default」로 적는다. 모두 'system'으로 맞추고, 그 밖의 id는 그대로(없으면 null)
 */
function systemIdOf(agent: string, value: unknown): string | null {
  if (value === null) return 'system'
  const id = text(value)
  return id === `${agent}-system-default` ? 'system' : id
}

/**
 * 0.9.0 그 AI의 사용량 숫자를 읽은 계정의 이메일. 모르면 짐작하지 않고 null.
 * 1. 사용량의 usageMetadata.readingAccount(숫자를 읽은 계정): accountId가 있으면 그 계정, null이면 시스템 기본 계정
 * 2. 없으면 실행 환경(host)별 활성 계정, 그다음 activeAccountId, 그다음 시스템 기본 계정
 * 시스템 기본 계정의 이메일은 Claude는 systemDefaultEmail, Codex는 systemDefault.email에 있다
 */
export function accountOf(answer: unknown, agent: string): string | null {
  const all = fields(answer)
  const section = fields(all[agent])
  const accounts = Array.isArray(section.accounts) ? (section.accounts as unknown[]).map(fields) : []
  const emailOf = (id: unknown) => {
    if (typeof id !== 'string' || !id) return null
    const found = accounts.find((one) => one.id === id)
    return found && typeof found.email === 'string' && found.email ? found.email : null
  }
  const systemEmail = () => {
    const direct = section.systemDefaultEmail
    if (typeof direct === 'string' && direct) return direct
    const nested = fields(section.systemDefault).email
    return typeof nested === 'string' && nested ? nested : null
  }
  const reading = fields(fields(fields(fields(all.rateLimits)[agent]).usageMetadata).readingAccount)
  if ('accountId' in reading) {
    // 숫자를 읽은 계정이 기준. id를 목록에서 찾지 못하면 비워 둔다
    return systemIdOf(agent, reading.accountId) === 'system' ? systemEmail() : emailOf(reading.accountId)
  }
  const byRuntime = fields(section.activeAccountIdsByRuntime).host
  const active = typeof byRuntime === 'string' && byRuntime ? byRuntime : section.activeAccountId
  if (typeof active === 'string' && active) return emailOf(active)
  return systemEmail()
}

/** 이 컴퓨터에서 쓰지 않는 AI면 null */
function usageOf(agent: string, value: unknown, answer: unknown = null): Usage | null {
  const ai = fields(value)
  const failed = ai.status === 'error'
  if (!failed && ai.status !== 'ok') return null
  if (NOT_USED.includes(String(fields(ai.usageMetadata).failureKind))) return null
  return {
    agent,
    updatedAt: numberOf(ai.updatedAt),
    failed,
    limits: limitsOf(ai),
    extra: extraOf(ai.extraUsage),
    account: accountOf(answer, agent)
  }
}

/** 쓰지 않는 계정의 사용량을 Orca가 두는 곳 */
const INACTIVE: Record<string, string> = { claude: 'inactiveClaudeAccounts', codex: 'inactiveCodexAccounts' }
/** 0.9.15 계정 목록을 읽고 바꿀 수 있는 AI */
export const ACCOUNT_AGENTS = Object.keys(INACTIVE)

/** 사용량 숫자를 읽은 계정의 id. Orca가 적지 않았으면 null */
export function readingIdOf(answer: unknown, agent: string): string | null {
  const reading = fields(fields(fields(fields(fields(answer).rateLimits)[agent]).usageMetadata).readingAccount)
  return 'accountId' in reading ? (systemIdOf(agent, reading.accountId) ?? 'system') : null
}

/**
 * 0.9.15 그 AI의 계정 목록. 쓰지 않는 계정과 시스템 기본 계정(이메일을 알거나 지금 쓰면)도 넣는다.
 * 지금 쓰는 계정의 사용량은 rateLimits[agent]에서, 쓰지 않는 계정의 값은 rateLimits.inactive…Accounts에서 읽는다.
 * Claude 계정은 email·organizationUuid, Codex 계정은 email·providerAccountId·workspaceAccountId·workspaceLabel을 쓴다
 */
export function accountsFor(answer: unknown, agent: string): AiAccount[] {
  const all = fields(answer)
  // Orca가 그 AI의 계정 칸을 주지 않으면 계정을 지어내지 않는다
  if (!all[agent] || typeof all[agent] !== 'object') return []
  const section = fields(all[agent])
  const limits = fields(all.rateLimits)
  const rows = Array.isArray(section.accounts) ? (section.accounts as unknown[]).map(fields) : []
  const host = fields(section.activeAccountIdsByRuntime).host
  const activeId = text(typeof host === 'string' ? host : section.activeAccountId) ?? 'system'
  // 지금 쓰는 계정의 숫자는 그 숫자를 읽은 계정에 붙인다(accountOf와 같은 기준)
  const readingId = readingIdOf(answer, agent) ?? activeId
  const activeUsage = usageOf(agent, limits[agent])
  const inactive = new Map(
    (Array.isArray(limits[INACTIVE[agent]]) ? (limits[INACTIVE[agent]] as unknown[]) : []).map((entry) => {
      const { accountId, rateLimits } = fields(entry)
      return [systemIdOf(agent, accountId) ?? '', usageOf(agent, rateLimits)] as const
    })
  )
  const usageFor = (id: string) => {
    const found = id === readingId ? activeUsage : inactive.get(id) ?? null
    return found && { updatedAt: found.updatedAt, failed: found.failed, limits: found.limits, extra: found.extra }
  }
  const accounts: AiAccount[] = rows.flatMap((row) => {
    const id = text(row.id)
    if (!id) return []
    return [
      {
        agent,
        id,
        email: text(row.email),
        org: text(row.organizationUuid),
        provider: text(row.providerAccountId),
        workspace: text(row.workspaceAccountId),
        plan: text(row.workspaceLabel),
        system: false,
        active: id === activeId,
        needsSignIn: row.needsSignIn === true,
        usage: usageFor(id)
      }
    ]
  })
  const system = fields(section.systemDefault)
  const email = text(section.systemDefaultEmail) ?? text(system.email)
  if (email || activeId === 'system') {
    accounts.push({
      agent,
      id: 'system',
      email,
      org: text(section.systemDefaultOrganizationUuid),
      provider: text(system.providerAccountId),
      workspace: text(system.workspaceAccountId),
      plan: text(system.workspaceLabel),
      system: true,
      active: activeId === 'system',
      needsSignIn: section.systemDefaultNeedsSignIn === true,
      usage: usageFor('system')
    })
  }
  return accounts
}

function reportOf(answer: unknown): UsageReport {
  const ais = Object.entries(fields(fields(answer).rateLimits)).flatMap(
    ([agent, value]) => usageOf(agent, value, answer) ?? []
  )
  return { failed: false, ais, accounts: ACCOUNT_AGENTS.flatMap((agent) => accountsFor(answer, agent)) }
}

/** memory가 있으면 Orca가 값을 주지 않은 계정을 마지막으로 받은 값으로 채운다(0.9.40, src/usagememory.ts) */
export function createUsageReader(runOrca: RunOrca, memory?: UsageMemory) {
  let last: UsageReport = { failed: true, ais: [], accounts: [] }
  return async function readUsage(signal?: AbortSignal): Promise<UsageReport> {
    try {
      // --agent를 붙이면 rateLimits가 빠진다.
      const answer = await runOrca(['account', 'list'], signal)
      const report = reportOf(answer)
      if (memory) {
        const listed = ACCOUNT_AGENTS.filter((agent) => Array.isArray(fields(fields(answer)[agent]).accounts))
        report.accounts = await memory.fill(report.accounts ?? [], listed)
      }
      last = report
      return last
    } catch {
      const failed = <T extends { failed: boolean } | null>(one: T): T => (one ? { ...one, failed: true } : one)
      return { failed: true, ais: last.ais.map(failed), accounts: last.accounts?.map((one) => ({ ...one, usage: failed(one.usage) })) }
    }
  }
}
