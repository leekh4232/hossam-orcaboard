// @ts-check
// 맨 위 「불편한 점 보내기」 단추와 입력창. 로그인과 보내기는 worker(src/feedback.ts)가 하고 여기서는 상태를 그리기만 한다.
import { accountText, statusParts, whereText } from './feedback-text.js'
import { limited, UNSURE } from './screen.js'
import { tr } from './i18n.js'
/** @typedef {import('../src/feedback').FeedbackState} FeedbackState */

const SAVE_MS = 400

/** @template {HTMLElement} T @param {string} name @param {new () => T} type @returns {T} */
function get(name, type) {
  const node = document.getElementById(name)
  if (!(node instanceof type)) throw new Error(tr`#${name}가 없음`)
  return node
}
const openButton = get('feedback-open', HTMLButtonElement)
const dialog = get('feedback', HTMLDialogElement)
const subject = get('feedback-subject', HTMLInputElement)
const body = get('feedback-body', HTMLTextAreaElement)
const about = get('feedback-about', HTMLElement)
const login = get('feedback-login', HTMLElement)
const code = get('feedback-code', HTMLElement)
const where = get('feedback-where', HTMLElement)
const statusLine = get('feedback-status', HTMLElement)
const again = get('feedback-again', HTMLElement)
const who = get('feedback-who', HTMLElement)
const signOutButton = get('feedback-signout', HTMLButtonElement)
const closeButton = get('feedback-close', HTMLButtonElement)
const sendButton = get('feedback-send', HTMLButtonElement)

/** @type {FeedbackState | null} */
let state = null
/** 쓰던 글을 저장할 타이머. 0이면 저장할 것이 없음 */
let saving = 0

/** 클립보드에 복사한 로그인 코드. 상태가 바뀌어 다시 그려도 복사했다는 글을 남긴다 */
let copied = ''

const busy = () => state !== null && state.phase !== 'idle'

function draw() {
  if (!state) return
  const { phase } = state
  subject.readOnly = body.readOnly = busy()
  about.textContent = state.about
  login.hidden = !state.code
  code.textContent = state.code?.userCode ?? ''
  where.textContent = whereText(state, state.code?.userCode === copied)
  statusLine.replaceChildren(
    ...statusParts(state).map((part) => {
      if (typeof part === 'string') return part
      const link = document.createElement('button')
      link.type = 'button'
      link.className = 'link'
      link.textContent = part.text
      link.addEventListener('click', () => run(orca.plugin.request('feedback.visit', { page: part.page })))
      return link
    })
  )
  who.textContent = accountText(state)
  who.title = state.saved ? '' : tr`이 컴퓨터의 자격 증명 저장소를 쓸 수 없어 로그인 정보를 저장하지 않았습니다.`
  signOutButton.hidden = !state.signedIn
  signOutButton.disabled = busy()
  closeButton.textContent = phase === 'checking' || phase === 'login' ? tr`취소` : tr`닫기`
  // 보내기 시작한 뒤에는 취소하거나 닫을 수 없다
  closeButton.disabled = phase === 'posting'
  drawSend()
}

function drawSend() {
  sendButton.disabled = busy() || !again.hidden || !subject.value.trim()
}

/** worker의 상태를 받는다. fill이면 입력 칸도 worker가 가진 글로 바꾼다 @param {FeedbackState} next @param {boolean} [fill] */
function apply(next, fill = busy()) {
  state = next
  if (fill) {
    subject.value = next.draft.title
    body.value = next.draft.body
  }
  draw()
}

/** worker에 부탁하고, 실패하면 까닭을 상태 줄에 보인다 @param {Promise<unknown>} request */
async function run(request) {
  try {
    await limited(request, undefined, UNSURE)
  } catch (error) {
    statusLine.textContent = error instanceof Error ? error.message : String(error)
  }
}

function askAgain(/** @type {boolean} */ on) {
  again.hidden = !on
  drawSend()
}

function saveNow() {
  if (!saving) return
  clearTimeout(saving)
  saving = 0
  orca.plugin.request('feedback.draft', { title: subject.value, body: body.value }).catch(() => undefined)
}

function typed() {
  clearTimeout(saving)
  saving = window.setTimeout(saveNow, SAVE_MS)
  drawSend()
}

async function open() {
  if (!dialog.open) dialog.showModal()
  apply(await orca.plugin.request('feedback.open', null), true)
}

async function send(/** @type {boolean} */ resend) {
  if (sendButton.disabled && !resend) return
  if (state?.draft.uncertain && !resend) return askAgain(true)
  askAgain(false)
  // 보내는 글을 함께 넘기므로 따로 저장하지 않는다
  clearTimeout(saving)
  saving = 0
  await orca.plugin.request('feedback.send', { title: subject.value, body: body.value, again: resend })
}

async function close() {
  if (state?.phase === 'posting') return
  saveNow()
  askAgain(false)
  dialog.close()
  apply(await orca.plugin.request('feedback.close', null), false)
}

openButton.addEventListener('click', () => run(open()))
subject.addEventListener('input', typed)
body.addEventListener('input', typed)
sendButton.addEventListener('click', () => run(send(false)))
closeButton.addEventListener('click', () => run(busy() ? orca.plugin.request('feedback.cancel', null) : close()))
signOutButton.addEventListener('click', () => run(orca.plugin.request('feedback.signOut', null)))
get('feedback-copy', HTMLButtonElement).addEventListener('click', () =>
  run(
    orca.plugin.request('feedback.copy', null).then(() => {
      copied = state?.code?.userCode ?? ''
      draw()
    })
  )
)
get('feedback-browser', HTMLButtonElement).addEventListener('click', () => run(orca.plugin.request('feedback.visit', { page: 'login' })))
get('feedback-list', HTMLButtonElement).addEventListener('click', () => run(orca.plugin.request('feedback.visit', { page: 'issues' })))
get('feedback-resend', HTMLButtonElement).addEventListener('click', () => run(send(true)))
get('feedback-clear', HTMLButtonElement).addEventListener('click', () => {
  askAgain(false)
  void run(orca.plugin.request('feedback.clear', null).then((next) => apply(next, true)))
})
get('feedback-keep', HTMLButtonElement).addEventListener('click', () => askAgain(false))
// Esc도 「닫기」와 같다
dialog.addEventListener('cancel', (event) => {
  event.preventDefault()
  void run(close())
})
window.addEventListener('pagehide', saveNow)

orca.plugin.on('feedback', (next) => apply(next))
// 로그인하거나 보내는 중에 사이드바 탭을 바꿔 패널이 닫혔다가 다시 열렸으면 이어서 보인다
orca.plugin
  .request('feedback.read', null)
  .then((now) => (now.phase === 'idle' ? undefined : open()))
  .catch(() => undefined)
