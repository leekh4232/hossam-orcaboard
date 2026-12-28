// 사용량과 워커 수 경고 계산
import { readsSystem } from '../accounts'
import { accountOf, sessionName } from '../usage'
import type { Meter, Usage } from './protocol'
import { limitName, tr } from '../../panel/i18n.js'

type Window = { usedPercent?: number | null; resetsAt?: number | null } | null | undefined
type Limits = Record<string, { session?: Window; weekly?: Window; monthly?: Window; status?: string } | null | undefined>
export type RawAccount = { rateLimits?: Limits | null } & Record<string, unknown>

export type UsageSettings = { warn5h: number; warnWeekly: number; workerLimit: number }

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }
/** 이 사무실이 쓰는 AI. 값이 없으면 「확인 불가」로 알림 */
const EXPECTED = ['claude', 'codex']

export function countLiveWorkers(workers: { liveness?: string; host?: string }[]): number {
  return workers.filter((w) => w.liveness === 'live' && (w.host ?? 'local') === 'local').length
}

function meter(agent: string, kind: Meter['kind'], window: string, raw: Window, limit: number, now: number): Meter | null {
  if (!raw || typeof raw.usedPercent !== 'number') return null
  const resetsAt = typeof raw.resetsAt === 'number' ? raw.resetsAt : null
  // 풀리는 시각이 지난 옛 값은 경고하지 않음
  const stale = resetsAt !== null && resetsAt < now
  return { agent, kind, window, usedPercent: raw.usedPercent, limit, resetsAt, warn: !stale && raw.usedPercent >= limit }
}

export function buildUsage(account: RawAccount, workers: number, settings: UsageSettings, now: number): Usage {
  const limits = account.rateLimits ?? {}
  const meters: Meter[] = []
  const missing: string[] = []
  for (const key of Object.keys(limits)) {
    const entry = limits[key]
    const name = NAMES[key] ?? key
    const found = [
      meter(name, 'session', limitName(sessionName(entry?.session)), entry?.session, settings.warn5h, now),
      meter(name, 'weekly', tr`주간`, entry?.weekly, settings.warnWeekly, now),
      meter(name, 'monthly', tr`월간`, entry?.monthly, settings.warnWeekly, now)
    ].filter((m): m is Meter => m !== null)
    if (found.length > 0) meters.push(...found)
    else if (EXPECTED.includes(key)) missing.push(name)
  }
  for (const key of EXPECTED) if (!(key in limits)) missing.push(NAMES[key])
  const warnings = meters
    .filter((m) => m.warn)
    .map((m) => tr`${m.agent} ${m.window} ${m.usedPercent}% (기준 ${m.limit}%)`)
  // 기준 0은 제한 없음(0.8.6): 워커 수 경고를 내지 않는다
  if (settings.workerLimit > 0 && workers > settings.workerLimit) warnings.push(tr`일하는 워커 ${workers}개 (기준 ${settings.workerLimit}개)`)
  // 0.9.0 사용량을 읽은 계정의 이메일(화면에만. org.json에는 쓰지 않음)
  const accounts = Object.keys(limits).flatMap((key) => {
    const email = meters.some((m) => m.agent === (NAMES[key] ?? key)) ? accountOf(account, key) : null
    return email ? [{ agent: NAMES[key] ?? key, email, system: readsSystem(account, key) }] : []
  })
  return { meters, missing, workers, workerLimit: settings.workerLimit, warnings, readAt: now, accounts }
}

/** 상태 표시줄 한 줄 */
export function statusText(
  usage: Usage | null,
  candidates: number,
  folders = 0
): { text: string; tone: 'neutral' | 'warning'; tooltip: string } {
  const parts: string[] = []
  if (usage && usage.warnings.length > 0) parts.push(tr`경고 ${usage.warnings.length}`)
  if (candidates > 0) parts.push(tr`미사용 ${candidates}`)
  if (folders > 0) parts.push(tr`새 폴더 ${folders}`)
  const text = parts.length > 0 ? tr`봇 관리 ${parts.join(' · ')}` : tr`봇 관리`
  const lines = [
    ...(usage?.meters.map((m) => `${m.agent} ${m.window} ${m.usedPercent}%`) ?? [tr`사용량 확인 불가`]),
    usage ? tr`일하는 워커 ${usage.workers}개` : '',
    candidates > 0 ? tr`미사용 프로젝트 후보 ${candidates}개` : '',
    folders > 0 ? tr`새 폴더 후보 ${folders}개` : '',
    ...(usage?.warnings.map((w) => tr`경고: ${w}`) ?? [])
  ].filter(Boolean)
  return { text, tone: usage && usage.warnings.length > 0 ? 'warning' : 'neutral', tooltip: lines.join('\n') }
}

/** 풀리는 시각이 이만큼 안에서 밀리면 같은 창으로 본다. 다시 읽을 때마다 시각이 조금씩 달라진다 */
const SAME_WINDOW_MS = 10 * 60_000

/** 알린 경고를 적는 이름. 0.9.54까지 적은 이름과 같아야 업데이트한 뒤 같은 경고를 다시 알리지 않는다 */
const ALERT_NAME: Record<Meter['kind'], string> = { session: '5시간', weekly: '주간', monthly: '월간' }

/** 알림을 보낼 새 경고. 같은 창(풀리는 시각)에서는 한 번만 */
export function newAlerts(usage: Usage, sent: Record<string, number>): { keys: Record<string, number>; messages: string[] } {
  const keys: Record<string, number> = {}
  const messages: string[] = []
  for (const m of usage.meters) {
    if (!m.warn) continue
    const key = `${m.agent}:${ALERT_NAME[m.kind]}`
    const mark = m.resetsAt ?? 0
    keys[key] = mark
    if (sent[key] === undefined || Math.abs(sent[key] - mark) > SAME_WINDOW_MS) messages.push(tr`${m.agent} ${m.window} 사용량 ${m.usedPercent}% (기준 ${m.limit}%)`)
  }
  if (usage.workerLimit > 0 && usage.workers > usage.workerLimit) {
    keys.workers = 1
    if (sent.workers !== 1) messages.push(tr`일하는 워커 ${usage.workers}개 (기준 ${usage.workerLimit}개)`)
  }
  return { keys, messages }
}
