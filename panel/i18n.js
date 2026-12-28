// @ts-check
// 0.9.56 화면·알림·봇에게 가는 글의 언어. 코드에는 한국어 원문을 쓰고, 영어는 en.js 한 곳에 원문을 열쇠로 모은다.
// 영어가 없는 글은 한국어 원문이 그대로 나온다. 패널·대시보드·worker가 함께 쓴다.
import { EN } from './en.js'

/** @typedef {'ko' | 'en'} Lang */

/** 화면에서는 문서의 lang(패널은 boot.js, 대시보드는 src/server.ts가 정함), worker에서는 src/language.ts가 정한다 @type {Lang} */
let lang = globalThis.document?.documentElement.lang === 'en' ? 'en' : 'ko'

export const langNow = () => lang
/** @param {Lang} next */
export function setLang(next) {
  lang = next
}

/** 날짜·숫자 표시에 쓰는 언어 */
export const locale = () => (lang === 'en' ? 'en-US' : 'ko-KR')

/** 영어 글의 {0}에 값을 넣는다. {0|bot|bots}는 값이 1이면 앞, 아니면 뒤의 말 @param {string} text @param {unknown[]} values */
const fill = (text, values) =>
  text.replace(/\{(\d+)(?:\|([^|{}]*)\|([^|{}]*))?\}/g, (_all, at, one, many) => (one === undefined ? String(values[at]) : String(values[at]) === '1' ? one : many))

/** 끼워 넣는 값이 있는 글. 열쇠는 값 자리를 {0}, {1}로 바꾼 원문이다 @param {TemplateStringsArray} strings @param {...unknown} values */
export function tr(strings, ...values) {
  const english = lang === 'en' ? EN[strings.reduce((key, part, at) => `${key}{${at - 1}}${part}`)] : undefined
  return english === undefined ? strings.reduce((text, part, at) => `${text}${values[at - 1]}${part}`) : fill(english, values)
}

/** 언어를 고르기 전에 만들어지는 이름표(worker의 상수). 읽을 때마다 지금 언어로 옮긴다 @template {Record<string, string>} T @param {T} table @param {string} [sense] @returns {T} */
export const words = (table, sense) =>
  /** @type {T} */ (Object.defineProperties({}, Object.fromEntries(Object.entries(table).map(([key, text]) => [key, { enumerable: true, get: () => say(text, sense) }]))))

/** 사용량 기간의 이름. 컴퓨터끼리 주고받는 기록에는 늘 한국어(「5시간」, 「주간」, 「Opus 주간」)로 들어 있다 @param {string} name */
export function limitName(name) {
  const hours = /^(\d+)시간$/.exec(name)?.[1]
  const model = /^(.+) 주간$/.exec(name)?.[1]
  return hours ? tr`${hours}시간` : model ? tr`${model} 주간` : say(name)
}

/**
 * 자료에 든 한국어 이름(역할, 상태 등)을 보일 때 쓴다. 자료의 값은 언어와 관계없이 한국어다.
 * 같은 한국어가 자리에 따라 다른 영어가 되면 sense를 준다. en.js의 열쇠는 「취소|상태」 모양이다
 * @param {string} text @param {string} [sense]
 */
export const say = (text, sense) => (lang === 'en' ? (EN[`${text}|${sense}`] ?? (Object.hasOwn(EN, text) ? EN[text] : text)) : text)

/** HTML에 적힌 글을 지금 언어로 바꾼다. 열쇠는 줄바꿈과 빈칸을 한 칸으로 줄인 글이다 */
export function translatePage() {
  if (lang === 'ko') return
  /** @param {string} text */
  const swap = (text) => text.replace(/\S[^]*\S|\S/, (inner) => say(inner.replace(/\s+/g, ' ')))
  const texts = document.createTreeWalker(document, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const node = /** @type {Text} */ (texts.currentNode)
    if (/[가-힣]/.test(node.data)) node.data = swap(node.data)
  }
  for (const name of ['placeholder', 'title', 'aria-label', 'alt'])
    for (const node of Array.from(document.querySelectorAll(`[${name}]`))) node.setAttribute(name, swap(node.getAttribute(name) ?? ''))
}
