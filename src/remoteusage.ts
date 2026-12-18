// 다른 컴퓨터의 AI 사용량(0.9.2).
// `orca account list`는 --environment를 받지 않아 원격 사용량을 바로 읽는 명령이 없다. 그래서 0.9.1 그림과 같은 통로를 쓴다:
// 각 컴퓨터의 보드가 자기 사용량을 플러그인 기록(orca.log) 한 줄로 남기고, 다른 컴퓨터가 `orca plugin logs <자기 key> --environment <서버>`로 읽는다.
// - 한 줄에는 AI마다 이름, 기간별 사용률·풀리는 시각, 추가 사용 금액, Orca가 값을 받은 시각, 그 컴퓨터의 사용량 칸에 이미 보이는 계정 표시만 담는다.
//   토큰과 인증 정보는 담지 않는다. 기록은 Orca 메모리에만 있고(최근 200줄) 연결된 컴퓨터의 Orca만 읽는다
// - 그림 줄이 200줄 밖으로 밀려나지 않게 값이 바뀌어도 10분에 한 번을 넘겨 남기지 않고, 바뀌지 않으면 30분마다 한 번만 다시 남긴다
// - 원격에서 온 값은 믿지 않는다. 형식·범위·길이를 검사하고 걸리면 그 줄을 버린다
// - 0.9.15 줄에 accounts(그 컴퓨터에 등록된 계정마다 이메일, 원본 계정 id, 쓰는지, 사용량)를 더한다. 이 컴퓨터의 계정 id(select 값)는 담지 않는다.
//   옛 판은 모르는 키를 건너뛰고 ais만 읽는다. accounts가 틀리면 그것만 버리고 ais는 쓴다. 줄이 길면 쓰지 않는 계정의 사용량부터 뺀다
import type { AiAccount, RemoteUsage, Usage, UsageLimit, UsageReport } from './protocol'

export const USAGE_TAG = 'orcaboard-usage/1 '
const MAX_LINE = 8000
/** 값이 바뀌어도 이보다 자주 남기지 않는다 */
export const USAGE_MIN_MS = 10 * 60_000
/** 바뀌지 않아도 이 간격이 지나면 다시 남겨, 받는 쪽이 살아 있는 값임을 안다 */
export const USAGE_BEAT_MS = 30 * 60_000
/** 받는 쪽: 남긴 지 이보다 오래된 값은 모름으로 보인다(다시 남기는 간격 30분 + 여유) */
export const USAGE_STALE_MS = 45 * 60_000

export type Sent = { at: number; ais: Usage[]; accounts?: AiAccount[] }

const AGENT = /^[a-z][a-z0-9-]{0,19}$/
const KINDS = ['session', 'weekly', 'model', 'monthly']
const CURRENCY = /^[A-Z]{3}$/
const SAFE = /^[^\s<>"'&\\]+$/

const num = (value: unknown, min = -Infinity, max = Infinity): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
const numOrNull = (value: unknown) => value === null || num(value, 0)

function limitOf(value: unknown): UsageLimit | null {
  if (!value || typeof value !== 'object') return null
  const { name, kind, window } = value as Record<string, unknown>
  if (typeof name !== 'string' || name.length === 0 || name.length > 24 || /[<>"'&\\]/.test(name)) return null
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return null
  if (window === null) return { name, kind: kind as UsageLimit['kind'], window: null }
  if (!window || typeof window !== 'object') return null
  const { used, resetsAt } = window as Record<string, unknown>
  if (!num(used, 0, 10_000) || !numOrNull(resetsAt)) return null
  return { name, kind: kind as UsageLimit['kind'], window: { used, resetsAt: resetsAt as number | null } }
}

/** 사용량의 숫자 부분(Usage와 AiAccount.usage가 같이 씀) */
function numbersOf(value: Record<string, unknown>): Pick<Usage, 'updatedAt' | 'failed' | 'limits' | 'extra'> | null {
  const { updatedAt, failed, limits, extra } = value
  if (!numOrNull(updatedAt) || typeof failed !== 'boolean') return null
  if (!Array.isArray(limits) || limits.length > 12) return null
  const parsed = limits.map(limitOf)
  if (parsed.some((one) => one === null)) return null
  let extraOut: Usage['extra'] = null
  if (extra !== null) {
    if (!extra || typeof extra !== 'object') return null
    const { spent, limit, currency } = extra as Record<string, unknown>
    if (!numOrNull(spent) || !numOrNull(limit) || typeof currency !== 'string' || !CURRENCY.test(currency)) return null
    extraOut = { spent: spent as number | null, limit: limit as number | null, currency }
  }
  return { updatedAt: updatedAt as number | null, failed, limits: parsed as UsageLimit[], extra: extraOut }
}

const safeText = (value: unknown, max: number): value is string | null =>
  value === null || (typeof value === 'string' && value.length > 0 && value.length <= max && SAFE.test(value))

function usageOf(value: unknown): Usage | null {
  if (!value || typeof value !== 'object') return null
  const { agent, account } = value as Record<string, unknown>
  if (typeof agent !== 'string' || !AGENT.test(agent)) return null
  const numbers = numbersOf(value as Record<string, unknown>)
  if (!numbers || !safeText(account, 254)) return null
  return { agent, ...numbers, account }
}

/** 0.9.16 계정 id(그 컴퓨터의 orca account select 값). 0.9.15는 보내지 않아 null */
const ACCOUNT_ID = /^(system|[A-Za-z0-9_-]{1,64})$/

/** 0.9.15 받은 계정 하나. id는 0.9.16부터 받는다(부탁 글에 그 컴퓨터의 id를 쓰려고) */
function accountOf(value: unknown): AiAccount | null {
  if (!value || typeof value !== 'object') return null
  const { agent, id = null, email, org, provider, workspace, plan, system, active, needsSignIn, usage } = value as Record<string, unknown>
  if (typeof agent !== 'string' || !AGENT.test(agent)) return null
  if (id !== null && (typeof id !== 'string' || !ACCOUNT_ID.test(id))) return null
  if (!safeText(email, 254) || !safeText(org, 80) || !safeText(provider, 80) || !safeText(workspace, 80)) return null
  // 작업 공간 이름은 빈칸을 쓸 수 있다(Personal (Pro) 등)
  if (plan !== null && (typeof plan !== 'string' || plan.length === 0 || plan.length > 40 || /[<>"'&\\]/.test(plan))) return null
  if (typeof system !== 'boolean' || typeof active !== 'boolean' || typeof needsSignIn !== 'boolean') return null
  const numbers = usage === null ? null : usage && typeof usage === 'object' ? numbersOf(usage as Record<string, unknown>) : null
  if (usage !== null && !numbers) return null
  return { agent, id, email, org, provider, workspace, plan, system, active, needsSignIn, usage: numbers }
}

/** 남길 숫자만 골라 담는다(받는 쪽 검사와 같은 모양). 사용률은 정수로 줄여 작은 흔들림에 줄이 늘지 않게 한다 */
function sendableNumbers(usage: Pick<Usage, 'updatedAt' | 'failed' | 'limits' | 'extra'>): Pick<Usage, 'updatedAt' | 'failed' | 'limits' | 'extra'> {
  return {
    updatedAt: usage.updatedAt,
    failed: usage.failed,
    limits: usage.limits.map(({ name, kind, window }) => ({ name, kind, window: window ? { used: Math.round(window.used), resetsAt: window.resetsAt } : null })),
    extra: usage.extra ? { spent: usage.extra.spent, limit: usage.extra.limit, currency: usage.extra.currency } : null
  }
}

function sendable(usage: Usage): Usage {
  return { agent: usage.agent, ...sendableNumbers(usage), account: usage.account }
}

/** 0.9.16 계정 id(select 값)도 담는다. 다른 컴퓨터가 이 컴퓨터 봇에게 보내는 부탁 글에 그대로 쓴다 */
function sendableAccount(one: AiAccount): AiAccount {
  const { agent, id, email, org, provider, workspace, plan, system, active, needsSignIn, usage } = one
  return { agent, id: id !== null && ACCOUNT_ID.test(id) ? id : null, email, org, provider, workspace, plan, system, active, needsSignIn, usage: usage && sendableNumbers(usage) }
}

export function usageLineOf(sent: Sent): string {
  return USAGE_TAG + JSON.stringify(sent.accounts ? { at: sent.at, ais: sent.ais, accounts: sent.accounts } : { at: sent.at, ais: sent.ais })
}

/** 길이 안에 드는 줄. 넘으면 쓰지 않는 계정의 사용량을 빼고, 그래도 넘으면 계정 목록을 뺀다(옛 판과 같은 줄). 다 넘으면 null */
function fittedLine(sent: Sent): string | null {
  const tries: Sent[] = [sent]
  if (sent.accounts) {
    tries.push({ ...sent, accounts: sent.accounts.map((one) => (one.active ? one : { ...one, usage: null })) })
    tries.push({ at: sent.at, ais: sent.ais })
  }
  for (const one of tries) {
    const line = usageLineOf(one)
    if (line.length <= MAX_LINE) return line
  }
  return null
}

/** 기록 한 줄을 검사해 꺼낸다. 형식이 틀리면 null */
export function parseUsageLine(line: unknown): Sent | null {
  if (typeof line !== 'string' || !line.startsWith(USAGE_TAG) || line.length > 8192) return null
  let value: unknown
  try {
    value = JSON.parse(line.slice(USAGE_TAG.length))
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { at, ais, accounts } = value as Record<string, unknown>
  if (!num(at, 1) || !Array.isArray(ais) || ais.length > 8) return null
  const parsed = ais.map(usageOf)
  if (parsed.some((one) => one === null)) return null
  const sent: Sent = { at, ais: parsed as Usage[] }
  // 계정 목록이 틀리면 그것만 버리고 옛 판처럼 ais만 쓴다
  if (Array.isArray(accounts) && accounts.length <= 24) {
    const list = accounts.map(accountOf)
    if (!list.some((one) => one === null)) sent.accounts = list as AiAccount[]
  }
  return sent
}

/** 기록 줄들({line})에서 마지막으로 맞는 사용량 줄 */
export function lastUsage(lines: unknown): Sent | null {
  if (!Array.isArray(lines)) return null
  let found: Sent | null = null
  for (const entry of lines) found = parseUsageLine((entry as { line?: unknown } | null)?.line) ?? found
  return found
}

/** 바뀌었는지 견줄 값. Orca가 값을 받은 시각만 바뀐 것은 바뀐 것으로 치지 않는다 */
const contentOf = ({ ais, accounts }: Pick<Sent, 'ais' | 'accounts'>) =>
  JSON.stringify([
    ais.map((one) => ({ ...one, updatedAt: null })),
    accounts?.map((one) => ({ ...one, usage: one.usage && { ...one.usage, updatedAt: null } })) ?? null
  ])

// ── 남기는 쪽 ─────────────────────────────────────────────

export function createUsagePublisher(deps: {
  read: () => Promise<UsageReport>
  /** 자기 플러그인 기록의 줄들. 읽지 못하면 throw */
  ownLines: () => Promise<string[]>
  log: (line: string) => void
  now: () => number
}) {
  let last: { content: string; at: number } | null = null
  return {
    /**
     * 남겼으면 true
     * @param full 자기 기록을 읽어 마지막으로 남긴 줄을 다시 맞춘다. 밀려났거나 Orca가 다시 켜져 비었으면 바로 다시 남기게 된다
     */
    async publish(full: boolean): Promise<boolean> {
      if (full) {
        try {
          const own = lastUsage((await deps.ownLines()).map((line) => ({ line })))
          last = own ? { content: contentOf(own), at: own.at } : null
        } catch {
          // 자기 기록을 읽지 못하면 이번 실행에서 남긴 것을 그대로 믿는다
        }
      }
      const report = await deps.read()
      // 한 번도 읽지 못했으면 남기지 않는다(받는 쪽은 모름으로 보임)
      if (report.ais.length === 0) return false
      const ais = report.ais.map(sendable)
      const accounts = report.accounts?.map(sendableAccount)
      const content = contentOf({ ais, accounts })
      const now = deps.now()
      if (last) {
        const since = now - last.at
        if (since < USAGE_MIN_MS) return false
        if (content === last.content && since < USAGE_BEAT_MS) return false
      }
      const line = fittedLine({ at: now, ais, accounts })
      if (!line) return false
      deps.log(line)
      last = { content, at: now }
      return true
    }
  }
}

// ── 읽는 쪽 ─────────────────────────────────────────────

/**
 * @param servers 연결된 서버(bot list의 server). name은 화면 이름을 정하고 on은 --environment에 넣는다
 * @param logs 그 서버의 자기 플러그인 기록. 읽지 못하면 throw
 * @param computerName 서버 이름을 보드의 컴퓨터 이름으로
 */
export function createRemoteUsage(deps: {
  servers: () => Promise<{ name: string; on: string }[]>
  logs: (environment: string) => Promise<unknown>
  computerName: (server: string) => string
  now: () => number
}) {
  /** 서버마다 마지막으로 받은 값. 잠깐 읽지 못하거나 줄이 밀려나도 지우지 않는다 */
  const kept = new Map<string, Sent>()
  return async function readRemoteUsage(): Promise<RemoteUsage[]> {
    const servers = await deps.servers().catch(() => [])
    return Promise.all(
      servers.map(async ({ name, on }): Promise<RemoteUsage> => {
        const computer = deps.computerName(name)
        let ok = true
        try {
          const found = lastUsage(((await deps.logs(on)) as { lines?: unknown } | null)?.lines)
          const before = kept.get(on)
          if (found && (!before || found.at >= before.at)) kept.set(on, found)
        } catch {
          ok = false
        }
        const got = kept.get(on)
        if (!got) return { computer, state: ok ? 'none' : 'offline', at: null, report: null }
        const stale = deps.now() - got.at > USAGE_STALE_MS
        const report: UsageReport = { failed: !ok || stale, ais: got.ais, ...(got.accounts ? { accounts: got.accounts } : {}) }
        return { computer, state: !ok ? 'offline' : stale ? 'stale' : 'ok', at: got.at, report }
      })
    )
  }
}

/**
 * 서버마다 자기 플러그인 기록을 한 번 읽어 그림과 사용량이 함께 쓴다. 읽었으면 okMs, 못 읽었으면 retryMs 동안 다시 묻지 않는다
 */
export function createLogCache(fetch: (environment: string) => Promise<unknown>, now: () => number, okMs: number, retryMs: number) {
  const seen = new Map<string, { at: number; ok: boolean; result: Promise<unknown> }>()
  return (environment: string): Promise<unknown> => {
    const known = seen.get(environment)
    if (known && now() - known.at < (known.ok ? okMs : retryMs)) return known.result
    const entry = { at: now(), ok: true, result: fetch(environment) }
    entry.result.catch(() => {
      entry.ok = false
    })
    seen.set(environment, entry)
    return entry.result
  }
}
