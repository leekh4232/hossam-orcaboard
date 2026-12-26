// @ts-check
import { assert, test } from 'orca/testing'
import { startAppBar } from './appbar.js'
import { whereText } from './feedback-text.js'
import { errorText, failText, holdFocus, isTyping, limited, moveIn, TOO_LONG, UNSURE } from './screen.js'

/** 끝나지 않는 요청 @returns {Promise<any>} */
const never = () => new Promise(() => {})

/**
 * 초점을 볼 수 있는 가장 작은 가짜 문서. 상자 하나에 단추·입력 칸을 놓는다
 * @param {(box: any, make: (tag: string, more?: Record<string, any>) => any, doc: any) => void | Promise<void>} run
 */
async function withPage(run) {
  /** @type {any} */
  const doc = { body: { tagName: 'BODY' } }
  doc.activeElement = doc.body
  /** @returns {any} */
  const make = (/** @type {string} */ tag, /** @type {Record<string, any>} */ more = {}) => ({
    tagName: tag.toUpperCase(),
    dataset: {},
    textContent: '',
    disabled: false,
    closest: () => null,
    getAttribute: () => null,
    focus() {
      doc.activeElement = this
    },
    setSelectionRange(/** @type {number} */ from, /** @type {number} */ to) {
      this.selectionStart = from
      this.selectionEnd = to
    },
    ...more
  })
  /** @type {any} */
  const box = {
    nodes: [],
    querySelectorAll: () => box.nodes,
    contains: (/** @type {any} */ node) => box.nodes.includes(node)
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true })
  try {
    await run(box, make, doc)
  } finally {
    if (before) Object.defineProperty(globalThis, 'document', before)
    else Reflect.deleteProperty(globalThis, 'document')
  }
}

test('답이 오지 않는 요청은 제한 시간 뒤 끝내고, 온 답과 오류는 그대로 준다', async () => {
  await assert.rejects(limited(never(), 5, UNSURE), /끝났는지 확인하지 못했습니다/)
  assert.equal(await limited(Promise.resolve(3), 5), 3)
  await assert.rejects(limited(Promise.reject(new Error('막힘')), 5), /막힘/)
  // Orca가 먼저 끊은 요청도 영어 원문을 내지 않는다
  await assert.rejects(limited(Promise.reject(Object.assign(new Error('request timed out'), { code: 'timeout' })), 5, UNSURE), /확인하지 못했습니다/)
})

test('끝났는지 모르는 요청은 「못했습니다」로 단정하지 않는다', () => {
  assert.equal(failText('저장하지 못했습니다.', new Error(UNSURE)), UNSURE)
  assert.equal(failText('저장하지 못했습니다.', new Error('막힘')), '저장하지 못했습니다. (막힘)')
})

test('다시 그려도 누르던 단추와 적던 칸의 초점·커서가 남는다', () =>
  withPage((box, make, doc) => {
    const draw = (/** @type {boolean} */ busy = false) => {
      box.nodes = [make('button', { textContent: '열기' }), make('button', { textContent: '저장', disabled: busy }), make('input', { dataset: { focus: 'name' }, type: 'text', selectionStart: 0, selectionEnd: 0 })]
    }
    draw()
    box.nodes[2].focus()
    box.nodes[2].setSelectionRange(2, 4)
    let restore = holdFocus(box)
    draw()
    restore()
    assert.equal(doc.activeElement, box.nodes[2])
    assert.deepEqual([box.nodes[2].selectionStart, box.nodes[2].selectionEnd], [2, 4])
    // 저장을 누르면 단추가 잠깐 흐려진다. 다시 누를 수 있게 되면 초점이 돌아온다
    box.nodes[1].focus()
    restore = holdFocus(box)
    draw(true)
    doc.activeElement = doc.body
    restore()
    assert.equal(doc.activeElement, doc.body)
    restore = holdFocus(box)
    draw()
    restore()
    assert.equal(doc.activeElement, box.nodes[1])
  }))

test('상자 밖에 있는 초점은 다시 그려도 가져오지 않는다', () =>
  withPage((box, make, doc) => {
    const outside = make('input')
    box.nodes = [make('button', { textContent: '열기' })]
    outside.focus()
    const restore = holdFocus(box)
    box.nodes = [make('button', { textContent: '열기' })]
    restore()
    assert.equal(doc.activeElement, outside)
  }))

test('글을 적는 칸에 초점이 있을 때만 적는 중으로 본다', () =>
  withPage((box, make) => {
    box.nodes = [make('textarea'), make('input', { type: 'checkbox' }), make('button'), make('input', { type: 'text' })]
    assert.deepEqual(
      box.nodes.map((/** @type {any} */ node) => (node.focus(), isTyping(box))),
      [true, false, false, true]
    )
  }))

test('목록은 화살표·Home·End로 옮기고 끝을 넘지 않는다', () => {
  assert.deepEqual([moveIn('ArrowDown', 0, 3), moveIn('ArrowDown', 2, 3), moveIn('ArrowUp', 0, 3), moveIn('Home', 2, 3), moveIn('End', 0, 3), moveIn('a', 1, 3)], [1, 2, 0, 0, 2, null])
})

test('이름과 버전을 읽지 못하면 빈 줄로 두지 않고 까닭을 보인다', async () => {
  await withPage(async (box, make, doc) => {
    /** @type {any[]} */
    let shown = []
    Object.assign(box, { ownerDocument: { ...doc, createElement: (/** @type {string} */ tag) => make(tag) }, replaceChildren: (/** @type {any[]} */ ...nodes) => (shown = nodes) })
    startAppBar(box, async () => {
      throw new Error('막힘')
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(shown.map((node) => node.textContent), ['이름과 버전을 읽지 못했습니다. (막힘)'])
  })
})

test('로그인 코드를 복사했다는 글은 다시 그려도 남는다', () => {
  const state = /** @type {any} */ ({ computer: '내 맥', code: { userCode: 'AB-12', url: 'https://github.com/login/device', opened: true } })
  assert.match(whereText(state, true), /「내 맥」의 클립보드에 코드를 복사했습니다/)
  assert.ok(!whereText(state).includes('복사'))
})

test('Orca가 크기 때문에 돌려보낸 요청은 한국어 까닭을 보인다', () => {
  assert.equal(errorText(Object.assign(new Error('message too large'), { code: 'too_large' })), TOO_LONG)
  assert.equal(errorText(new Error('메시지가 크기 제한을 초과합니다.')), TOO_LONG)
  assert.equal(errorText(new Error('다른 까닭')), '다른 까닭')
})
