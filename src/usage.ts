// AI별 남은 사용량. Orca가 이미 받아 둔 값만 읽고, 자격 증명이나 각 회사의 API는 쓰지 않는다.
// 명령 출력과 오류 글에는 계정 정보가 섞일 수 있어 여기서 고른 숫자만 화면으로 보낸다.
import type { RunOrca } from './cli'
import type { Usage, UsageLimit, UsageReport, UsageWindow } from './protocol'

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
function sessionName(value: unknown): string {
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

/** 이 컴퓨터에서 쓰지 않는 AI면 null */
function usageOf(agent: string, value: unknown): Usage | null {
  const ai = fields(value)
  const failed = ai.status === 'error'
  if (!failed && ai.status !== 'ok') return null
  if (NOT_USED.includes(String(fields(ai.usageMetadata).failureKind))) return null
  return {
    agent,
    updatedAt: numberOf(ai.updatedAt),
    failed,
    limits: limitsOf(ai),
    extra: extraOf(ai.extraUsage)
  }
}

function reportOf(answer: unknown): UsageReport {
  const ais = Object.entries(fields(fields(answer).rateLimits)).flatMap(
    ([agent, value]) => usageOf(agent, value) ?? []
  )
  return { failed: false, ais }
}

export function createUsageReader(runOrca: RunOrca) {
  let last: UsageReport = { failed: true, ais: [] }
  return async function readUsage(signal?: AbortSignal): Promise<UsageReport> {
    try {
      // --agent를 붙이면 rateLimits가 빠진다.
      last = reportOf(await runOrca(['account', 'list'], signal))
      return last
    } catch {
      return { failed: true, ais: last.ais.map((ai) => ({ ...ai, failed: true })) }
    }
  }
}
