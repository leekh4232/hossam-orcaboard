// Claude의 남은 사용량. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// @ts-check
import { clock, duration, startOfDay } from './format.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageWindow} UsageWindow */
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

/** @param {string} name @param {UsageWindow | null} limit @param {number} now @returns {Meter} */
function windowMeter(name, limit, now) {
  if (!limit) return unknown(name, '값 없음')
  const { used, resetsAt } = limit
  const reset = resetsAt === null ? '' : `${resetClock(resetsAt, now)}에 풀림`
  if (resetsAt !== null && resetsAt <= now) return unknown(name, `${reset}, 새 값 기다리는 중`)
  if (used < 100) return known(name, used, reset)
  const detail = ['사용 한도 도달', reset].filter(Boolean).join(', ')
  return { ...known(name, used, detail), word: '' }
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
export function meters({ session, weekly, fableWeekly, extra }, now) {
  return [
    ...(session || weekly
      ? [windowMeter('5시간', session, now), windowMeter('주간', weekly, now)]
      : []),
    ...(fableWeekly ? [windowMeter('Fable 주간', fableWeekly, now)] : []),
    ...(extra ? [extraMeter(extra)] : [])
  ]
}

/** 지금 값이 아니면 언제 값인지 @param {Usage} usage @param {number} now */
export function ageText({ updatedAt, failed }, now) {
  if (updatedAt === null) return failed ? '읽지 못함' : ''
  if (!failed && now - updatedAt <= FRESH) return ''
  const age = `${duration((now - updatedAt) / MINUTE)} 전 값`
  return failed ? `새로 읽지 못함 · ${age}` : age
}
