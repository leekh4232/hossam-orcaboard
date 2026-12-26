// 0.9.40 계정마다 마지막으로 받은 사용량.
// Orca 1.4.319의 `account list`는 쓰지 않는 Claude 계정을 새로 읽지 않고, 전에 읽은 값도 Orca를 다시 켜면 비운다.
// 그래서 받은 숫자·풀리는 시각·읽은 시각을 플러그인 저장소에 두고, Orca가 값을 주지 않을 때만 읽은 시각과 함께 돌려준다.
// 화면은 읽은 시각(updatedAt)으로 「3시간 전 값」이라 적으므로 지금 값처럼 보이지 않는다.
// 열쇠는 `${AI}:${계정 id}`다. 이메일과 토큰은 저장하지 않는다
import type { AiAccount, UsageLimit } from './protocol'

export const USAGE_MEMORY_KEY = 'accountUsage'
/** 숫자는 그대로이고 읽은 시각만 바뀌었으면 이 간격마다 저장한다 */
const SAVE_MS = 5 * 60_000
const DAY = 24 * 60 * 60_000
/** 풀리는 시각을 모르는 기간은 그 길이가 지나면 이미 풀린 것으로 본다 */
const LENGTH: Record<UsageLimit['kind'], number> = { session: 5 * 60 * 60_000, weekly: 7 * DAY, model: 7 * DAY, monthly: 31 * DAY }

type Numbers = NonNullable<AiAccount['usage']>
/** owner는 그 값을 읽은 원본 계정 id. 같은 자리(시스템 기본 등)에 다른 계정으로 로그인하면 옛 값을 쓰지 않는다 */
type Kept = Pick<Numbers, 'limits' | 'extra'> & { at: number; owner: string | null }
type Memory = Record<string, Kept>

export type UsageMemory = {
  /** 받은 값은 기억하고 빠진 값은 채운다. agents는 계정 목록을 온전히 읽은 AI로, 목록에 없는 계정의 값을 지운다 */
  fill(accounts: AiAccount[], agents: string[]): Promise<AiAccount[]>
}

const ownerOf = ({ org, provider }: AiAccount) => org ?? provider
const hasNumbers = (usage: AiAccount['usage']): usage is Numbers => usage !== null && usage.limits.some(({ window }) => window !== null)

function parse(value: unknown): Memory {
  const memory: Memory = {}
  if (!value || typeof value !== 'object') return memory
  for (const [key, one] of Object.entries(value as Record<string, Partial<Kept> | null>)) {
    if (one && typeof one.at === 'number' && Array.isArray(one.limits)) memory[key] = { at: one.at, owner: one.owner ?? null, limits: one.limits, extra: one.extra ?? null }
  }
  return memory
}

export function createUsageMemory(storage: { get(key: string): Promise<unknown>; set(key: string, value: Memory): Promise<unknown> }, now: () => number): UsageMemory {
  let loading: Promise<Memory> | null = null
  let savedAt = 0
  return {
    async fill(accounts, agents) {
      loading ??= storage.get(USAGE_MEMORY_KEY).then(parse)
      let memory: Memory
      try {
        memory = await loading
      } catch {
        // 읽기 실패를 빈 기억으로 보면 저장해 둔 값을 덮어쓴다. 이번에는 채우지 않고 다음에 다시 읽는다
        loading = null
        return accounts
      }
      const content = () => JSON.stringify(Object.entries(memory).map(([key, one]) => [key, { ...one, at: 0 }]))
      const before = content()
      const known = new Set(accounts.map(({ agent, id }) => `${agent}:${id}`))
      for (const key of Object.keys(memory)) if (agents.includes(key.split(':')[0]) && !known.has(key)) delete memory[key]
      const filled = accounts.map((account) => {
        const { usage } = account
        const failed = usage?.failed ?? false
        const key = `${account.agent}:${account.id}`
        if (hasNumbers(usage)) {
          if (!usage.failed) memory[key] = { at: usage.updatedAt ?? now(), owner: ownerOf(account), limits: usage.limits, extra: usage.extra }
          return account
        }
        const kept = memory[key]
        if (!kept || kept.owner !== ownerOf(account)) return account
        const age = now() - kept.at
        const limits = kept.limits.map((limit) => (limit.window?.resetsAt === null && age > LENGTH[limit.kind] ? { ...limit, window: null } : limit))
        return { ...account, usage: { updatedAt: kept.at, failed, limits, extra: kept.extra } }
      })
      if (content() !== before || now() - savedAt >= SAVE_MS) {
        savedAt = now()
        await storage.set(USAGE_MEMORY_KEY, memory).catch(() => undefined)
      }
      return filled
    }
  }
}
