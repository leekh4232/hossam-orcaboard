// Claude의 남은 사용량 글자. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// @ts-check
import { clock, duration, startOfDay } from './format.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageWindow} UsageWindow */
/** @typedef {'' | 'low' | 'critical'} Level */

const MINUTE = 60_000
/** Orca도 5분까지를 새 값으로 본다 */
const FRESH = 5 * MINUTE
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

/** @param {number} at @param {number} now */
function resetClock(at, now) {
  if (startOfDay(at) === startOfDay(now)) return clock(at)
  return `${WEEKDAYS[new Date(at).getDay()]}요일 ${clock(at)}`
}

/**
 * @param {UsageWindow | null} limit @param {number} now
 * @returns {{ left: string, detail: string, level: Level }}
 */
export function windowText(limit, now) {
  if (!limit) return { left: '-', detail: '값 없음', level: '' }
  const { used, resetsAt } = limit
  const reset = resetsAt === null ? '' : `${resetClock(resetsAt, now)}에 풀림`
  if (resetsAt !== null && resetsAt <= now) {
    return { left: '-', detail: `${reset}, 새 값 기다리는 중`, level: '' }
  }
  if (used >= 100) {
    const detail = ['사용 한도 도달', reset].filter(Boolean).join(', ')
    return { left: '0% 남음', detail, level: 'critical' }
  }
  const percent = Math.floor(100 - used)
  const level = percent <= 10 ? 'critical' : percent <= 20 ? 'low' : ''
  const word = { '': '', low: '적게 남음', critical: '거의 없음' }[level]
  return {
    left: percent < 1 ? '1% 미만 남음' : `${percent}% 남음`,
    detail: [word, reset].filter(Boolean).join(' · '),
    level
  }
}

/** @param {number} value @param {string} currency */
function money(value, currency) {
  return new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol'
  }).format(value)
}

/**
 * 값의 나이와, 두 제한 아래에 작게 적을 것.
 * @param {Usage} usage @param {number} now
 * @returns {{ age: string, more: { text: string, level: Level }[] }}
 */
export function usageNotes({ updatedAt, failed, fableWeekly, extra }, now) {
  const old = updatedAt !== null && (failed || now - updatedAt > FRESH)
  const age = old ? `${duration((now - updatedAt) / MINUTE)} 전 값` : ''
  const failure = !failed ? '' : old ? '새로 읽지 못함' : '읽지 못함'
  /** @type {{ text: string, level: Level }[]} */
  const more = []
  if (fableWeekly) {
    const { left, detail, level } = windowText(fableWeekly, now)
    // 여유가 있으면 풀리는 시각은 주간 칸과 같은 정보라 줄인다.
    const value = left === '-' ? detail : level ? `${left}(${detail})` : left
    more.push({ text: `Fable 주간 ${value}`, level })
  }
  if (extra) {
    const { spent, limit, currency } = extra
    const cap = limit === null ? '' : `한도 ${money(limit, currency)}`
    const used = spent === null ? '' : `${money(spent, currency)} 씀`
    const amount = [cap, used].filter(Boolean).join(' 중 ')
    more.push({ text: `추가 사용 켜짐${amount ? `: ${amount}` : ''}`, level: '' })
  }
  return { age: [failure, age].filter(Boolean).join(' · '), more }
}
