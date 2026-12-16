// AI별 남은 사용량과 작업 카드의 AI 정보. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// 「남은 %」는 잔여율이고, 「사용량 많음·중간·적음」은 소진율(쓴 비율)로 매긴다. 둘을 글자로 구분해 적는다.
// @ts-check
import { clock, duration, startOfDay } from './format.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageWindow} UsageWindow */
/** @typedef {import('../src/protocol').UsageLimit} UsageLimit */
/** @typedef {import('../src/protocol').UsageReport} UsageReport */
/** @typedef {import('../src/protocol').Ai} Ai */
/** @typedef {import('../src/protocol').RemoteUsage} RemoteUsage */
/**
 * 고리 하나. percent는 남은 비율이고, 모르면 null이다.
 * @typedef {{ name: string, percent: number | null, value: string, word: string, detail: string, level: '' | 'low' | 'critical' }} Meter
 */

const MINUTE = 60_000
/** Orca도 5분까지를 새 값으로 본다 */
const FRESH = 5 * MINUTE
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

/** @param {number} at @param {number} now */
function resetClock(at, now) {
  if (startOfDay(at) === startOfDay(now)) return clock(at)
  return `${WEEKDAYS[new Date(at).getDay()]}요일 ${clock(at)}`
}

/** @param {string} name @param {string} detail @returns {Meter} */
function unknown(name, detail) {
  return { name, percent: null, value: '-', word: '', detail, level: '' }
}

/**
 * 0.9.3 남은 사용량이 적어 고리를 강조할 단계. 강조 조건은 이 함수 하나에만 둔다.
 * 「사용량이 적은 경우 강조」를 「남은 사용량이 적은 경우」로 읽었다. 뜻이 반대였으면 이 함수만 고친다.
 * 단계는 0.8까지의 고리 단계 그대로: 남은 20% 이하 low, 10% 이하 critical. 강조는 색이 아니라 굵기·테두리·글자 굵기로 한다(panel.css)
 * @param {number | null} percent 남은 비율(0~100). 모르면 null
 * @returns {'' | 'low' | 'critical'}
 */
export function emphasisOf(percent) {
  if (percent === null) return ''
  return percent <= 10 ? 'critical' : percent <= 20 ? 'low' : ''
}

/** @param {string} name @param {number} used @param {string} detail @returns {Meter} */
function known(name, used, detail) {
  const left = Math.max(0, 100 - used)
  const percent = Math.floor(left)
  const level = emphasisOf(percent)
  const word = { '': '', low: '적게 남음', critical: '거의 없음' }[level]
  return { name, percent, value: left > 0 && left < 1 ? '<1%' : `${percent}%`, word, detail, level }
}

/**
 * 쓴 비율로 매긴 사용량. 50% 미만 적음, 80% 미만 중간, 그 이상 많음
 * @param {number | null} used @returns {'적음' | '중간' | '많음' | '확인 불가'}
 */
export function grade(used) {
  if (used === null) return '확인 불가'
  return used < 50 ? '적음' : used < 80 ? '중간' : '많음'
}

/** 「사용량 많음(95% 사용)」 @param {number} used */
function usedText(used) {
  return `사용량 ${grade(used)}(${Math.round(used)}% 사용)`
}

/** 계정 공용 수치인지, 그 모델만의 수치인지 @param {UsageLimit} limit */
function scopeText({ kind, name }) {
  return kind === 'model' ? `${name.replace(/ 주간$/, '')} 모델만` : '계정 기준'
}

/** @param {UsageLimit} limit @param {number} now @returns {Meter} */
function limitMeter(limit, now) {
  const { name, window } = limit
  const scope = scopeText(limit)
  if (!window) return unknown(name, scope)
  const { used, resetsAt } = window
  const reset = resetsAt === null ? '' : `${resetClock(resetsAt, now)}에 풀림`
  if (resetsAt !== null && resetsAt <= now) return unknown(name, `${reset}, 새 값 기다리는 중`)
  const detail = [used < 100 ? '' : '사용 한도 도달', reset, scope].filter(Boolean).join(', ')
  return { ...known(name, used, detail), word: usedText(used) }
}

/** @param {number} value @param {string} currency */
function money(value, currency) {
  return new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    ...(Number.isInteger(value) ? { minimumFractionDigits: 0 } : {})
  }).format(value)
}

/** @param {NonNullable<Usage['extra']>} extra @returns {Meter} */
function extraMeter({ spent, limit, currency }) {
  const name = '추가 사용'
  const used = spent === null ? '' : `${money(spent, currency)} 씀`
  if (limit === null) return unknown(name, used || '켜짐')
  if (spent === null) return unknown(name, `한도 ${money(limit, currency)}`)
  const share = limit > 0 ? (spent / limit) * 100 : 100
  const meter = known(name, share, `${money(limit, currency)} 중 ${used}`)
  return share < 100 ? meter : { ...meter, word: '한도 도달' }
}

/**
 * 값을 읽은 기간만 고리로 그린다. Orca가 값을 주지 않은 기간(예: 5시간 한도가 없는 요금제)과 금액을 모르는 추가 사용은 뺀다
 * @param {Usage} usage @param {number} now @returns {Meter[]}
 */
export function meters({ limits, extra }, now) {
  const read = limits.filter(({ window }) => window !== null)
  const spend = extra && (extra.spent !== null || extra.limit !== null) ? [extraMeter(extra)] : []
  return [...read.map((limit) => limitMeter(limit, now)), ...spend]
}

const NAMES = /** @type {Record<string, string>} */ ({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' })

/** 화면에 적을 AI 이름 @param {string} agent */
export function aiName(agent) {
  return NAMES[agent] ?? agent
}

/**
 * 사용량을 보일 AI들. 읽은 값이 하나라도 있는 AI만 넣고, 값을 읽지 못한 AI는 묶음째 뺀다
 * @param {UsageReport} report @param {number} now
 * @returns {{ name: string, usage: Usage, meters: Meter[] }[]}
 */
export function usageGroups(report, now) {
  return report.ais
    .map((usage) => ({ name: aiName(usage.agent), usage, meters: meters(usage, now) }))
    .filter((group) => group.meters.length > 0)
}

const EFFORTS = /** @type {Record<string, string>} */ ({
  low: '낮음', medium: '중간', high: '높음', xhigh: '매우 높음', max: '최대'
})

/**
 * 작업 카드 아래에 적을 AI 정보. 한 줄에 AI 하나, 다음 줄은 그 AI의 단기 사용량이다.
 * 알 수 없는 값은 자리 채움 글 없이 뺀다(0.8.2). 일하는 워커가 없거나 아는 값이 없으면 빈 목록.
 * 다른 컴퓨터의 작업에는 이 컴퓨터의 사용량을 붙이지 않는다. 그 컴퓨터에서 받은 지금 값이 있으면 그것을 붙인다(0.9.2).
 * @param {Ai} ai @param {UsageReport | null} report @param {number} now
 * @param {Map<string, RemoteUsage>} [remotes] 컴퓨터 이름별로 받은 사용량
 * @returns {string[]}
 */
export function aiLines({ computer, runners }, report, now, remotes) {
  const remote = computer ? remotes?.get(computer) : undefined
  const source = computer ? (remote?.state === 'ok' ? remote.report : null) : report
  return runners.flatMap(({ agent, model, effort, configured }) => {
    const parts = [agent ? `[${aiName(agent)}]` : '', [model, effort ? (EFFORTS[effort] ?? effort) : null].filter(Boolean).join(' / ')].filter(Boolean)
    if (!parts.length) return []
    const usage = usageLine(agent, source, now)
    return [`${parts.join(' ')}${configured ? ' (설정값)' : ''}`, ...(usage ? [usage] : [])]
  })
}

/** 그 AI의 단기 사용량. 읽지 못했으면 null @param {string | null} agent @param {UsageReport | null} report @param {number} now */
function usageLine(agent, report, now) {
  const usage = report?.ais.find((one) => one.agent === agent)
  const session = usage?.limits.find(({ kind }) => kind === 'session')
  if (!usage || !session?.window) return null
  const meter = limitMeter(session, now)
  if (meter.percent === null) return null
  const age = ageText(usage, now)
  return `${session.name} 남은 ${meter.value} · ${meter.word} · 계정 기준${age ? ` · ${age}` : ''}`
}

/** 지금 값이 아니면 언제 값인지 @param {Pick<Usage, 'updatedAt' | 'failed'>} usage @param {number} now */
export function ageText({ updatedAt, failed }, now) {
  if (updatedAt === null) return failed ? '읽지 못함' : ''
  if (!failed && now - updatedAt <= FRESH) return ''
  const age = `${duration((now - updatedAt) / MINUTE)} 전 값`
  return failed ? `새로 읽지 못함 · ${age}` : age
}

// ── 0.9.3 AI 종류와 계정별로 합친 사용량 칸 ──

/** AI 종류별 색 계열(색상환 각도). 모르는 AI는 이름으로 정한다 */
const AGENT_HUES = /** @type {Record<string, number>} */ ({ claude: 24, codex: 160, gemini: 215 })
/** 같은 AI 안에서 계정을 나누는 색상 옮김과 밝기 단계. 계정 글자로 고르므로 순서·시각과 상관없이 늘 같다 */
const HUE_SHIFTS = [0, 14, -14, 28, -28]
const TONES = [0, 1, 2]

/** 문자열의 고정 해시(FNV-1a) @param {string} text */
function hash(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/**
 * 칸의 색. AI 종류가 같으면 같은 계열이고 계정(모르면 받은 컴퓨터)에 따라 그 안에서 달라진다.
 * 밝은 화면과 어두운 화면 값을 함께 준다
 * @param {string} agent @param {string} who 계정, 모르면 받은 곳
 * @returns {{ light: string, dark: string }}
 */
export function groupColor(agent, who) {
  const base = AGENT_HUES[agent] ?? hash(agent) % 360
  const h = hash(who)
  const hue = (base + HUE_SHIFTS[h % HUE_SHIFTS.length] + 360) % 360
  const tone = TONES[Math.floor(h / HUE_SHIFTS.length) % TONES.length]
  return {
    light: `hsl(${hue} 70% ${34 + tone * 8}%)`,
    dark: `hsl(${hue} 75% ${58 + tone * 9}%)`
  }
}

/**
 * 화면에 그릴 칸 하나
 * @typedef {{ key: string, name: string, account: string | null, from: string | null, usage: Usage, meters: Meter[], note: string, old: boolean, color: { light: string, dark: string } }} UsageCard
 */

const AGENT_ORDER = ['claude', 'codex', 'gemini']

/**
 * 이 컴퓨터와 연결된 컴퓨터의 사용량을 AI 종류 + 계정으로 합친다(0.9.3). 컴퓨터별로 나누지 않는다.
 * - 같은 AI·계정은 어느 컴퓨터에서 받았든 한 칸이고, Orca가 값을 받은 시각이 가장 새로운 것을 쓴다(같으면 이 컴퓨터)
 * - 계정을 모르는 값은 합치지 않고, 계정 자리에 받은 컴퓨터를 적는다
 * - 다른 컴퓨터에서 받은 값이 낡았거나 그 컴퓨터가 끊겼으면 그 칸에만 언제 값인지 적는다
 * - 받은 값이 없는 컴퓨터는 칸을 만들지 않고 missing으로 알린다
 * @param {UsageReport | null} local @param {RemoteUsage[]} remotes @param {number} now
 * @returns {{ cards: UsageCard[], missing: string[] }}
 */
export function mergeUsage(local, remotes, now) {
  /** @type {{ usage: Usage, from: string | null, remote: RemoteUsage | null }[]} */
  const all = (local?.ais ?? []).map((usage) => ({ usage, from: null, remote: null }))
  const missing = []
  for (const remote of remotes) {
    if (!remote.report) {
      missing.push(remote.computer)
      continue
    }
    for (const usage of remote.report.ais) all.push({ usage, from: remote.computer, remote })
  }
  /** 값의 시각. Orca가 값을 받은 시각, 없으면 그 컴퓨터에서 받은 시각 @param {(typeof all)[number]} one */
  const timeOf = ({ usage, remote }) => usage.updatedAt ?? remote?.at ?? -Infinity
  /** @type {Map<string, (typeof all)[number]>} */
  const best = new Map()
  for (const one of all) {
    const key = one.usage.account ? `${one.usage.agent}\u0000${one.usage.account}` : `${one.usage.agent}\u0001${one.from ?? ''}`
    const before = best.get(key)
    if (!before || timeOf(one) > timeOf(before)) best.set(key, one)
  }
  /** @type {UsageCard[]} */
  const cards = []
  for (const [key, { usage, from, remote }] of best) {
    const list = meters(usage, now)
    if (!list.length) continue
    const old = remote !== null && remote.state !== 'ok'
    const age = ageText(usage, now)
    const note = old ? remoteNote(remote, now) : age
    cards.push({
      key,
      name: aiName(usage.agent),
      account: usage.account,
      from: usage.account ? null : from ?? '이 컴퓨터',
      usage,
      meters: list,
      note,
      old: old || age !== '',
      color: groupColor(usage.agent, usage.account ?? `@${from ?? ''}`)
    })
  }
  const rank = (/** @type {string} */ agent) => {
    const i = AGENT_ORDER.indexOf(agent)
    return i < 0 ? AGENT_ORDER.length : i
  }
  cards.sort(
    (a, b) =>
      rank(a.usage.agent) - rank(b.usage.agent) ||
      a.usage.agent.localeCompare(b.usage.agent) ||
      // 계정을 아는 칸 먼저, 모르는 칸(받은 컴퓨터)은 뒤에
      Number(a.account === null) - Number(b.account === null) ||
      (a.account ?? a.from ?? '').localeCompare(b.account ?? b.from ?? '')
  )
  return { cards, missing }
}

/**
 * 다른 컴퓨터 사용량 칸의 머리 옆 글(0.9.2). 받은 값이 없거나 낡았으면 지어내지 않고 그렇다고 적는다
 * @param {RemoteUsage} remote @param {number} now @returns {string}
 */
export function remoteNote({ state, at }, now) {
  const got = at === null ? '' : `${duration((now - at) / MINUTE)} 전 값`
  if (state === 'ok') return got
  if (state === 'stale') return `${got} · 지금 값 모름`
  if (state === 'offline') return at === null ? '연결 안 됨' : `연결 안 됨 · ${got}`
  return '받은 사용량 없음'
}
