// 패널·대시보드 화면이 함께 쓰는 도구: 기다림에 끝 두기, 다시 그린 뒤 키보드 초점 돌려놓기, 실패 글
// @ts-check

import { tr } from './i18n.js'

export const READ_LIMIT = 60_000
/** 바꾸는 요청은 worker가 Orca 명령을 여러 번 부르므로 더 기다린다 */
export const WRITE = { timeoutMs: 120_000 }
export const WRITE_LIMIT = 125_000
export const UNREAD = tr`1분 안에 읽지 못했습니다. 다시 읽습니다`
export const TOO_LONG = tr`글이 너무 길어 Orca가 받지 않았습니다. 한 번에 한글로 약 2만 자까지 넘길 수 있으니 나누거나 줄여 주세요.`
export const UNSURE = tr`답이 오지 않아 끝났는지 확인하지 못했습니다. 이미 됐을 수 있으니 확인한 뒤 다시 해 주세요.`

/**
 * 워커가 한가해 내려가는 동안 보낸 요청은 끝나지 않을 수 있다. 화면이 「읽는 중」이나 「보내는 중」에 멈추지 않게 기다림에 끝을 둔다
 * @template T @param {Promise<T>} request @param {number} [ms] @param {string} [text] 끝내 답이 없을 때의 글 @returns {Promise<T>}
 */
export function limited(request, ms = READ_LIMIT, text = UNREAD) {
  return new Promise((resolve, reject) => {
    const stop = setTimeout(() => reject(new Error(text)), ms)
    request
      // Orca가 먼저 끊은 요청(code: timeout)도 같은 글로 알린다
      .then(resolve, (error) => reject(error?.code === 'timeout' ? new Error(text) : error))
      .finally(() => clearTimeout(stop))
  })
}

/** 바꾸는 요청. 답이 없으면 실패로 단정하지 않는다 @template T @param {Promise<T>} request */
export const settled = (request) => limited(request, WRITE_LIMIT, UNSURE)

/** 실패한 까닭. Orca는 약 64KB를 넘는 요청을 영어 글로 돌려보낸다 @param {unknown} error */
export function errorText(error) {
  const reason = error instanceof Error ? error.message : String(error)
  return /** @type {{ code?: string } | null} */ (error)?.code === 'too_large' || /too large|크기 제한을 초과/i.test(reason) ? TOO_LONG : reason
}

/** 실패 글. 끝났는지 모르는 것은 「못했습니다」로 단정하지 않는다 @param {string} what @param {unknown} error */
export function failText(what, error) {
  const reason = errorText(error)
  return /확인하지 못했습니다|couldn't confirm/i.test(reason) ? reason : `${what} (${reason})`
}

const FOCUSABLE = 'button, a[href], input, select, textarea, summary, [tabindex]'

/** @typedef {{ name: string, nth: number, at: number, caret: [number, number] | null }} Held */

/** 다시 그린 뒤에도 같은 것을 찾을 이름: 종류, 든 카드(data-id), 열쇠(data-focus)·설명·단추 글 @param {HTMLElement} node */
const nameOf = (node) =>
  [
    node.tagName,
    /** @type {HTMLElement | null} */ (node.closest('[data-id]'))?.dataset.id ?? '',
    node.dataset.focus ?? node.getAttribute('aria-label') ?? (node.tagName === 'BUTTON' ? node.textContent : '')
  ].join('\u0000')

/** 다시 그렸지만 일하는 중이라 눌 수 없어 초점을 받지 못한 자리. 다음에 그릴 때 돌려놓는다 @type {WeakMap<HTMLElement, Held>} */
const waiting = new WeakMap()

/**
 * 그리기 전에 부르고, 돌려준 함수를 그린 뒤 부르면 같은 자리에 초점과 커서를 돌려놓는다. 같은 것이 없으면 같은 순서의 것
 * @param {HTMLElement} root @returns {() => void}
 */
export function holdFocus(root) {
  const nodes = () => /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll(FOCUSABLE)))
  const active = /** @type {HTMLElement | null} */ (document.activeElement)
  /** @type {Held | undefined} */
  let held
  if (active && active !== root && root.contains(active)) {
    const all = nodes()
    const name = nameOf(active)
    const input = /** @type {HTMLInputElement} */ (active)
    held = {
      name,
      nth: all.filter((node) => nameOf(node) === name).indexOf(active),
      at: all.indexOf(active),
      caret: typeof input.selectionStart === 'number' ? [input.selectionStart, input.selectionEnd ?? input.selectionStart] : null
    }
  } else if (!active || active === document.body) held = waiting.get(root)
  waiting.delete(root)
  return () => {
    if (!held) return
    const { name, nth, at, caret } = held
    const all = nodes()
    const same = all.filter((node) => nameOf(node) === name)
    const target = same[nth] ?? same.at(-1) ?? all[Math.min(at, all.length - 1)]
    if (!target) return
    if (/** @type {HTMLButtonElement} */ (target).disabled) {
      waiting.set(root, held)
      return
    }
    target.focus({ preventScroll: true })
    if (caret && same.includes(target)) /** @type {HTMLInputElement} */ (target).setSelectionRange?.(...caret)
  }
}

/** 글을 적는 중인지. 이때 다시 그리면 초점과 조합 중이던 한글이 사라진다 @param {HTMLElement} root */
export function isTyping(root) {
  const active = /** @type {HTMLInputElement | null} */ (document.activeElement)
  return Boolean(active && root.contains(active) && (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && active.type !== 'checkbox')))
}

/** 목록에서 화살표로 옮길 자리 @param {string} key @param {number} at @param {number} count @returns {number | null} */
export function moveIn(key, at, count) {
  if (key === 'ArrowDown') return Math.min(at + 1, count - 1)
  if (key === 'ArrowUp') return Math.max(at - 1, 0)
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}
