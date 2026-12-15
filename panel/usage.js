// AI별 남은 사용량과 작업 카드의 AI 정보. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// 「남은 %」는 잔여율이고, 「사용량 많음·중간·적음」은 소진율(쓴 비율)로 매긴다. 둘을 글자로 구분해 적는다.
// @ts-check
import { clock, duration, startOfDay } from './format.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageWindow} UsageWindow */
/** @typedef {import('../src/protocol').UsageLimit} UsageLimit */
/** @typedef {import('../src/protocol').UsageReport} UsageReport */
/** @typedef {import('../src/protocol').Ai} Ai */
/** @typedef {import('../src/protocol').Board} Board */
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

/** @param {string} name @param {number} used @param {string} detail @returns {Meter} */
function known(name, used, detail) {
  const left = Math.max(0, 100 - used)
  const percent = Math.floor(left)
  const level = percent <= 10 ? 'critical' : percent <= 20 ? 'low' : ''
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

/** @param {Usage} usage @param {number} now @returns {Meter[]} */
export function meters({ limits, extra }, now) {
  return [...limits.map((limit) => limitMeter(limit, now)), ...(extra ? [extraMeter(extra)] : [])]
}

const NAMES = /** @type {Record<string, string>} */ ({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' })

/** 화면에 적을 AI 이름 @param {string} agent */
export function aiName(agent) {
  return NAMES[agent] ?? agent
}

/**
 * 사용량을 보일 AI들. 값이 있는 AI에 더해, 이 컴퓨터에서 일하는데 값이 없는 AI는 지어내지 않고 빈 묶음으로 둔다
 * @param {UsageReport} report @param {Board | null} board
 * @returns {{ name: string, usage: Usage | null }[]}
 */
export function usageGroups(report, board) {
  /** @type {{ name: string, usage: Usage | null }[]} */
  const groups = report.ais.map((usage) => ({ name: aiName(usage.agent), usage }))
  const working = [...(board?.open ?? []), ...(board?.workingChats ?? [])]
    .filter(({ ai }) => ai.computer === null)
    .flatMap(({ ai }) => ai.runners.map(({ agent }) => agent))
  for (const agent of new Set(working)) {
    if (agent && !report.ais.some((usage) => usage.agent === agent)) {
      groups.push({ name: aiName(agent), usage: null })
    }
  }
  return groups
}

const EFFORTS = /** @type {Record<string, string>} */ ({
  low: '낮음', medium: '중간', high: '높음', xhigh: '매우 높음', max: '최대'
})

/**
 * 작업 카드 아래에 적을 AI 정보. 한 줄에 AI 하나, 마지막 줄은 그 AI의 단기 사용량이다.
 * 다른 컴퓨터의 작업에는 이 컴퓨터의 사용량을 붙이지 않는다.
 * @param {Ai} ai @param {UsageReport | null} report @param {number} now @returns {string[]}
 */
export function aiLines({ computer, runners, unread }, report, now) {
  if (!runners.length) return [unread ? 'AI 확인 불가(워커를 읽지 못함)' : 'AI 확인 불가(일하는 워커 없음)']
  return runners.flatMap(({ agent, model, effort, configured }) => {
    const known = (/** @type {string | null} */ value) => value ?? '확인 불가'
    const setting = configured ? ' (설정값)' : ''
    const who = `AI ${agent ? aiName(agent) : '확인 불가'} · 모델 ${known(model)} · 추론 강도 ${effort ? (EFFORTS[effort] ?? effort) : '확인 불가'}${setting}`
    return [who, usageLine(agent, computer, report, now)]
  })
}

/** @param {string | null} agent @param {string | null} computer @param {UsageReport | null} report @param {number} now */
function usageLine(agent, computer, report, now) {
  if (computer) return `사용량 확인 불가(${computer} 컴퓨터의 값을 읽지 못함)`
  const usage = report?.ais.find((one) => one.agent === agent)
  const session = usage?.limits.find(({ kind }) => kind === 'session')
  if (!usage || !session?.window) return '사용량 확인 불가'
  const meter = limitMeter(session, now)
  if (meter.percent === null) return `${session.name} 사용량 확인 불가(${meter.detail})`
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
