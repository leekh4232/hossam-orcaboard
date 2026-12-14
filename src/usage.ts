// Claude의 남은 사용량. Orca가 이미 받아 둔 값만 읽고, 자격 증명이나 Anthropic API는 쓰지 않는다.
// 명령 출력과 오류 글에는 계정 정보가 섞일 수 있어 여기서 고른 숫자만 화면으로 보낸다.
import type { RunOrca } from './cli'
import type { Usage, UsageWindow } from './protocol'

type Fields = Record<string, unknown>

const MINUTE = 60_000
/** 오류여도 고장이 아니라 이 컴퓨터에서 Claude 구독을 쓰지 않는다는 뜻인 것 */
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

function extraOf(value: unknown): Usage['extra'] {
  const { enabled, spent, spendLimit, currencyCode } = fields(value)
  if (enabled !== true) return null
  const currency = /^[A-Z]{3}$/.test(String(currencyCode)) ? String(currencyCode) : 'USD'
  return { spent: numberOf(spent), limit: numberOf(spendLimit), currency }
}

/** Claude를 쓰지 않는 컴퓨터면 null */
function usageOf(answer: unknown): Usage | null {
  const claude = fields(fields(fields(answer).rateLimits).claude)
  const failed = claude.status === 'error'
  if (!failed && claude.status !== 'ok') return null
  if (NOT_USED.includes(String(fields(claude.usageMetadata).failureKind))) return null
  return {
    updatedAt: numberOf(claude.updatedAt),
    failed,
    session: windowOf(claude.session),
    weekly: windowOf(claude.weekly),
    fableWeekly: windowOf(claude.fableWeekly),
    extra: extraOf(claude.extraUsage)
  }
}

export function createUsageReader(runOrca: RunOrca) {
  let last: Usage | null = {
    updatedAt: null,
    failed: true,
    session: null,
    weekly: null,
    fableWeekly: null,
    extra: null
  }
  return async function readUsage(signal?: AbortSignal): Promise<Usage | null> {
    try {
      // --agent claude를 붙이면 rateLimits가 빠진다.
      last = usageOf(await runOrca(['account', 'list'], signal))
      return last
    } catch {
      return last && { ...last, failed: true }
    }
  }
}
