// @ts-check
import {
  answerText,
  askedText,
  avatarStore,
  AVATAR_EVERY_MS,
  canStop,
  cardPress,
  chatGroups,
  choices,
  clock,
  colorOf,
  duration,
  etaText,
  filterBoard,
  groupSummary,
  mailMark,
  memberSummary,
  nowText,
  numbered,
  offlineText,
  parseView,
  PERIODS,
  replyKey,
  holdCards,
  OLD_NAMES,
  isIdle,
  itemless,
  looseWorkerText,
  replyLead,
  reportText,
  sentText,
  staleText,
  STOP_LABELS,
  stoppedText,
  startOfDay,
  stepPercent,
  summary,
  waitTree,
  workerLines,
  workerSummary
} from './format.js'
import { accountLabel, aiIcon, aiLines, aiName, mergeAccounts, noValue, providerSections, switchWarning } from './usage.js'
import { startAppBar } from './appbar.js'
import { errorText, failText, holdFocus, limited, settled, UNSURE, WRITE } from './screen.js'
import { say, tr } from './i18n.js'
/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').WaitingChat} WaitingChat */
/** @typedef {import('../src/protocol').WorkingChat} WorkingChat */
/** @typedef {import('./format.js').ChatGroup} ChatGroup */
/** @typedef {import('../src/protocol').Labels} Labels */
/** @typedef {import('../src/protocol').Board} Board */
/** @typedef {import('../src/protocol').UsageReport} UsageReport */
/** @typedef {import('../src/protocol').Ai} Ai */
/** @typedef {import('../src/protocol').Avatar} Avatar */
/** @typedef {import('../src/protocol').CardWorker} CardWorker */

const STATUS = { planned: tr`시작 전`, in_progress: tr`진행 중`, waiting: tr`기다리는 중`, needs_you: tr`내 답을 기다림` }
/** 워커를 맡긴 봇 대화의 상태 */
const CHAT_STATE = { working: tr`작업 중`, check: tr`확인 필요`, idle: tr`쉬는 중`, closed: tr`열려 있지 않음`, unknown: tr`상태 확인 불가` }
const WEEKDAYS = [tr`일`, tr`월`, tr`화`, tr`수`, tr`목`, tr`금`, tr`토`]
const VIEW = 'view'
const UNMARKED = tr`답이 오지 않아 표시됐는지 확인하지 못했습니다. 새로고침한 뒤 확인해 주세요.`

/** @template {HTMLElement} T @param {string} id @param {new () => T} type @returns {T} */
function get(id, type) {
  const node = document.getElementById(id)
  if (!(node instanceof type)) throw new Error(tr`#${id}가 없음`)
  return node
}
const readAt = get('read-at', HTMLElement)
const refreshButton = get('refresh', HTMLButtonElement)
const everySelect = get('every', HTMLSelectElement)
const botSelect = get('bot', HTMLSelectElement)
const projectSelect = get('project', HTMLSelectElement)
const usageBox = get('usage', HTMLElement)
// 0.9.15 AI 사용량 탭
const usageRoot = get('usage-root', HTMLElement)
const usageReadAt = get('usage-read-at', HTMLElement)
const usageRefresh = get('usage-refresh', HTMLButtonElement)
const usageStatus = get('usage-status', HTMLElement)
const problem = get('problem', HTMLElement)
const stale = get('stale', HTMLElement)
const offline = get('offline', HTMLElement)
const openStatus = get('open-status', HTMLElement)
const askingList = get('asking', HTMLElement)
const hiddenAsking = get('hidden-asking', HTMLButtonElement)
const doneToggle = get('done-toggle', HTMLButtonElement)
const doneList = get('done', HTMLElement)
const todayButton = get('today', HTMLButtonElement)
const weekButton = get('week', HTMLButtonElement)

// 0.9.0 오른쪽 위 이름·버전과 업데이트 상태. 사무실 관리 탭에서도 같은 자리에 보인다
const appBar = startAppBar(get('app-bar', HTMLElement), (name) =>
  name === 'update.check' ? orca.plugin.request('update.check', null) : orca.plugin.request('app.info', null)
)
orca.plugin.on('app.info', (info) => appBar.update(info))

/** @type {Board} */
const EMPTY = { readAt: 0, open: [], waitingChats: [], workingChats: [], chatsUnread: [], done: [], offline: [] }

/** @type {Board | null} */
let board = null
let view = parseView(null)
let wholeWeek = false
/**
 * 대시보드(기본 브라우저), 맡은 봇의 대화(「채팅」 단추), 항목 카드나 항목 없는 대화(상자) 열기,
 * 워커 줄의 워커 열기(worker)와 그 워커를 강조한 대시보드(timeline에 worker를 붙임), 「남은 작업」 옆의 흐름 보기(flow)
 * 다른 컴퓨터 봇의 답 대기 항목을 이 컴퓨터의 Orca에 열기(answer, 0.9.2)
 * @typedef {'timeline' | 'chat' | 'worker' | 'flow' | 'answer'} Action
 */
/** 열었을 때 보일 글. 이미 보고 있던 화면이면 달라지는 것이 없어 글로 알린다 @param {string} id @param {Action} action */
const openedText = (id, action) =>
  action === 'timeline'
    ? tr`기본 브라우저에 대시보드를 열었습니다`
    : action === 'flow'
      ? tr`기본 브라우저에 흐름 보기를 열었습니다`
      : action === 'worker'
      ? tr`워커의 작업 공간을 열었습니다`
      : action === 'answer'
        ? tr`Orca에 항목을 열었습니다. 답은 거기서 답 단추로 합니다`
        : tr`대화를 열었습니다`
/** 여는 중인 작업. worker는 워커 줄에서 누른 워커 @type {{ id: string, action: Action, worker?: string } | null} */
let opening = null
/** 워커 줄을 펼친 작업. 새로 읽어 다시 그려도 펼친 채로 둔다 @type {Set<string>} */
const workersOpen = new Set()
/** 「이 일을 기다리는 작업」 줄을 접은 작업과 「맡긴 워커」 줄을 접은 대화. 기본은 펼침이고, 다시 그려도 접은 채로 둔다 @type {Set<string>} */
const waitersClosed = new Set()
/** 대표 카드의 「이 지시의 실행」 줄을 접은 작업. 기본은 펼침 @type {Set<string>} */
const membersClosed = new Set()
/** 0.9.25 제목 줄만 남기고 접은 카드. 기본은 펼침이고, 다시 그려도 접은 채로 둔다 @type {Set<string>} */
const cardsClosed = new Set()
/** 0.9.39 새로 읽지 못해 처음부터 접힌 계정 칸 가운데 누른 사람이 편 것 @type {Set<string>} */
const unreadOpen = new Set()
/** @typedef {{ id: string, text: string, failed: boolean }} Opened */
/** 마지막으로 누른 결과 @type {Opened | null} */
let opened = null
/** 「답했음」을 달거나 푸는 중인 작업 id(0.9.6) @type {string | null} */
let marking = null
/**
 * 눌렀지만 아직 그 뒤에 읽은 현황에 담기지 않은 「답했음」 표시. 누르기 전에 시작한 읽기가 끝나도 카드가 되돌아가지 않게 한다
 * @type {Map<string, { on: boolean, at: number }>}
 */
const pendingMarks = new Map()
/**
 * 답글 글 칸을 연 카드. 다시 그려도 같은 글 칸을 다시 붙여 쓰던 글과 커서가 남는다
 * @type {Map<string, HTMLTextAreaElement>}
 */
const replyForms = new Map()
/**
 * 글 칸을 연 카드의 자리(작업 id → 자리). 답을 기다리는 실행 항목은 「내 답을 기다리는 일」과 대표 카드의 실행 목록에
 * 함께 그려지는데 글 칸 요소는 하나라 나중에 그린 쪽으로 옮겨 간다. 그래서 답글 아이콘을 누른 자리에만 글 칸을 그린다
 * @type {Map<string, string>}
 */
const replyPlaces = new Map()
/** 지금 그리는 카드의 자리. 대표 카드의 실행 목록을 그리는 동안만 바뀐다 */
let place = ''
/** 답글을 보내는 중인 작업 id. 보내는 동안 잠가 같은 글이 두 번 가지 않게 한다 @type {string | null} */
let sending = null
/** 0.9.11 종료 확인 줄을 연 카드와 고른 방법. 확인 줄은 누른 자리(place)에만 그린다 @type {{ id: string, kind: 'done' | 'canceled', place: string } | null} */
let stopAsk = null
/** 0.9.11 종료를 실행하는 중인 작업 id. 그동안 종료 단추를 잠근다 @type {string | null} */
let stopping = null

/**
 * 항목 제목과 질문은 글자로만 넣는다(innerHTML을 쓰지 않음).
 * @param {string} tag @param {string} className @param {...(Node | string | null)} children
 */
function el(tag, className, ...children) {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children.filter((child) => child !== null))
  return node
}

/** @param {OpenTask['steps']} steps */
function bar(steps) {
  const node = el('div', steps.length > 40 ? 'bar many' : 'bar')
  const done = steps.filter((step) => step.state === 'done').length
  node.setAttribute('role', 'img')
  node.setAttribute('aria-label', tr`${steps.length}단계 중 ${done}단계 끝남`)
  for (const step of steps) {
    const part = el('i', step.state)
    part.title = step.name
    node.append(part)
  }
  return node
}

/** 봇 id마다 물은 그림. 30초마다 다시 물어 바뀌면 다시 그린다(0.9.2) */
const avatars = avatarStore((id) => /** @type {Promise<Avatar | null>} */ (orca.plugin.request('avatar.read', { id })))

/** 이름이 바로 옆에 있어 화면 읽기에는 숨긴다 @param {Labels} labels */
function drawAvatar({ bot, botId }) {
  const avatar = avatars.get(botId)
  const node = el('span', 'avatar')
  node.setAttribute('aria-hidden', 'true')
  if (!avatar) node.append([...bot][0] ?? '')
  else if ('emoji' in avatar) node.append(avatar.emoji)
  else {
    const image = new Image()
    image.alt = ''
    image.src = avatar.image
    image.addEventListener('error', () => node.replaceChildren([...bot][0] ?? ''))
    node.append(image)
  }
  return node
}

/** 처음 보는 봇과 물은 지 30초가 지난 봇의 그림을 묻는다. 작업 목록을 기다리게 하지 않고, 값이 달라졌을 때만 다시 그린다 @param {Board} data */
async function loadAvatars(data) {
  const ids = [
    ...data.open.flatMap((task) => [task, ...task.members.map((member) => member.task)]),
    ...data.waitingChats,
    ...data.workingChats,
    ...(data.parentChats ?? []),
    ...data.done,
    ...(data.doneWorkers ?? [])
  ].map(({ labels }) => labels.botId)
  if (await avatars.load(ids)) draw()
}

// 자동 새로고침을 꺼도 바뀐 그림은 보이게. 사무실 관리 탭을 보거나 패널이 가려졌으면 묻지 않는다
setInterval(() => {
  if (board && !boardRoot.hidden && !document.hidden) void loadAvatars(board)
}, AVATAR_EVERY_MS)

/** @param {Labels} labels */
function drawLabels(labels) {
  const { bot, projects } = labels
  return [
    el('span', `label bot color-${colorOf(bot)}`, drawAvatar(labels), bot),
    ...projects.map((name) => el('span', 'label', name))
  ]
}

/** @param {string} label @param {string} value @param {string} [className] */
function fact(label, value, className = '') {
  return el('li', className, label ? `${label} ` : '', label ? el('strong', '', value) : value)
}

/** 예상 시각 한 줄. 모르면 그리지 않는다 @param {OpenTask} task @param {number} now */
function etaFact(task, now) {
  const text = etaText(task, now)
  return text ? fact(...text) : null
}

/** 작업을 하고 있는 AI와 그 AI의 남은 사용량. 아는 것이 없으면 그리지 않는다 @param {Ai} ai @param {number} now */
function drawAi(ai, now) {
  const lines = aiLines(ai, usage, now, remoteByName)
  return lines.length ? el('ul', 'ai', ...lines.map((line) => el('li', '', line))) : null
}

/** 진행 중인 작업에만 붙이는 회전 표시. 움직임을 줄인 설정에서는 돌지 않는다 */
function spinner() {
  const node = el('span', 'spinner')
  node.setAttribute('role', 'img')
  node.setAttribute('aria-label', tr`진행 중`)
  return node
}

/** @param {Board} data */
function drawSummary(data) {
  const all = summary(data)
  const order = { done: 0, now: 1, left: 2 }
  /** @param {string} value @param {string} label @param {string} [className] */
  const cell = (value, label, className = '') =>
    el('div', '', el('dt', '', label), el('dd', className, value))
  const { busy } = all
  const notes = busy ? [] : [
    all.withoutSteps ? tr`단계가 없는 ${all.withoutSteps}개는 진행률에서 뺐습니다.` : '',
    all.end && all.untimed ? tr`언제 끝날지 모르는 ${all.untimed}개는 종료 시각에서 뺐습니다.` : ''
  ].filter(Boolean)
  return [
    el(
      'dl',
      '',
      busy ? cell(tr`${busy.workers}개`, tr`일하는 워커`) : cell(
        all.percent === null ? '-' : `${all.percent}%`,
        all.percent === null ? tr`단계 기록 없음` : tr`전체 ${all.steps.length}단계 중 ${all.doneSteps}단계`
      ),
      cell(tr`${all.restCount}개`, tr`남은 작업`),
      busy ? cell(tr`${busy.bots}개`, tr`일하는 봇`) : cell(all.end ?? '-', tr`모두 끝나는 예상 시각`),
      cell(tr`${all.askingCount}개`, tr`내 답을 기다림`, all.askingCount ? 'warn' : '')
    ),
    all.steps.length ? bar([...all.steps].sort((a, b) => order[a.state] - order[b.state])) : '',
    notes.length ? el('p', 'note muted', notes.join(' ')) : ''
  ]
}

/** @param {OpenTask} task @param {number} now */
function drawAsking(task, now) {
  const waited = task.askedAt === null ? '' : tr`${duration((now - task.askedAt) / 60_000)}째`
  return taskBox(
    task,
    task.title,
    task.answerAt,
    'task asking',
    [el('span', '', opening?.id === task.id ? tr`여는 중` : waited)],
    task.question ? el('p', 'question', task.question) : null,
    drawAsked(task, now),
    task.rep ? el('ul', 'facts', fact(tr`대표 카드`, `${numbered(task.rep, task.rep.title)} (${task.rep.bot})`)) : null,
    etaFact(task, now) ? el('ul', 'facts', etaFact(task, now)) : null,
    drawAi(task.ai, now),
    drawWorkers(task, now)
  )
}

/** 질문이 올라온 시각. 답한 뒤 다시 물었으면 새 질문임을 눈에 띄게 적는다 @param {OpenTask} task @param {number} now */
function drawAsked(task, now) {
  const text = askedText(task, now)
  if (!text) return null
  return el('p', 'asked muted', text.asked, text.again ? el('strong', 'reasked', text.again) : null)
}

/** 질문인지 권한 승인인지, 언제부터인지는 Orca가 알려 주지 않아 적지 않는다 @param {WaitingChat} chat */
function drawWaitingChat(chat) {
  const title = chat.title ? tr`대화: ${chat.title}` : tr`대화`
  const side = [el('span', '', opening?.id === chat.id ? tr`여는 중` : '')]
  return taskBox(chat, title, chat.answerAt, 'task asking', side, el('p', 'question', tr`대화에서 확인이 필요합니다`))
}

/**
 * 작업 상자. 상자 어디를 눌러도 맡은 봇의 대화를 연다(워커 줄과 같은 짜임: 줄은 열기, 단추는 대시보드).
 * 둘째 줄 오른쪽 끝의 「대시보드」 단추는 타임라인을 연다. 제목이 키보드 초점을 받는 단추다
 * @param {{ id: string, labels: Labels, number?: number, status?: string, replyBlocked?: string | null, closed?: boolean, chatWork?: boolean, worker?: { id: string }, stopAsked?: 'done' | 'canceled' }} task @param {string} plain 제목. 항목 번호는 여기서 앞에 붙인다
 * @param {import('../src/protocol').AnswerAt | null} at 대화를 열 곳
 * @param {string} className @param {(Node | null)[]} side 제목 옆
 * @param {...(Node | null)} body
 */
function taskBox(task, plain, at, className, side, ...body) {
  const { id } = task
  const title = numbered(task, plain)
  const asking = className.split(' ').includes('asking')
  const press = cardPress(undefined, at)
  const label = press === 'answer' ? tr`Orca에 항목 열기` : asking && id.startsWith('chat:') ? tr`답할 대화 열기` : tr`채팅 열기`
  const elsewhere = answerText(at)
  const folded = cardsClosed.has(id)
  // 접으면 제목 줄만 그린다
  const rest = folded ? [] : [
    el(
      'div',
      'labels',
      ...drawLabels(task.labels),
      // 오른쪽 단추는 한 묶음으로 둬 줄이 넘쳐도 함께 다음 줄 오른쪽 끝으로 간다
      el(
        'span',
        'actions',
        replyButton(task, title),
        stopButton(task, title, 'done'),
        stopButton(task, title, 'canceled'),
        markButton(task, title),
        dashboardButton(id, title)
      )
    ),
    ...body,
    task.stopAsked
      ? el('p', 'warn stop-asked', tr`종료 요청함(${STOP_LABELS[task.stopAsked]}). ${task.worker ? tr`워커가 아직 멈추지 않았습니다` : task.chatWork ? tr`대화가 아직 일하고 있습니다` : tr`봇이 아직 항목을 닫지 않았습니다`}`)
      : null,
    replyForm(task, title),
    stopForm(task, title),
    elsewhere ? el('p', 'elsewhere', elsewhere) : null,
    drawOpened(id)
  ]
  const box = el(
    'article',
    press ? `${className} openable` : className,
    el('div', 'head', foldButton(id, title, folded), el('h3', '', press ? titleButton(id, title, press, label) : title), ...side),
    ...rest
  )
  return onPress(box, (button) => {
    const action = cardPress(button, at)
    if (action) void open(id, action, openedText(id, action))
  })
}

/**
 * 0.9.25 카드 제목 줄 왼쪽의 접기·펴기 단추. 누른 것은 상자까지 전하지 않아 대화가 함께 열리지 않는다.
 * 0.9.27 AI 사용량 탭도 같은 단추와 cardsClosed를 쓰고 drawUsage로 다시 그린다
 * @param {string} id @param {string} title @param {boolean} folded @param {() => void} [redraw]
 */
function foldButton(id, title, folded, redraw = draw) {
  const button = el('button', 'fold', el('span', 'chev'))
  button.setAttribute('type', 'button')
  button.setAttribute('aria-expanded', String(!folded))
  button.setAttribute('aria-label', `${title} ${folded ? tr`펴기` : tr`접기`}`)
  button.title = folded ? tr`펴기` : tr`접기`
  button.dataset.task = id
  button.dataset.action = 'fold'
  button.dataset.focus = id
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    setFolded(id, !folded)
    redraw()
  })
  return button
}

/** 새로 읽지 못해 처음부터 접힌 계정 칸은 unreadOpen으로 정하므로 두 곳을 함께 맞춘다 @param {string} id @param {boolean} folded */
function setFolded(id, folded) {
  if (folded) {
    cardsClosed.add(id)
    unreadOpen.delete(id)
  } else {
    cardsClosed.delete(id)
    unreadOpen.add(id)
  }
}

/**
 * 상자 어디를 눌러도 움직이게 한다. 단추를 눌러도 상자까지 전해지고, 누른 단추의 data-action을 넘긴다.
 * @param {HTMLElement} box @param {(button: string | undefined) => void} press
 */
function onPress(box, press) {
  box.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest('button') : null
    // 글자를 끌어 선택한 것은 누른 것으로 치지 않는다.
    if (!button && getSelection()?.isCollapsed === false) return
    press(button?.dataset.action)
  })
  return box
}

/** @param {string} id */
function drawOpened(id) {
  if (opened?.id !== id) return null
  return el('p', opened.failed ? 'warn open-result' : 'open-result', opened.text)
}

/**
 * 키보드와 화면 읽기도 쓰는 단추. 누른 것은 상자가 받는다
 * @param {string} id @param {string} title @param {Action} action @param {string} label
 */
function openButton(id, title, action, label) {
  const busy = opening?.id === id && opening.action === action
  const button = el('button', `open-button ${action}`, busy ? tr`여는 중` : label)
  button.setAttribute('type', 'button')
  button.setAttribute('aria-label', `${busy ? tr`여는 중` : label}: ${title}`)
  if (busy) button.setAttribute('aria-disabled', 'true')
  button.dataset.task = id
  button.dataset.action = action
  return button
}

/**
 * 상자나 줄 전체를 대신해 초점을 받는 제목. 눌러도 겉모습은 글자 그대로다
 * @param {string} id @param {string} title @param {Action} action @param {string} label 화면 읽기에 붙는 할 일
 */
function titleButton(id, title, action, label) {
  const button = openButton(id, title, action, label)
  button.className = 'title-button'
  button.textContent = title
  // 워커 줄의 이름처럼 누르면 Orca에서 대화를 연다는 표시
  if (action === 'chat' || action === 'answer') button.append(el('span', 'go', '↗'))
  return button
}

/** 카드 둘째 줄 오른쪽 끝의 단추. 누르면 타임라인만 열고 항목 카드나 대화는 열지 않는다 @param {string} id @param {string} title */
function dashboardButton(id, title) {
  const button = openButton(id, title, 'timeline', tr`대시보드`)
  button.classList.add('dashboard')
  return button
}

/** 답글 아이콘(꺾인 화살표) */
function replyIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(key, value)
  }
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M6 3 2 7l4 4M2 7h7a5 5 0 0 1 5 5v1')
  svg.append(path)
  return svg
}

/**
 * 답글 아이콘. 모든 카드에 둔다. 누르면 카드 안에 글 칸을 열고 커서를 넣는다. 아무것도 보내거나 열지 않는다(사이드바는 작업 현황에 머묾).
 * 보낼 수 없는 카드(봇을 모름, 끊긴 컴퓨터)는 글 칸 대신 까닭을 알린다. 누른 것은 상자로 전하지 않는다
 * @param {{ id: string, number?: number, replyBlocked?: string | null }} task @param {string} title
 */
function replyButton(task, title) {
  const here = place
  const shown = replyForms.has(task.id) && replyPlaces.get(task.id) === here
  const button = el('button', 'reply', replyIcon())
  button.setAttribute('type', 'button')
  button.setAttribute('aria-label', tr`답글: ${title}`)
  button.setAttribute('aria-expanded', String(shown))
  button.title =
    typeof task.number === 'number'
      ? tr`답글: 여기서 쓰면 [항목 #${task.number}에 이어서]를 앞에 붙여 이 작업의 대화로 보냅니다`
      : tr`답글: 여기서 쓰면 이 대화로 보냅니다`
  button.dataset.task = task.id
  button.dataset.action = 'reply'
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    if (task.replyBlocked) {
      const note = { id: task.id, text: task.replyBlocked, failed: true }
      opened = note
      draw()
      setTimeout(() => {
        if (opened !== note) return
        opened = null
        draw()
      }, 5000)
      return
    }
    if (!replyForms.has(task.id) || replyPlaces.get(task.id) !== here) {
      if (!replyForms.has(task.id)) {
        const area = document.createElement('textarea')
        area.className = 'reply-text'
        area.rows = 3
        area.dataset.task = task.id
        area.dataset.action = 'reply-text'
        replyForms.set(task.id, area)
      }
      // 다른 자리에 열려 있던 글 칸이면 쓰던 글 그대로 이 카드로 옮긴다
      replyPlaces.set(task.id, here)
      draw()
    }
    replyForms.get(task.id)?.focus()
  })
  return button
}

/** 펼친 글 칸과 「보내기」·「취소」 @param {{ id: string, number?: number, title?: string, worker?: { id: string } }} task @param {string} title */
function replyForm(task, title) {
  const area = replyForms.get(task.id)
  if (!area || replyPlaces.get(task.id) !== place) return null
  const busy = sending === task.id
  const head = replyLead(task)
  area.setAttribute('aria-label', tr`답글: ${title}`)
  area.placeholder = head ? tr`${head} 뒤에 이어질 글을 씁니다` : tr`이 대화에 보낼 글을 씁니다`
  area.readOnly = busy
  const send = el('button', 'reply-send', busy ? tr`보내는 중` : tr`보내기`)
  send.setAttribute('type', 'button')
  const empty = () => !area.value.trim()
  send.toggleAttribute('disabled', busy || empty())
  area.oninput = () => send.toggleAttribute('disabled', sending === task.id || empty())
  area.onkeydown = (event) => {
    const key = replyKey(event)
    if (!key) return
    event.preventDefault()
    if (key === 'send') void sendReply(task.id)
    else if (sending !== task.id) closeReply(task.id)
  }
  send.addEventListener('click', () => void sendReply(task.id))
  const cancel = el('button', 'reply-cancel', tr`취소`)
  cancel.setAttribute('type', 'button')
  cancel.toggleAttribute('disabled', busy)
  cancel.addEventListener('click', () => closeReply(task.id))
  const form = el(
    'div',
    'reply-form',
    area,
    el('div', 'reply-actions', send, cancel, el('span', 'muted', head ? tr`Enter 보내기 · Shift+Enter 줄바꿈 · 앞에 ${head}, 끝에 이 항목의 후속 지시라는 안내를 붙입니다` : tr`Enter 보내기 · Shift+Enter 줄바꿈`))
  )
  // 글 칸 안을 눌러도 카드 누르기(대화 열기)로 전해지지 않게 한다.
  form.addEventListener('click', (event) => event.stopPropagation())
  return form
}

/** @param {string} id */
function closeReply(id) {
  replyForms.delete(id)
  replyPlaces.delete(id)
  draw()
}

/** @param {string} id */
async function sendReply(id) {
  const area = replyForms.get(id)
  if (!area || sending || !area.value.trim()) return
  sending = id
  opened = null
  draw()
  /** @type {Opened} */
  let result
  try {
    const sent = await settled(orca.plugin.request('reply.send', { id, text: area.value }, WRITE))
    replyForms.delete(id)
    replyPlaces.delete(id)
    result = { id, text: sentText(sent), failed: !sent.opened && !sent.computer }
  } catch (error) {
    result = { id, text: tr`${errorText(error)} 쓴 글은 그대로 있습니다.`, failed: true }
  }
  opened = result
  openStatus.textContent = result.text
  sending = null
  // 보내지 못하면 글 칸에 초점이 남아 있어도 까닭을 보인다
  draw(true)
}

/**
 * 0.9.11 답글 아이콘 오른쪽의 「완료로 종료」·「취소로 종료」. 누르면 카드 아래에 확인 줄만 펼치고 아무것도 실행하지 않는다.
 * 누른 것은 상자로 전하지 않아 대화를 열지 않는다
 * @param {{ id: string, status?: string, replyBlocked?: string | null, closed?: boolean, chatWork?: boolean, worker?: { id: string } }} task @param {string} title @param {'done' | 'canceled'} kind
 */
function stopButton(task, title, kind) {
  if (!canStop(task)) return null
  const label = STOP_LABELS[kind]
  const button = el('button', `open-button stop ${kind}`, label)
  button.setAttribute('type', 'button')
  button.setAttribute('aria-label', `${label}: ${title}`)
  button.title = task.worker
    ? tr`${label}: 이 워커만 멈추고 맡긴 대화에 이 일을 더 진행하지 말라고 보냅니다. 누르면 먼저 확인합니다`
    : task.chatWork
      ? tr`${label}: 이 대화가 맡긴 워커를 멈추고 대화에 더 진행하지 말라고 보냅니다. 누르면 먼저 확인합니다`
      : tr`${label}: 이 카드의 워커를 멈추고 봇에게 항목을 ${kind === 'done' ? tr`완료` : say('취소', '상태')}로 닫으라고 보냅니다. 누르면 먼저 확인합니다`
  if (stopping === task.id) button.setAttribute('aria-disabled', 'true')
  button.dataset.task = task.id
  button.dataset.action = 'stop'
  const here = place
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    if (stopping) return
    stopAsk = { id: task.id, kind, place: here }
    draw()
  })
  return button
}

/** 0.9.11 종료 확인 줄. 「종료하기」를 눌러야 실행하고 「그만두기」는 접기만 한다 @param {{ id: string, chatWork?: boolean, worker?: { id: string } }} task @param {string} title */
function stopForm(task, title) {
  if (stopAsk?.id !== task.id || stopAsk.place !== place) return null
  const { kind } = stopAsk
  const busy = stopping === task.id
  const go = el('button', `open-button stop-go ${kind}`, busy ? tr`종료하는 중` : tr`${STOP_LABELS[kind]}하기`)
  go.setAttribute('type', 'button')
  go.setAttribute('aria-label', tr`${STOP_LABELS[kind]}하기: ${title}`)
  go.toggleAttribute('disabled', busy)
  go.addEventListener('click', () => void stopTask(task.id, kind))
  const back = el('button', 'reply-cancel', tr`그만두기`)
  back.setAttribute('type', 'button')
  back.toggleAttribute('disabled', busy)
  back.addEventListener('click', () => {
    stopAsk = null
    draw()
  })
  const form = el(
    'div',
    'stop-form',
    el(
      'p',
      '',
      task.worker
        ? tr`「${STOP_LABELS[kind]}」: 이 워커만 멈추고, 맡긴 대화에 이 일을 더 진행하지 말라고 보냅니다. 그 대화의 다른 일과 다른 워커는 멈추지 않습니다. 워커의 작업공간과 브랜치는 지우지 않습니다.`
        : task.chatWork
          ? tr`「${STOP_LABELS[kind]}」: 이 대화가 맡긴 살아 있는 워커를 멈추고, 이 대화에 더 진행하지 말라고 보냅니다. 워커의 작업공간과 브랜치는 지우지 않습니다.`
          : tr`「${STOP_LABELS[kind]}」: 이 항목에 연결된 살아 있는 워커를 멈추고, 담당 봇에게 더 진행하지 말고 항목을 ${kind === 'done' ? tr`완료` : say('취소', '상태')}로 닫으라고 보냅니다. 워커의 작업공간과 브랜치는 지우지 않습니다.`
    ),
    el('div', 'reply-actions', go, back)
  )
  form.addEventListener('click', (event) => event.stopPropagation())
  return form
}

/** @param {string} id @param {'done' | 'canceled'} kind */
async function stopTask(id, kind) {
  if (stopping) return
  stopping = id
  opened = null
  draw()
  /** @type {Opened} */
  let result
  try {
    result = { id, text: stoppedText(await settled(orca.plugin.request('task.stop', { id, kind }, WRITE)), itemless(id)), failed: false }
    stopAsk = null
  } catch (error) {
    result = { id, text: /** @type {Error} */ (error).message, failed: true }
  }
  opened = result
  openStatus.textContent = result.text
  stopping = null
  draw(true)
  // 「종료 요청함」 표시가 바로 보이게 현황을 다시 읽는다
  if (!result.failed) void refresh()
}

/** 「답했음」으로 내린 카드의 상태 글(0.9.6) */
const ANSWERED_TEXT = tr`답함, 봇 처리 대기`

/**
 * 답을 기다리는 항목 카드의 「답했음」 단추와, 그것으로 「남은 작업」에 내린 카드의 「표시 풀기」 단추(0.9.6).
 * 이 컴퓨터의 플러그인 저장소에만 적고 Orca 항목은 바꾸지 않는다. 누른 것은 상자로 전하지 않아 대화를 열지 않는다
 * @param {{ id: string, status?: string, askKey?: string | null, answered?: boolean }} task @param {string} title
 */
function markButton(task, title) {
  if (task.status !== 'needs_you' || !task.askKey) return null
  const on = !task.answered
  const busy = marking === task.id
  const label = on ? tr`답했음` : tr`표시 풀기`
  const button = el('button', 'open-button mark', busy ? tr`적는 중` : label)
  button.setAttribute('type', 'button')
  button.setAttribute('aria-label', `${on ? tr`답했음` : tr`답했음 표시 풀기`}: ${title}`)
  button.title = on
    ? tr`채팅 등에서 이미 답했으면 누릅니다. 이 컴퓨터의 작업 현황에서만 남은 작업으로 내리고, 봇이 다시 물으면 다시 올라옵니다. Orca 항목 상태는 바꾸지 않습니다`
    : tr`답했음 표시를 풀어 다시 내 답을 기다리는 일로 올립니다`
  if (busy) button.setAttribute('aria-disabled', 'true')
  button.dataset.task = task.id
  button.dataset.action = 'mark'
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    void mark(task.id, on)
  })
  return button
}

/** @param {string} id @param {boolean} on */
async function mark(id, on) {
  if (marking) return
  marking = id
  opened = null
  draw()
  try {
    await limited(orca.plugin.request('answered.set', { id, on }), undefined, UNMARKED)
    pendingMarks.set(id, { on, at: Date.now() })
  } catch (error) {
    opened = { id, text: failText(tr`표시하지 못했습니다.`, error), failed: true }
  }
  marking = null
  draw()
  void refresh()
}

/** 눌렀지만 아직 다시 읽지 못한 표시를 입힌 현황 @param {Board} from */
function withMarks(from) {
  if (!pendingMarks.size) return from
  return {
    ...from,
    open: from.open.map((task) => {
      const pending = pendingMarks.get(task.id)
      return pending && task.status === 'needs_you' ? { ...task, answered: pending.on } : task
    })
  }
}

/** 흐름 보기는 작업 하나가 아니라 남은 작업 전체를 연다. 여는 중·결과 글을 다른 단추처럼 다루려고 id 자리에 둔다 */
const FLOW = 'flow'

/** 「남은 작업」 제목 오른쪽 끝의 단추. 모양은 「대시보드」와 같다 */
function flowButton() {
  const button = openButton(FLOW, tr`모든 봇의 남은 작업`, 'flow', tr`흐름 보기`)
  button.classList.add('flow-open')
  button.addEventListener('click', () => void open(FLOW, 'flow', openedText(FLOW, 'flow')))
  return button
}

/** 「전체 업무 보고」의 결과 글을 다른 단추처럼 다루려고 id 자리에 둔다 */
const REPORT = 'report'
/** 0.9.53 업무 보고 요청을 보내는 중인지 */
let reporting = false

/** 0.9.55 총괄 팀장이 없거나 여럿일 때 받을 봇을 고르는 줄. 닫혀 있으면 null @type {{ chiefs: number, bots: { id: string, name: string, computer: string | null }[] } | null} */
let reportPick = null

/** 0.9.53 「흐름 보기」 왼쪽의 「전체 업무 보고」. 총괄 팀장 봇에게 모든 봇의 업무 보고를 요청한다 */
function reportButton() {
  const button = el('button', 'open-button report', reporting ? tr`보내는 중` : tr`전체 업무 보고`)
  button.setAttribute('type', 'button')
  button.title = tr`총괄 팀장 봇의 Home 채팅에 모든 봇의 업무 보고를 요청합니다. 총괄 팀장이 없거나 여럿이면 받을 봇을 고릅니다. 보고서는 봇이 만들어 브라우저로 띄우고, 다른 컴퓨터의 봇이면 그 채팅에 보입니다`
  if (reporting) button.setAttribute('aria-disabled', 'true')
  button.dataset.task = REPORT
  button.dataset.action = REPORT
  button.addEventListener('click', () => void askReport())
  return button
}

/** 받을 봇을 고르는 줄. 봇을 누르면 바로 보낸다 */
function drawReportPick() {
  if (!reportPick) return null
  const { chiefs, bots } = reportPick
  const press = (/** @type {string} */ label, /** @type {string} */ focus, /** @type {() => void} */ go) => {
    const button = el('button', 'open-button', label)
    button.setAttribute('type', 'button')
    button.dataset.focus = focus
    button.addEventListener('click', go)
    return button
  }
  return el(
    'div',
    'report-pick',
    el('p', '', tr`총괄 팀장 봇이 ${chiefs ? tr`${chiefs}개라` : tr`없어(다른 컴퓨터의 봇은 연결되고 1분쯤 지나야 역할이 보임)`} 받을 봇을 골라야 합니다. 봇을 누르면 바로 보내고, 그 봇이 모든 봇의 업무를 모아 보고합니다.`),
    ...bots.map((bot) => press(bot.computer ? `${bot.name}(${bot.computer})` : bot.name, `report:${bot.id}`, () => void askReport(bot.id))),
    press(tr`그만두기`, 'report:stop', () => {
      reportPick = null
      draw(true)
    })
  )
}

/** 총괄 팀장은 조직 탭과 같은 역할(SOUL.md의 지침 구간)로 찾는다. 한 명이 아니면 받을 봇을 고르게 한다 @param {string} [botId] 고른 봇 */
async function askReport(botId) {
  if (reporting) return
  reporting = true
  reportPick = null
  opened = null
  draw()
  /** @type {Opened} */
  let result
  try {
    if (!botId) {
      const { bots } = await limited(orca.plugin.request('org.read'))
      if (!bots.length) throw new Error(tr`업무 보고를 받을 봇이 없습니다. Orca에서 봇을 먼저 만들어 주세요.`)
      const chiefs = bots.filter((bot) => bot.role === '총괄 팀장')
      if (chiefs.length !== 1) {
        reportPick = { chiefs: chiefs.length, bots: chiefs.length ? chiefs : bots }
        reporting = false
        draw(true)
        return
      }
      botId = chiefs[0].id
    }
    const sent = await settled(orca.plugin.request('report.ask', { botId, all: true }, WRITE))
    result = { id: REPORT, text: reportText(sent, true), failed: false }
  } catch (error) {
    result = { id: REPORT, text: failText(tr`업무 보고를 요청하지 못했습니다.`, error), failed: true }
  }
  opened = result
  openStatus.textContent = result.text
  reporting = false
  draw(true)
}

/** 0.9.39 페어링된 서버의 화면 이름. 읽지 못하면 앞서 읽은 것을 둔다 @type {string[]} */
let servers = []

async function refreshServers() {
  try {
    servers = await limited(orca.plugin.request('servers.read', null))
    draw()
  } catch {
    // 서버 목록만 못 읽은 것이라 작업 현황은 그대로 보인다
  }
}

/** 0.9.39 「서버 대시보드」 줄. 서버마다 단추 하나를 두고, 누르면 그 서버의 남은 작업만 흐름 보기 화면에 연다 */
function drawServers() {
  const box = get('servers', HTMLElement)
  box.hidden = !servers.length
  const buttons = servers.map((name) => {
    const id = `server:${name}`
    const button = openButton(id, tr`${name}의 남은 작업`, 'flow', name)
    button.addEventListener('click', () => void open(id, 'flow', tr`기본 브라우저에 ${name} 대시보드를 열었습니다`, name))
    return button
  })
  redraw(box, [
    el('div', 'servers', el('h2', '', tr`서버 대시보드`), ...buttons),
    ...servers.flatMap((name) => drawOpened(`server:${name}`) ?? [])
  ])
}

/**
 * 0.9.26 묶음 제목 줄 오른쪽 끝의 「모두 접기」·「모두 펼치기」. 그 묶음에 그려진 카드를 대상으로 하고,
 * 하나라도 펼쳐져 있으면 모두 접고 모두 접혀 있으면 모두 편다. 카드가 없으면 그리지 않는다.
 * 0.9.41 AI 사용량 탭의 섹션도 쓴다
 * @param {string} group @param {HTMLElement[]} cards @param {() => void} [redraw]
 */
function foldAllButton(group, cards, redraw = draw) {
  const folds = cards.flatMap((card) => Array.from(/** @type {NodeListOf<HTMLElement>} */ (card.querySelectorAll('.fold'))))
  if (!folds.length) return null
  const anyOpen = folds.some((fold) => fold.getAttribute('aria-expanded') === 'true')
  const button = el('button', 'open-button fold-all', anyOpen ? tr`모두 접기` : tr`모두 펼치기`)
  button.setAttribute('type', 'button')
  button.dataset.task = group
  button.dataset.action = 'fold-all'
  button.dataset.focus = group
  button.addEventListener('click', () => {
    for (const fold of folds) setFolded(fold.dataset.task ?? '', anyOpen)
    redraw()
  })
  return button
}

/** @param {string} id */
const openingTimeline = (id) => opening?.id === id && opening.action === 'timeline'

/**
 * 다시 그리면 단추가 새로 생기므로 키보드 초점을 돌려놓는다.
 * @param {HTMLElement} list @param {Node[]} children
 */
function redraw(list, children) {
  const focused = document.activeElement
  const held = focused instanceof HTMLElement && list.contains(focused) ? { ...focused.dataset } : {}
  // 답글 글 칸은 같은 칸을 다시 붙이므로 초점과 커서만 되돌린다.
  const typing = focused instanceof HTMLTextAreaElement && held.task ? focused : null
  const caret = typing ? [typing.selectionStart, typing.selectionEnd] : null
  list.replaceChildren(...children)
  if (typing && caret && list.contains(typing)) {
    typing.focus({ preventScroll: true })
    typing.setSelectionRange(caret[0], caret[1])
    return
  }
  if (!held.task) return
  list.querySelectorAll('button').forEach((button) => {
    if (button.dataset.task === held.task && button.dataset.action === held.action && button.dataset.worker === held.worker) {
      button.focus({ preventScroll: true })
    }
  })
}

/**
 * @param {OpenTask[]} tasks 이 구역에 따로 놓일 작업 @param {WaitingChat[]} chats @param {number} now
 * @param {ReturnType<typeof waitTree>} tree @param {Map<string, ChatGroup>} groups
 */
function drawAskingList(tasks, chats, now, tree, groups) {
  const cards = [...chats.flatMap((chat) => drawGroup(drawWaitingChat(chat), groups.get(chat.id), now)), ...tasks.flatMap((task) => drawBranch(task, now, tree, 0))]
  redraw(askingList, [
    ...(cards.length ? [el('div', 'rest-head', el('h2', '', tr`내 답을 기다리는 일`), foldAllButton('fold-all:asking', cards))] : []),
    ...cards
  ])
}

/**
 * 카드 하나와, 그 작업이 끝나기를 기다리는 작업들. 카드는 구역과 상관없이 자기 상태의 모양으로 그린다
 * @param {OpenTask} task @param {number} now @param {ReturnType<typeof waitTree>} tree @param {number} depth 몇 단계 들어갔는지
 * @returns {HTMLElement[]}
 */
function drawBranch(task, now, tree, depth) {
  const card = task.status === 'needs_you' && !task.answered ? drawAsking(task, now) : drawTask(task, now)
  const children = tree.children.get(task.id)
  if (!children) return [card]
  return [card, drawWaiters(task, children, now, tree, depth)]
}

/**
 * 「이 일을 기다리는 작업 N」 접는 줄과 연결선으로 이은 아래 카드들. 워커 줄과 같은 누름 방식이다.
 * 좁은 사이드바에서 카드가 너무 좁아지지 않게 세 단계 넘게 들어가면 더 들여 쓰지 않는다
 * @param {OpenTask} task @param {OpenTask[]} children @param {number} now @param {ReturnType<typeof waitTree>} tree @param {number} depth
 */
function drawWaiters(task, children, now, tree, depth) {
  const label = tr`이 일을 기다리는 작업 ${tree.count.get(task.id) ?? children.length}`
  return drawTree(task.id, label, [], () => children.map((child) => drawBranch(child, now, tree, depth + 1)), depth >= 2)
}

/**
 * 카드 아래의 접는 줄과, 연결선으로 이은 아래 카드들. 접은 것은 waitersClosed에 남긴다
 * @param {string} id @param {string} label @param {{ label: string, tone: string, count: number }[]} states 줄에 적을 상태별 수 @param {() => HTMLElement[][]} branches 펼쳤을 때 그릴 가지마다의 카드 @param {boolean} [flat] 더 들여 쓰지 않음
 */
function drawTree(id, label, states, branches, flat = false) {
  const expanded = !waitersClosed.has(id)
  const toggle = el(
    'button',
    states.length ? 'waiters-toggle members-toggle' : 'waiters-toggle',
    el('span', 'chev'),
    el('strong', '', label),
    ...states.map(({ label, tone, count }) => el('span', `state ${tone}`, dot(tone), `${label} ${count}`))
  )
  toggle.setAttribute('type', 'button')
  toggle.setAttribute('aria-expanded', String(expanded))
  toggle.dataset.task = id
  toggle.dataset.action = 'waiters'
  toggle.addEventListener('click', () => {
    if (expanded) waitersClosed.add(id)
    else waitersClosed.delete(id)
    draw()
  })
  const list = expanded ? el('ul', flat ? 'tree flat' : 'tree', ...branches().map((cards) => el('li', '', ...cards))) : null
  return el('div', expanded ? 'waiters open' : 'waiters', toggle, list)
}

/** 대화 카드와, 그 대화가 맡긴 워커 카드들. 워커가 없으면 카드만 @param {HTMLElement} card @param {ChatGroup | undefined} group @param {number} now */
function drawGroup(card, group, now) {
  if (!group) return [card]
  const { total, states } = groupSummary(group)
  return [card, drawTree(group.chat.id, tr`맡긴 워커 ${total}`, states, () => group.workers.map((worker) => [drawWorkingChat(worker, now)]))]
}

/** 워커를 맡긴 봇 대화의 카드. 대화가 쉬어도 워커가 일하는 동안 보인다 @param {import('../src/protocol').ParentChat} chat @param {number} now */
function drawParentChat(chat, now) {
  const working = chat.state === 'working'
  return taskBox(
    chat,
    chat.title,
    chat.answerAt,
    'task',
    [opening?.id === chat.id ? el('span', '', tr`여는 중`) : null, working ? spinner() : null],
    el('ul', 'facts', fact(tr`봇 대화`, CHAT_STATE[chat.state], chat.state === 'check' ? 'warn' : '')),
    working ? drawAi(chat.ai, now) : null
  )
}

/** @param {OpenTask} task @param {number} now */
function drawTask(task, now) {
  const { steps } = task
  const percent = stepPercent(steps)
  const doing = nowText(steps)
  return taskBox(
    task,
    task.title,
    task.chatAt,
    'task',
    [
      opening?.id === task.id
        ? el('span', '', tr`여는 중`)
        : percent !== null
          ? el('span', '', `${percent}%`)
          : null,
      task.status === 'in_progress' ? spinner() : null
    ],
    steps.length ? bar(steps) : null,
    el(
      'ul',
      'facts',
      task.answered
        ? fact('', ANSWERED_TEXT)
        : !task.waitsOn && (task.status !== 'in_progress' || !steps.length)
          ? fact('', STATUS[task.status])
          : null,
      task.waitsOn ? fact(tr`기다리는 것`, task.waitsOn) : null,
      doing ? fact(...doing) : null,
      etaFact(task, now),
      task.lateMinutes ? fact('', tr`예상보다 ${duration(task.lateMinutes)} 늦음`, 'warn') : null,
      task.minutes === null ? null : fact('', tr`${duration(task.minutes)}째`)
    ),
    drawAi(task.ai, now),
    drawWorkers(task, now),
    drawMembers(task, now)
  )
}

/**
 * 대표 카드 아래 「이 지시의 실행 N」 접는 줄과, 넘겨받아 실행한 항목 카드들. 실행 항목 카드는 보드의 카드와 같은 부품으로 그려
 * 담당 봇, 상태, 진행률, 워커와 카드의 단추가 모두 그 실행 항목을 대상으로 한다. 답 대기 카드도 여기서는 보통 카드로 그리고
 * 답은 「내 답을 기다리는 일」의 카드에서 한다. 끝난 실행 항목은 끝난 시각만 적는다. 묶인 것이 없으면 그리지 않는다
 * @param {OpenTask} task @param {number} now
 */
function drawMembers(task, now) {
  const { members, id } = task
  if (!members?.length) return null
  const expanded = !membersClosed.has(id)
  const { total, states } = memberSummary(members)
  const toggle = el(
    'button',
    'waiters-toggle members-toggle',
    el('span', 'chev'),
    el('strong', '', tr`이 지시의 실행 ${total}`),
    ...states.map(({ label, tone, count }) => el('span', `state ${tone}`, dot(tone), `${label} ${count}`))
  )
  toggle.setAttribute('type', 'button')
  toggle.setAttribute('aria-expanded', String(expanded))
  toggle.dataset.task = id
  toggle.dataset.action = 'members'
  // 실행 항목 카드는 「내 답을 기다리는 일」에도 그려질 수 있어 자리를 따로 둔다(replyPlaces)
  const outer = place
  place = `members:${id}`
  /** @type {HTMLElement | null} */
  let list = null
  try {
    list = expanded
      ? el(
          'ul',
          'tree',
          ...members.map((member) =>
            el(
              'li',
              '',
              member.closedAt === null
                ? drawTask(member.task, now)
                : taskBox(member.task, member.task.title, null, 'task', [], el('ul', 'facts', fact('', tr`${clock(member.closedAt)} 완료`)))
            )
          )
        )
      : null
  } finally {
    place = outer
  }
  // 「추가 전달」: 같은 봇이 같은 대화에서 같은 실행 항목으로 다시 넘긴 항목. 제목과 상태만 적는다
  const extras = task.extras?.length
    ? el(
        'ul',
        'facts extras',
        ...task.extras.map((extra) =>
          fact(tr`추가 전달`, `${numbered(extra, extra.title)} (${extra.bot}) · ${extra.closedAt === null ? /** @type {Record<string, string>} */ (STATUS)[extra.status] || '' : tr`${clock(extra.closedAt)} 끝남`}`)
        )
      )
    : null
  const node = el('div', expanded ? 'waiters members open' : 'waiters members', extras, toggle, list)
  // 이 영역을 누른 것은 대표 카드 상자까지 전하지 않는다(실행 항목 카드가 스스로 처리함)
  node.addEventListener('click', (event) => {
    event.stopPropagation()
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('.members-toggle') !== toggle) return
    if (expanded) membersClosed.add(id)
    else membersClosed.delete(id)
    draw()
  })
  return node
}

/** 대시보드 아이콘(가로 막대 세 개) */
function listIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(key, value)
  }
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M2 4h6M6 8h8M4 12h6')
  svg.append(path)
  return svg
}

/** 상태 색 점 @param {string} tone */
const dot = (tone) => {
  const node = el('span', `dot ${tone}`)
  node.setAttribute('aria-hidden', 'true')
  return node
}

/**
 * 카드 맨 아래의 워커 줄. 접힌 한 줄(워커 수와 상태별 수)을 누르면 카드 안에서 워커마다 두 줄로 펼친다.
 * 워커 줄을 누르면 Orca에서 그 워커를, 줄 오른쪽 아이콘은 대시보드에서 그 워커를 보인다.
 * 이 영역을 누른 것은 상자까지 전하지 않아 항목 카드가 함께 열리지 않는다. 워커가 없으면 그리지 않는다
 * @param {OpenTask} task @param {number} now
 */
function drawWorkers(task, now) {
  const { workers, id } = task
  if (!workers.length) return null
  const expanded = workersOpen.has(id)
  const { total, states } = workerSummary(workers)
  const toggle = el(
    'button',
    'workers-toggle',
    el('span', 'chev'),
    el('strong', '', tr`워커 ${total}`),
    ...states.map(({ label, tone, count }) => el('span', `state ${tone}`, dot(tone), `${label} ${count}`))
  )
  toggle.setAttribute('type', 'button')
  toggle.setAttribute('aria-expanded', String(expanded))
  toggle.dataset.task = id
  toggle.dataset.action = 'workers'
  const node = el('div', expanded ? 'workers open' : 'workers', toggle, expanded ? el('div', 'worker-rows', ...workers.map((worker) => drawWorker(task, worker, now))) : null)
  node.addEventListener('click', (event) => {
    event.stopPropagation()
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('.workers-toggle')) {
      if (expanded) workersOpen.delete(id)
      else workersOpen.add(id)
      draw()
      return
    }
    const row = /** @type {HTMLElement | null} */ (target?.closest('.worker-row') ?? null)
    const worker = row?.dataset.worker
    if (!worker) return
    if (target?.closest('.worker-dash')) void open(id, 'timeline', openedText(id, 'timeline'), worker)
    else if (row.classList.contains('openable')) void open(id, 'worker', openedText(id, 'worker'), worker)
  })
  return node
}

/**
 * 워커 한 명. 윗줄은 이름(열 수 있으면 ↗)과 상태·시간, 아랫줄은 AI · 모델 · 작업 공간과 대시보드 아이콘.
 * 열 수 없는 워커는 줄을 눌러도 아무것도 하지 않고 ↗도 없다. 이름 단추와 아이콘 단추가 키보드 초점을 받는다
 * @param {OpenTask} task @param {CardWorker} worker @param {number} now
 */
function drawWorker(task, worker, now) {
  const { tone, state, meta } = workerLines(worker, now, aiName)
  const busy = (/** @type {Action} */ action) => opening?.id === task.id && opening.action === action && opening.worker === worker.id
  /** @param {string} className @param {string} action @param {string} label @param {...(Node | string)} children */
  const button = (className, action, label, ...children) => {
    const node = el('button', className, ...children)
    node.setAttribute('type', 'button')
    node.setAttribute('aria-label', label)
    node.dataset.task = task.id
    node.dataset.action = action
    node.dataset.worker = worker.id
    return node
  }
  const name = worker.openable
    ? button('worker-name', 'worker', `${busy('worker') ? tr`여는 중` : tr`Orca에서 열기`}: ${worker.title}`, worker.title, el('span', 'go', '↗'))
    : el('strong', 'worker-name', worker.title)
  const dash = button('worker-dash', 'timeline', `${busy('timeline') ? tr`여는 중` : tr`대시보드에서 보기`}: ${worker.title}`)
  dash.title = tr`대시보드에서 보기`
  dash.append(listIcon())
  const row = el(
    'div',
    `worker-row ${tone}${worker.openable ? ' openable' : ''}`,
    el('div', 'w1', dot(tone), name, el('span', 'grow'), el('span', 'when', busy('worker') ? tr`여는 중` : state)),
    el('div', 'w2', el('span', 'meta', meta), dash)
  )
  row.dataset.worker = worker.id
  return row
}

/** 항목 없이 대화에서 일하는 봇이나 항목 없이 도는 워커. 대시보드에는 Orca가 주는 자료만 나온다 @param {WorkingChat} chat @param {number} now */
function drawWorkingChat(chat, now) {
  const { worker } = chat
  return taskBox(
    // 0.9.12 일하는 대화 작업이라 종료 단추를 둔다(canStop)
    { ...chat, chatWork: true },
    chat.title,
    // 봇을 모르는 워커는 열 대화가 없고, 까닭은 아래 줄에 적는다
    chat.replyBlocked ? null : chat.answerAt,
    'task',
    [opening?.id === chat.id ? el('span', '', tr`여는 중`) : null, isIdle(worker) ? null : spinner()],
    worker
      ? el(
          'ul',
          'facts',
          fact('', tr`워커 작업`),
          fact('', looseWorkerText(worker, now)),
          // 묶인 워커는 부모 카드가 대화의 상태를 적는다
          worker.chatBusy && !chat.parent ? fact('', tr`봇 대화도 작업 중`) : null,
          chat.replyBlocked ? fact('', tr`맡긴 봇 확인 불가`) : null
        )
      : el('ul', 'facts', fact('', tr`대화 작업`)),
    drawAi(chat.ai, now)
  )
}

/** @param {Board} data */
function drawDone(data) {
  const today = startOfDay(data.readAt)
  const tasks = data.done.filter((task) => wholeWeek || task.closedAt >= today)
  doneToggle.textContent = tr`${wholeWeek ? tr`이번 주` : tr`오늘`} 끝낸 작업 ${tasks.length}개`
  todayButton.setAttribute('aria-pressed', String(!wholeWeek))
  weekButton.setAttribute('aria-pressed', String(wholeWeek))
  const items = tasks.map((task) => {
    const day = task.closedAt < today ? `${WEEKDAYS[new Date(task.closedAt).getDay()]} ` : ''
    const took = (task.minutes === null ? '' : tr` · ${duration(task.minutes)} 걸림`) + (task.memberCount ? tr` · 실행 ${task.memberCount}건` : '')
    const when = tr`${day}${clock(task.closedAt)} 완료${took}`
    const row = el(
      'li',
      '',
      titleButton(task.id, numbered(task, task.title), 'timeline', tr`타임라인`),
      el('div', 'labels', ...drawLabels(task.labels), el('small', '', openingTimeline(task.id) ? tr`여는 중` : when), replyButton(task, task.title)),
      replyForm(task, task.title),
      drawOpened(task.id)
    )
    return onPress(row, () => void open(task.id, 'timeline', openedText(task.id, 'timeline')))
  })
  const workers = (data.doneWorkers ?? []).filter((worker) => wholeWeek || worker.closedAt >= today)
  const unread = data.doneWorkersUnread ?? []
  redraw(doneList, [
    items.length ? el('ul', 'finished', ...items) : el('p', 'muted', tr`아직 없습니다`),
    ...(workers.length ? [el('h3', 'done-workers', tr`항목 없이 끝낸 워커 ${workers.length}개`), el('ul', 'finished', ...workers.map((worker) => drawDoneWorker(worker, today)))] : []),
    ...(unread.length ? [el('p', 'muted', tr`${unread.join(', ')}: 항목 없이 끝낸 워커를 아직 다 읽지 못했습니다.`)] : [])
  ])
}

/** 항목 없이 맡긴 워커가 끝난 줄. 누르면 대시보드를 연다 @param {import('../src/protocol').DoneWorker} worker @param {number} today */
function drawDoneWorker({ id, title, labels, startedAt, closedAt }, today) {
  const day = closedAt < today ? `${WEEKDAYS[new Date(closedAt).getDay()]} ` : ''
  // 쉬거나 답을 기다린 시간도 들어 있어 「걸림」이라 적지 않는다
  const took = startedAt === null ? '' : tr` · 맡긴 지 ${duration((closedAt - startedAt) / 60_000)} 만`
  const when = tr`${day}${clock(closedAt)} 완료${took}`
  const row = el(
    'li',
    '',
    titleButton(id, title, 'timeline', tr`타임라인`),
    el('div', 'labels', ...drawLabels(labels), el('small', '', openingTimeline(id) ? tr`여는 중` : when)),
    drawOpened(id)
  )
  return onPress(row, () => void open(id, 'timeline', openedText(id, 'timeline')))
}

/** 선택지가 달라졌을 때만 바꾼다. 펼쳐 둔 선택 칸이 갱신 때 닫히지 않게 한다.
 * @param {HTMLSelectElement} select @param {{ value: unknown, label: string }[]} options @param {unknown} picked
 */
function fillSelect(select, options, picked) {
  const wanted = options.map(({ value, label }) => new Option(label, JSON.stringify(value)))
  const same =
    wanted.length === select.options.length &&
    wanted.every(({ value, text }, at) => {
      const old = select.options[at]
      return old.value === value && old.text === text
    })
  if (!same) select.replaceChildren(...wanted)
  select.value = JSON.stringify(picked)
}

/** @param {boolean} [force] 답글 글 칸에 초점이 있어도 카드 목록을 그린다(보낸 결과를 보일 때) */
function draw(force = false) {
  fillSelect(everySelect, PERIODS, view.every)
  const { bots, projects } = choices(board ?? EMPTY, view)
  fillSelect(botSelect, bots, view.bot)
  fillSelect(projectSelect, projects, view.project)
  if (!board) return

  const marked = withMarks(board)
  const shown = filterBoard(marked, view)
  const { asking, askingCount, rest, workingChats } = summary(shown)
  const behind = summary(marked).askingCount - askingCount
  hiddenAsking.hidden = !behind
  hiddenAsking.textContent = tr`내 답을 기다리는 일 ${behind}개가 필터에 가려져 있습니다. 필터 풀기`
  const workersUnread = board.workersUnread ?? []
  offline.hidden = !board.offline.length && !board.chatsUnread.length && !workersUnread.length
  const now = board.readAt
  offline.textContent = [
    ...board.offline.map((computer) => offlineText(computer, now)),
    ...board.chatsUnread.map((name) => tr`${name}: 확인이 필요한 대화를 다 읽지 못했습니다.`),
    ...workersUnread.map((name) => tr`${name}: 일하는 워커를 읽지 못했습니다. 항목 없는 워커 작업이 빠져 있을 수 있습니다.`)
  ].join(' ')

  get('summary', HTMLElement).replaceChildren(...drawSummary(shown))
  drawServers()
  // 답글 글 칸에 쓰는 동안은 카드 목록을 그대로 둔다(초점·커서·한글 조합이 끊기지 않게). 새 자료는 닫거나 보낸 뒤 그릴 때 나온다
  const active = document.activeElement
  if (!force && holdCards(active instanceof HTMLElement ? active.dataset : null, replyForms, sending)) return
  // 먼저 끝나야 하는 작업 아래에 놓인 작업은 자기 구역에 다시 그리지 않는다.
  const tree = waitTree(shown.open)
  const placed = new Set(tree.roots.map(({ id }) => id))
  const { groups, rest: loose } = chatGroups(marked, shown)
  drawAskingList(asking.filter(({ id }) => placed.has(id)), shown.waitingChats, now, tree, groups)
  const restCards = [
    ...rest.filter(({ id }) => placed.has(id)).flatMap((task) => drawBranch(task, now, tree, 0)),
    ...loose.flatMap((row) => ('all' in row ? drawGroup(drawParentChat(row.chat, now), row, now) : [drawWorkingChat(row, now)]))
  ]
  redraw(get('rest', HTMLElement), [
    el('div', 'rest-head', el('h2', '', tr`남은 작업`), reportButton(), flowButton(), foldAllButton('fold-all:rest', restCards)),
    ...(opened?.id === FLOW || opened?.id === REPORT ? [/** @type {HTMLElement} */ (drawOpened(opened.id))] : []),
    ...(reportPick ? [/** @type {HTMLElement} */ (drawReportPick())] : []),
    ...restCards,
    ...(rest.length || workingChats.length || restCards.length ? [] : [el('p', 'muted', tr`남은 작업이 없습니다`)])
  ])
  // 0.9.55 단계를 적은 작업이 하나도 없으면 적는 형식을 알린다
  get('format-help', HTMLElement).hidden = [...board.open, ...board.done].some((task) => 'steps' in task && Array.isArray(task.steps) && task.steps.length > 0)
  drawDone(shown)
  get('board', HTMLElement).hidden = false
}

// ---------- AI별 남은 사용량 ----------

/** 아직 읽지 않았으면 null. 새로고침 한 번에 한 번만 읽고, 카드도 이 값을 쓴다 @type {UsageReport | null} */
let usage = null
let readingUsage = false
/** 읽는 도중에 또 부르면, 그 사이 바뀐 것을 놓치지 않게 끝난 뒤 한 번 더 읽는다 */
let readUsageAgain = false
/** 0.9.2 다른 컴퓨터에서 받은 사용량. 읽지 못하면 앞서 읽은 값을 둔다 @type {import('../src/protocol').RemoteUsage[]} */
let remoteUsage = []
/** 카드의 AI 줄이 쓰는 컴퓨터 이름별 사용량 @type {Map<string, import('../src/protocol').RemoteUsage>} */
let remoteByName = new Map()

const SVG = 'http://www.w3.org/2000/svg'

/** 남은 만큼 채운 고리. 작업 진행 막대와 헷갈리지 않게 막대로 그리지 않는다 @param {import('./usage.js').Meter} meter */
function ring({ percent, value }) {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 46 46')
  for (const part of percent === null ? ['none'] : ['track', 'left']) {
    const circle = document.createElementNS(SVG, 'circle')
    circle.setAttribute('class', part)
    circle.setAttribute('cx', '23')
    circle.setAttribute('cy', '23')
    circle.setAttribute('r', '20')
    circle.setAttribute('pathLength', '100')
    if (part === 'left') circle.setAttribute('stroke-dasharray', `${percent} 100`)
    svg.append(circle)
  }
  const node = el('div', 'ring', svg, el('strong', '', value))
  node.setAttribute('role', 'img')
  node.setAttribute('aria-label', percent === null ? tr`남은 양 확인 불가` : tr`${value} 남음`)
  return node
}

/** 고리 옆 글: 남은 비율과 적게 남았을 때의 경고 @param {import('./usage.js').Meter} meter */
function meterWords(meter) {
  const left = meter.percent === null ? tr`확인 불가` : tr`남은 ${meter.value}`
  // 0.9.3 남은 양이 적으면(usage.js의 emphasisOf) 색 대신 굵은 고리·테두리·경고 글로 강조한다
  const flag = meter.level === 'critical' ? tr`⚠ 거의 없음` : meter.level === 'low' ? tr`⚠ 적게 남음` : ''
  return { left, flag }
}

/** @param {import('./usage.js').Meter} meter */
function drawMeter(meter) {
  // 고리 가운데의 숫자는 남은 비율이다. 쓴 비율로 매긴 「사용량 많음」과 헷갈리지 않게 「남은」을 붙인다.
  const { left, flag } = meterWords(meter)
  const node = el(
    'li',
    meter.level,
    ring(meter),
    el(
      'div',
      'text',
      el('b', '', `${meter.name} ${left}`),
      flag ? el('strong', 'flag', flag) : null,
      meter.word ? el('em', '', meter.word) : null,
      el('small', '', meter.detail)
    )
  )
  // 좁으면 줄바꿈 대신 줄임표로 줄이므로 마우스를 올리면 전체를 보인다
  node.title = [`${meter.name} ${left}`, flag, meter.word, meter.detail].filter(Boolean).join(' · ')
  return node
}

/** @typedef {import('./usage.js').AccountCard} AccountCard */

/**
 * 0.9.15 계정 전환 확인 줄의 상태. key는 연 칸, computer는 부탁할 다른 컴퓨터(이 컴퓨터를 바꾸면 null).
 * 자동 새로고침이 칸을 다시 그려도 이 값으로 확인 줄과 고른 봇을 그대로 둔다.
 * mode가 again이면 다시 로그인, remove면 계정 삭제의 확인 줄이다(둘 다 이 컴퓨터만)
 * @type {{ key: string, mode: 'switch' | 'again' | 'remove', computer: string | null, botId: string, busy: boolean, error: string } | null}
 */
let switching = null
/** 확인 줄을 열 때 읽는 경고 기준과 부탁할 봇. 읽지 못하면 null @type {import('../src/protocol').AccountTargets | null} */
let targets = null
/** 다른 컴퓨터마다 마지막으로 고른 봇(플러그인 저장소 askBot) @type {Record<string, string>} */
let askBots = {}
orca.storage
  .get('askBot')
  .then((saved) => {
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) askBots = /** @type {Record<string, string>} */ (saved)
  })
  .catch(() => undefined)

/** 「계정 추가」에서 고른 AI. 닫혀 있으면 null @type {{ agent: string, error: string } | null} */
let adding = null
/** 진행 중인 로그인과 마지막 결과(src/signin.ts) @type {import('../src/signin').SignInState | null} */
let signIn = null
const signingIn = () => signIn !== null && signIn.phase !== 'idle'

/** 단추. 바꾸는 중에는 다른 단추를 잠근다. focus는 다시 그린 뒤 초점을 되돌릴 열쇠. locked면 로그인하는 동안 눌리지 않는다 @param {string} label @param {string} focus @param {() => void} press @param {boolean} [locked] */
function action(label, focus, press, locked = false) {
  const node = /** @type {HTMLButtonElement} */ (el('button', '', label))
  node.type = 'button'
  node.dataset.focus = focus
  const off = () => switching?.busy || (locked && signingIn())
  if (off()) node.setAttribute('aria-disabled', 'true')
  node.addEventListener('click', () => {
    if (!off()) press()
  })
  return node
}

/** @param {AccountCard} card @param {string | null} computer @param {'switch' | 'again' | 'remove'} [mode] */
async function openSwitch(card, computer, mode = 'switch') {
  adding = null
  switching = { key: card.key, mode, computer, botId: computer ? (askBots[computer] ?? askBots[OLD_NAMES[computer]] ?? '') : '', busy: false, error: '' }
  usageStatus.textContent = ''
  drawUsage()
  try {
    targets = await limited(orca.plugin.request('account.targets', null))
  } catch (error) {
    if (switching?.key === card.key) switching.error = tr`확인할 값을 읽지 못했습니다. (${/** @type {Error} */ (error).message})`
  }
  drawUsage()
}

/** @param {AccountCard} card */
async function runSwitch(card) {
  if (!switching) return
  const { computer, botId } = switching
  switching.busy = true
  switching.error = ''
  drawUsage()
  try {
    if (computer === null) {
      if (!card.local) throw new Error(tr`이 컴퓨터에 없는 계정입니다.`)
      usage = await settled(orca.plugin.request('account.select', { agent: card.agent, id: card.local.id }, WRITE))
      usageStatus.textContent = tr`이 컴퓨터의 ${card.name}를 ${accountLabel(card)}(으)로 바꿨습니다. 새로 시작하는 ${card.name}부터 이 계정을 씁니다.`
    } else {
      if (!botId) throw new Error(tr`부탁할 봇을 골라 주세요.`)
      const { agent, email, org, provider, workspace, system } = card.account
      const sent = await settled(orca.plugin.request('account.ask', { computer, botId, account: { agent, email, org, provider, workspace, system } }, WRITE))
      const bot = botsOn(computer).find((one) => one.id === botId)?.name ?? botId
      askBots = { ...askBots, [computer]: botId }
      orca.storage.set('askBot', askBots).catch(() => undefined)
      usageStatus.textContent = tr`${computer}의 ${bot} 봇에게 ${card.name}를 ${accountLabel(card)}(으)로 바꿔 달라고 부탁했습니다.${sent.queued ? tr` 봇이 하던 차례가 끝나면 읽습니다.` : ''} 바뀌면 그 컴퓨터가 다음에 남기는 사용량(최대 10분 뒤)에 보입니다.`
    }
    switching = null
  } catch (error) {
    // 확인 줄은 열린 채로 둔다
    if (switching) {
      switching.busy = false
      switching.error = failText(tr`${computer === null ? tr`바꾸지` : tr`부탁을 보내지`} 못했습니다.`, error)
    }
  }
  drawUsage()
  if (!switching) draw()
}

/** @param {string} computer */
function botsOn(computer) {
  return targets?.bots.find((one) => one.computer === computer)?.bots ?? []
}

/** 확인 줄의 「그만두기」 @param {string} focus @param {() => void} close */
function quitButton(focus, close) {
  const node = el('button', '', tr`그만두기`)
  node.setAttribute('type', 'button')
  node.dataset.focus = focus
  node.addEventListener('click', () => {
    close()
    drawUsage()
  })
  return node
}

/** 로그인을 시작한다. 진행과 결과는 account.flow로 온다 @param {string} agent @param {string | null} id */
async function startSignIn(agent, id) {
  usageStatus.textContent = ''
  await limited(orca.plugin.request('account.signIn', { agent, id }), undefined, UNSURE)
  switching = null
  adding = null
}

/** 다시 로그인·계정 삭제 @param {AccountCard} card */
async function runManage(card) {
  if (!switching || !card.managed) return
  const { mode } = switching
  const { agent, managed } = card
  switching.busy = true
  switching.error = ''
  drawUsage()
  try {
    if (mode === 'again') await startSignIn(agent, managed.id)
    else {
      usage = await settled(orca.plugin.request('account.remove', { agent, id: managed.id }, WRITE))
      usageStatus.textContent = tr`이 컴퓨터의 Orca에서 ${card.name} ${card.email ?? tr`이메일 모름`} 계정을 지웠습니다.`
      switching = null
    }
  } catch (error) {
    if (switching) {
      switching.busy = false
      switching.error = failText(tr`${mode === 'again' ? tr`로그인을 시작하지` : tr`지우지`} 못했습니다.`, error)
    }
  }
  drawUsage()
  if (!switching) draw()
}

/** 다시 로그인·계정 삭제의 확인 줄 @param {AccountCard} card */
function drawManage(card) {
  if (!switching || !card.managed) return null
  const { mode, busy, error } = switching
  const { agent, name, managed } = card
  const removing = mode === 'remove'
  // Claude는 등록된 계정을 다시 추가할 수 없어 먼저 지운다(src/signin.ts)
  const removeFirst = removing || agent === 'claude'
  const count = targets?.running?.[agent]
  const lines = [el('b', '', tr`이 컴퓨터의 ${name} ${card.email ?? tr`이메일 모름`}: ${removing ? tr`계정 삭제` : tr`다시 로그인`}`)]
  if (removing) {
    lines.push(el('strong', 'warn', tr`⚠ 이 컴퓨터의 Orca에 저장된 로그인 정보를 지웁니다. 되돌리려면 다시 로그인해야 합니다.`))
  } else {
    lines.push(el('span', '', tr`Orca 터미널이 열리고 거기서 로그인합니다. 브라우저에서 ${card.email ?? tr`같은 계정`}(으)로 로그인해 주세요.`))
    lines.push(
      removeFirst
        ? el('strong', 'warn', tr`⚠ Orca에 다시 로그인만 하는 명령이 없어, 등록된 ${name} 계정을 먼저 지우고 로그인합니다. 로그인을 마치지 않으면 이 계정은 목록에서 빠진 채 남고, 「계정 추가」로 다시 넣어야 합니다.`)
        : el('span', '', tr`Orca에 다시 로그인만 하는 명령이 없어, 로그인한 계정을 새로 등록한 뒤 옛 등록을 지웁니다. 로그인을 마치지 않으면 지금 등록은 그대로입니다.`)
    )
  }
  if (managed.active) lines.push(el('span', 'warn', tr`지금 이 컴퓨터에서 쓰는 계정입니다.${removeFirst ? tr` ${removing ? tr`지우면` : tr`로그인을 마칠 때까지`} 새로 시작하는 ${name}는 시스템 기본 로그인을 씁니다.` : ''}`))
  if (targets && count !== 0) {
    const running = count === undefined ? tr`돌고 있는 ${name} 대화·워커 수는 알 수 없습니다.` : tr`이 컴퓨터에서 ${name} 대화·워커 ${count}개가 일하거나 답을 기다립니다.`
    lines.push(el('span', '', tr`${running} 이 계정을 쓰는지는 Orca가 알려 주지 않아 모릅니다. 쓰고 있으면 끊길 수 있습니다.`))
  }
  if (card.system) lines.push(el('span', '', tr`같은 계정의 시스템 기본 로그인은 그대로 남습니다.`))
  if (error) lines.push(el('span', 'warn', error))
  const label = removing ? (busy ? tr`지우는 중` : tr`계정 삭제`) : busy ? tr`시작하는 중` : tr`로그인 시작`
  const go = action(label, `go:${card.key}`, () => void runManage(card), true)
  go.className = 'go'
  return el('div', 'confirm', ...lines, el('div', 'buttons', go, quitButton(`stop:${card.key}`, () => (switching = null))))
}

/** 칸 아래 「다시 로그인」·「계정 삭제」. 이 컴퓨터의 Orca에 등록한 계정에만 있고, 접힌 칸에는 로그인이 풀렸을 때 「다시 로그인」만 둔다 @param {AccountCard} card @param {boolean} folded */
function drawManageButtons(card, folded) {
  if (!card.managed || (folded && !card.managed.needsSignIn)) return null
  const again = action(tr`다시 로그인`, `again:${card.key}`, () => void openSwitch(card, null, 'again'), true)
  if (card.managed.needsSignIn) again.className = 'needed'
  return el('div', 'manage', again, folded ? null : action(tr`계정 삭제`, `remove:${card.key}`, () => void openSwitch(card, null, 'remove'), true))
}

/** 「계정 추가」를 누르면 여는 줄. AI를 고르고 「로그인 시작」을 눌러야 시작한다 */
function drawAdding() {
  if (!adding) return null
  const select = /** @type {HTMLSelectElement} */ (el('select', ''))
  select.dataset.focus = 'add-agent'
  for (const agent of ['claude', 'codex']) {
    const option = /** @type {HTMLOptionElement} */ (el('option', '', aiName(agent)))
    option.value = agent
    select.append(option)
  }
  select.value = adding.agent
  select.addEventListener('change', () => {
    if (adding) adding.agent = select.value
  })
  const go = action(tr`로그인 시작`, 'add-go', () => void runAdd(), true)
  go.className = 'go'
  return el(
    'div',
    'confirm',
    el('b', '', tr`이 컴퓨터의 Orca에 계정 추가`),
    el('label', '', tr`AI 종류 `, select),
    el('span', '', tr`Orca 터미널이 열리고 거기서 로그인합니다. 브라우저에 다른 계정이 로그인돼 있으면 추가할 계정으로 바꾸거나 시크릿 창을 쓰세요. 지금 쓰는 계정은 바뀌지 않습니다. Orca가 명령으로 지원하는 Claude와 Codex만 추가하고 바꿀 수 있고, 다른 AI는 사용량만 보입니다.`),
    adding.error ? el('span', 'warn', adding.error) : null,
    el('div', 'buttons', go, quitButton('add-stop', () => (adding = null)))
  )
}

async function runAdd() {
  if (!adding) return
  try {
    await startSignIn(adding.agent, null)
  } catch (error) {
    if (adding) adding.error = tr`로그인을 시작하지 못했습니다. (${/** @type {Error} */ (error).message})`
  }
  drawUsage()
}

/** 로그인하는 동안 보이는 줄 */
function drawSignIn() {
  if (!signIn || !signingIn()) return null
  const name = aiName(signIn.agent ?? '')
  const waiting = signIn.phase === 'waiting'
  const text = waiting ? tr`「OrcaBoard 로그인」 터미널에서 ${name} 로그인을 마쳐 주세요. 끝나면 목록이 저절로 바뀝니다.` : tr`${name} 로그인 터미널을 여는 중입니다.`
  const cancel = action(tr`로그인 취소`, 'sign-in-cancel', () => void orca.plugin.request('account.cancel', null).catch(() => undefined))
  return el('div', 'confirm', el('b', '', text), el('div', 'buttons', cancel))
}

/** 확인 줄. 「바꾸기」·「부탁 보내기」를 눌러야 실행한다 @param {AccountCard} card @param {AccountCard[]} cards */
function drawConfirm(card, cards) {
  if (!switching) return null
  const { computer } = switching
  const to = accountLabel(card)
  const now = Date.now()
  const lines = []
  if (computer === null) {
    const current = cards.find((one) => one.agent === card.agent && one.used.some(({ here }) => here))
    const from = current ? accountLabel(current) : tr`지금 계정`
    lines.push(el('b', '', tr`이 컴퓨터의 ${card.name}: ${from} → ${to}`))
    lines.push(el('span', '', tr`이 컴퓨터에서 새로 시작하는 ${card.name}부터 ${to}을(를) 씁니다. 지금 돌고 있는 대화와 워커는 끝날 때까지 ${from}(으)로 계속합니다.`))
    const others = card.used.filter(({ here }) => !here).map(({ computer: name }) => name)
    if (others.length) lines.push(el('span', '', tr`${others.join(', ')}도 이 계정을 쓰고 있어 같은 사용량을 나눠 씁니다. 그 컴퓨터의 선택은 바뀌지 않습니다.`))
  } else {
    const current = cards.find((one) => one.agent === card.agent && one.used.some((use) => use.computer === computer))
    lines.push(el('b', '', tr`${computer}의 ${card.name}: ${current ? accountLabel(current) : tr`지금 계정`} → ${to}`))
    lines.push(el('span', '', tr`이 컴퓨터에서는 ${computer}의 계정을 바꿀 수 없어, ${computer}의 봇에게 바꿔 달라고 부탁하는 글을 보냅니다. 봇이 바꾸지 않으면 그대로입니다.`))
    if (card.machines.find((one) => one.computer === computer)?.state === 'absent') {
      lines.push(el('span', 'warn', tr`${computer}에는 이 계정이 등록되어 있지 않아 봇이 바로 바꾸지 못합니다. 글에는 사용자에게 그 컴퓨터의 Orca 설정에서 로그인해 달라고 알리라고 적습니다.`))
    }
    const bots = botsOn(computer)
    const select = /** @type {HTMLSelectElement} */ (el('select', ''))
    select.dataset.focus = `bot:${card.key}`
    select.append(el('option', '', tr`봇 고르기`))
    select.options[0].value = ''
    for (const bot of bots) {
      const option = /** @type {HTMLOptionElement} */ (el('option', '', bot.name))
      option.value = bot.id
      select.append(option)
    }
    select.value = bots.some((bot) => bot.id === switching?.botId) ? switching.botId : ''
    if (switching.busy) select.disabled = true
    select.addEventListener('change', () => {
      if (switching) switching.botId = select.value
    })
    lines.push(el('label', '', tr`부탁할 봇 `, select))
    if (targets && !bots.length) lines.push(el('span', 'warn', tr`${computer}의 봇을 찾지 못했습니다.`))
  }
  const warning = targets ? switchWarning(card, targets.warn, now) : null
  if (warning) lines.push(el('strong', 'warn', warning))
  if (switching.error) lines.push(el('span', 'warn', switching.error))
  const go = action(switching.busy ? (computer === null ? tr`바꾸는 중` : tr`보내는 중`) : computer === null ? tr`바꾸기` : tr`부탁 보내기`, `go:${card.key}`, () => void runSwitch(card))
  go.className = 'go'
  return el('div', 'confirm', ...lines, el('div', 'buttons', go, quitButton(`stop:${card.key}`, () => (switching = null))))
}

/**
 * 0.9.16 계정 칸의 컴퓨터 한 줄. 쓰는 컴퓨터는 「사용 중」, 쓰지 않는 이 컴퓨터는 「바꾸기」, 쓰지 않는 다른 컴퓨터는 「이 계정 쓰기 부탁」.
 * 바꿀 수 없거나 값을 받지 못했으면 까닭 한 줄
 * @param {AccountCard} card @param {import('./usage.js').Machine} machine
 */
function drawMachine(card, { computer, here, state, account, note, old, reachable }) {
  const name = el('span', 'who', `${here ? '●' : '○'} ${computer}`)
  name.title = computer
  const tail = []
  // 0.9.19 값을 읽지 못한 계정은 컴퓨터 줄과 사용 중 표시만 두고 바꾸기·부탁 단추는 그리지 않는다
  const act = !noValue(card)
  if (state === 'using') tail.push(el('span', 'using', tr`사용 중`))
  else if (act && here && state === 'idle' && account?.id && !account.needsSignIn) tail.push(action(tr`바꾸기`, `use:${card.key}`, () => void openSwitch(card, null), true))
  else if (act && !here && reachable) tail.push(action(tr`이 계정 쓰기 부탁`, `ask:${card.key}:${computer}`, () => void openSwitch(card, computer)))
  if (note) {
    const why = el('span', 'muted why', note)
    why.title = note
    tail.push(why)
  }
  return el('li', `${here ? 'here' : ''}${old ? ' old' : ''}`.trim(), name, el('span', 'act', ...tail))
}

/**
 * 계정 칸 하나. 고리는 쓰는 계정과 쓰지 않는 계정이 같은 크기이고, 쓰지 않는 계정은 칸에 idle을 붙여 흐리게 한다(0.9.22).
 * 값이 없으면 까닭 한 줄.
 * 그 아래 이 컴퓨터와 연결된 모든 컴퓨터를 한 줄씩 둔다(0.9.16).
 * 접으면 칸 머리, 사용량 한 줄, 쓰는 컴퓨터 줄만 그리고 없는 것은 줄째 뺀다(0.9.41)
 * @param {AccountCard} card @param {AccountCard[]} cards
 */
function drawAccount(card, cards) {
  const { key, email, from, plan, system, used, machines, meters: list, note, recalled, old, reason, unread, summary, spent, color } = card
  // AI 이름은 섹션 머리글에 있으므로 칸 머리에는 계정만 적는다
  // 0.9.20 메일을 모르는 시스템 기본 계정은 컴퓨터 이름 대신 「시스템 기본 · 메일 모름」
  const name = email ?? from ?? (system ? tr`시스템 기본 · 메일 모름` : tr`이메일 모름`)
  const more = plan ? ` · ${plan}` : ''
  const label = `${name}${more}`
  // 0.9.29 메일 앞 이모지는 따로 두어 글을 골라 복사해도 메일만 담긴다
  const mark = email ? el('span', 'mail-mark', `${mailMark(email, system)} `) : null
  if (mark && system) mark.title = tr`시스템 기본 계정`
  // 0.9.41 다 쓴 계정은 이름에 취소선을 긋고, 화면 읽기 프로그램과 마우스 설명에는 글로 알린다
  const chip = el(
    'span',
    from ? 'account from' : 'account',
    mark,
    spent ? el('s', '', name) : name,
    more || null,
    spent ? el('span', 'sr-only', tr` 사용량 소진`) : null
  )
  chip.title = `${from ? tr`계정을 모르는 값: ${from}에서 받음` : label}${spent ? tr` · 사용량 소진` : ''}`
  const fold = usageFoldKey(card.agent, key)
  // 0.9.39 새로 읽지 못한 칸은 펴기 전까지 접어 둔다. 확인 줄을 연 칸은 도중에 접지 않는다
  const folded = unread && switching?.key !== key ? !unreadOpen.has(fold) : cardsClosed.has(fold)
  // 접힌 머리에도 읽지 못했다는 상태를 적는다. note와 같은 글이면 한 번만
  const notes = [...new Set([recalled, folded ? unread : '', note])].filter(Boolean).join(' · ')
  const rest = folded ? [
    summary ? el('p', 'summary', summary) : null,
    used.length ? el('ul', 'machines folded', ...machines.filter(({ state }) => state === 'using').map((machine) => drawMachine(card, machine))) : null,
    drawManageButtons(card, true)
  ] : [
    list.length ? el('ul', `meters${old ? ' old' : ''}`, ...list.map(drawMeter)) : el('p', 'reason muted', reason),
    el('ul', 'machines', ...machines.map((machine) => drawMachine(card, machine))),
    drawManageButtons(card, false),
    switching?.key !== key ? null : switching.mode !== 'switch' ? drawManage(card) : noValue(card) ? null : drawConfirm(card, cards)
  ]
  const node = el(
    'div',
    used.length ? 'ai-usage' : 'ai-usage idle',
    el(
      'h4',
      '',
      el('span', 'ai-title', chip, system && email ? el('span', 'tag', tr`시스템 기본`) : null),
      notes ? el('span', 'muted note', notes) : null,
      foldButton(fold, name, folded, drawUsage)
    ),
    ...rest
  )
  node.style.setProperty('--ai-light', color.light)
  node.style.setProperty('--ai-dark', color.dark)
  return node
}

/**
 * 0.9.27 AI 사용량 탭의 접힘 열쇠. 작업 카드와 같은 cardsClosed에 두되 'usage' 머리로 나눈다.
 * 계정 칸은 칸의 key(AI 종류, 메일·모르면 받은 컴퓨터, 원본 id)를 그대로 써 다른 컴퓨터나 계정의 상태와 섞이지 않는다
 * @param {string} agent @param {string} [account] 칸의 key. 없으면 섹션
 */
const usageFoldKey = (agent, account) => ['usage', agent, account ?? ''].join('\u0000')

/**
 * 0.9.15 AI 사용량 탭. 이 컴퓨터와 연결된 컴퓨터의 계정을 같은 계정끼리 합쳐(usage.js의 mergeAccounts) 쓰지 않는 계정까지,
 * AI 공급자마다 섹션(머리글 + 계정 칸)으로 나눠 그린다.
 * 다시 그려도 확인 줄과 단추의 초점은 그대로 둔다
 */
function drawUsage() {
  const now = Date.now()
  const { cards, missing } = mergeAccounts(usage, remoteUsage, now)
  if (switching && !cards.some(({ key }) => key === switching?.key) && !switching.busy) switching = null
  const restore = holdFocus(usageBox)
  const left = missing.length ? el('p', 'usage-missing muted', tr`사용량을 받지 못한 컴퓨터: ${missing.join(', ')}`) : null
  if (left) left.title = tr`그 컴퓨터가 0.9.2보다 옛 버전이거나 끊겼거나 아직 남기지 않았습니다`
  const empty = cards.length ? null : el('p', 'muted', usage ? tr`보일 AI 계정이 없습니다.` : tr`아직 읽지 않았습니다.`)
  const sections = providerSections(cards).map(({ agent, name, cards: mine }) => {
    // 0.9.20 이름 앞 이모지. 간격은 CSS 여백으로 주고 화면 읽기 프로그램은 읽지 않는다
    const emoji = aiIcon(agent)
    const icon = emoji ? el('span', 'provider-icon', emoji) : null
    icon?.setAttribute('aria-hidden', 'true')
    const fold = usageFoldKey(agent)
    const folded = cardsClosed.has(fold)
    // 0.9.27 섹션을 접어도 계정 칸의 접힘 상태는 따로 남는다
    const boxes = folded ? [] : mine.map((card) => drawAccount(card, cards))
    // 0.9.41 확인 줄이 열린 칸은 도중에 접지 않게 「모두 접기」에서 뺀다
    const foldAll = foldAllButton(`fold-all:${fold}`, boxes.filter((box) => !box.querySelector('.confirm')), drawUsage)
    if (foldAll) foldAll.title = tr`${name} 계정 칸 ${foldAll.textContent}`
    const head = el('h3', 'provider-head', el('span', 'provider-name', icon, name), el('span', 'muted', tr`계정 ${mine.length}개`), foldAll, foldButton(fold, name, folded, drawUsage))
    return el('section', 'provider', head, ...boxes)
  })
  const add = action(tr`계정 추가`, 'add', () => {
    switching = null
    adding = { agent: 'claude', error: '' }
    drawUsage()
  }, true)
  const top = [el('div', 'usage-head', el('h2', '', tr`AI별 남은 사용량`), add), drawSignIn(), drawAdding()].filter((node) => node !== null)
  usageBox.replaceChildren(...top, ...sections, ...(empty ? [empty] : []), ...(left ? [left] : []))
  restore()
}

/** 스스로 다시 그리기. 고르는 중인 선택 칸이 닫히지 않게 칸에서 벗어날 때까지 미룬다 */
function redrawUsage() {
  const active = document.activeElement
  if (!(active instanceof HTMLSelectElement && usageBox.contains(active))) drawUsage()
}

/** 작업 목록과 따로 읽는다. 실패한 까닭은 worker가 usage.failed로 알린다 */
async function refreshUsage() {
  if (readingUsage) {
    readUsageAgain = true
    return
  }
  readingUsage = true
  try {
    usage = await limited(orca.plugin.request('usage.read', null))
  } catch {
    if (usage) usage = { ...usage, failed: true }
  }
  try {
    remoteUsage = await limited(orca.plugin.request('usage.remote', null))
    remoteByName = new Map(remoteUsage.map((remote) => [remote.computer, remote]))
  } catch {
    // 읽지 못하면 앞서 받은 값을 그대로 둔다. 받은 시각이 함께 보이므로 지금 값처럼 보이지 않는다
  }
  readingUsage = false
  usageRead = Date.now()
  usageReadAt.textContent = tr`${clock(usageRead)} 갱신`
  usageRefresh.textContent = tr`새로고침`
  usageRefresh.removeAttribute('aria-disabled')
  redrawUsage()
  // 카드의 사용량도 같은 값을 쓴다.
  draw()
  if (readUsageAgain) {
    readUsageAgain = false
    void refreshUsage()
  }
}
/** worker가 알린 로그인 상태. 끝났으면 결과를 적고 목록을 다시 읽는다 @param {import('../src/signin').SignInState} next */
function applySignIn(next) {
  signIn = next
  if (next.phase === 'idle' && next.result) {
    usageStatus.textContent = next.result.text
    void refreshUsage()
  }
  drawUsage()
}
orca.plugin.on('account.flow', applySignIn)
// 로그인하는 동안 패널이 닫혔다가 다시 열렸으면 이어서 보인다. 끝난 결과는 5분 안의 것만
orca.plugin
  .request('account.flow', null)
  .then((now) => (now.phase !== 'idle' || (now.result && Date.now() - now.result.at < 5 * 60_000) ? applySignIn(now) : undefined))
  .catch(() => undefined)
// 자동 새로고침을 꺼 두어도 풀리는 시각이 지난 값이 지금 값처럼 남지 않게, 읽지 않고 다시 그리기만 한다.
setInterval(redrawUsage, 30_000)

// 0.9.15 AI 사용량 탭: 단추, 탭으로 돌아올 때, 보는 동안 1분마다 읽는다. Orca가 받아 둔 값만 읽으므로 AI를 부르지 않는다
let usageRead = 0
const USAGE_EVERY_MS = 60_000
usageRefresh.addEventListener('click', () => {
  usageRefresh.textContent = tr`읽는 중`
  usageRefresh.setAttribute('aria-disabled', 'true')
  void refreshUsage()
})
window.addEventListener('usage:shown', () => {
  if (Date.now() - usageRead > 5_000) void refreshUsage()
  else drawUsage()
})
setInterval(() => {
  if (!usageRoot.hidden && !document.hidden && Date.now() - usageRead >= USAGE_EVERY_MS) void refreshUsage()
}, 10_000)

/** 마지막으로 읽은 화면이 낡았으면 갱신이 멈췄다고 알린다. 읽지 못한 까닭은 problem이 따로 적는다 */
function drawStale() {
  const text = board ? staleText(board.readAt, Date.now(), view.every) : null
  stale.hidden = !text
  if (text && stale.textContent !== text) stale.textContent = text
}
setInterval(drawStale, 10_000)

// ---------- 새로고침 ----------

let reading = false
let readAgain = false
let timer = 0
let lastTry = 0

/** 마지막으로 읽은 때부터 주기를 센다 */
function schedule() {
  clearTimeout(timer)
  if (view.every) timer = setTimeout(refresh, Math.max(0, lastTry + view.every * 1000 - Date.now()))
}

/** 사무실 관리 탭을 보는 동안에는 작업 현황을 읽지 않는다(office/panel.js가 #board-root를 숨김) */
const boardRoot = get('board-root', HTMLElement)

async function refresh() {
  if (boardRoot.hidden) return
  // 읽는 동안 「답했음」을 누르면 이번 읽기가 끝난 뒤 한 번 더 읽는다
  if (reading) {
    readAgain = true
    return
  }
  reading = true
  const started = Date.now()
  clearTimeout(timer)
  void refreshUsage()
  void refreshServers()
  refreshButton.textContent = tr`읽는 중`
  // disabled로 바꾸면 키보드 초점을 잃으므로 쓰지 않는다.
  refreshButton.setAttribute('aria-disabled', 'true')
  try {
    board = await limited(orca.plugin.request('board.read', null))
    for (const [id, { at }] of pendingMarks) if (at <= started) pendingMarks.delete(id)
    // 조직 탭의 작업 상태순 정렬도 이 자료를 쓴다(office/panel.js, 0.9.2)
    window.dispatchEvent(new CustomEvent('board:read', { detail: board }))
    readAt.textContent = tr`${clock(board.readAt)} 갱신`
    problem.hidden = true
    draw()
    // 일하는 AI가 바뀌면 사용량 묶음도 바뀐다.
    redrawUsage()
    void loadAvatars(board)
  } catch (error) {
    // 마지막으로 읽은 화면은 그대로 두고 언제 것인지 알린다.
    const last = board ? tr` 화면은 ${clock(board.readAt)}에 읽은 것입니다.` : ''
    problem.textContent = tr`작업을 읽지 못했습니다.${last} (${/** @type {Error} */ (error).message})`
    problem.hidden = false
  }
  reading = false
  drawStale()
  refreshButton.textContent = tr`새로고침`
  refreshButton.removeAttribute('aria-disabled')
  lastTry = Date.now()
  schedule()
  if (readAgain) {
    readAgain = false
    void refresh()
  }
}

// ---------- 카드, 대화, 타임라인 열기 ----------

/** @param {string} id @param {Action} action @param {string} text 열었을 때 보일 글 @param {string} [worker] 워커 줄에서 누른 워커. flow면 서버 단추의 서버 이름(0.9.39) */
async function open(id, action, text, worker) {
  if (opening) {
    // 누른 것이 말없이 버려지지 않게 까닭을 보인다
    if (opening.id !== id) {
      opened = { id, text: tr`다른 화면을 여는 중입니다. 다 열린 뒤 다시 눌러 주세요.`, failed: true }
      draw()
    }
    return
  }
  opening = { id, action, worker }
  opened = null
  openStatus.textContent = ''
  draw()
  /** @type {Opened} */
  let result
  try {
    if (action === 'flow') await limited(orca.plugin.request('flow.open', worker ? { computer: worker } : null), undefined, UNSURE)
    else if (action === 'timeline') await limited(orca.plugin.request('task.open', worker ? { id, worker } : { id }), undefined, UNSURE)
    else if (action === 'worker' && worker) await limited(orca.plugin.request('worker.open', { id, worker }), undefined, UNSURE)
    else if (action === 'answer') await limited(orca.plugin.request('answer.open', { id }), undefined, UNSURE)
    else await limited(orca.plugin.request('chat.open', { id }), undefined, UNSURE)
    // 이미 보고 있던 화면이면 달라지는 것이 없으므로 눌린 것을 글로 알린다.
    result = { id, text, failed: false }
    setTimeout(() => {
      if (opened !== result) return
      opened = null
      draw()
    }, 5000)
  } catch (error) {
    result = { id, text: failText(tr`화면에 띄우지 못했습니다.`, error), failed: true }
  }
  opened = result
  openStatus.textContent = result.text
  opening = null
  draw()
}

// ---------- 조작 ----------

let touched = false

/** @param {Partial<import('./format.js').View>} change */
function changeView(change) {
  touched = true
  view = { ...view, ...change }
  draw()
  // 저장하지 못해도 이 화면에서는 고른 대로 움직인다.
  orca.storage.set(VIEW, view).catch(() => undefined)
}

refreshButton.addEventListener('click', refresh)
everySelect.addEventListener('change', () => {
  changeView({ every: JSON.parse(everySelect.value) })
  if (!reading) schedule()
})
botSelect.addEventListener('change', () => changeView({ bot: JSON.parse(botSelect.value) }))
projectSelect.addEventListener('change', () =>
  changeView({ project: JSON.parse(projectSelect.value) })
)
hiddenAsking.addEventListener('click', () => {
  changeView({ bot: null, project: null })
  botSelect.focus()
})
doneToggle.addEventListener('click', () => {
  doneList.hidden = !doneList.hidden
  doneToggle.setAttribute('aria-expanded', String(!doneList.hidden))
})
for (const button of [todayButton, weekButton]) {
  button.addEventListener('click', () => {
    wholeWeek = button === weekButton
    draw()
  })
}

// 탭을 떠나면 화면이 닫혔다가 다시 열리며 새로 읽는다. 화면이 닫히지 않고 가려지기만 한 때에도 돌아오면 읽는다.
// 가려진 동안 타이머가 멈췄다가 visibilitychange 없이 다시 보이는 때가 있어 focus·pageshow에도 읽는다.
// 패널 안을 누를 때마다 focus가 오므로 방금 읽었으면 넘긴다.
function wake() {
  if (Date.now() - lastTry > 5_000) void refresh()
  else drawStale()
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh()
})
window.addEventListener('focus', wake)
// 다른 탭에서 작업 현황 탭으로 돌아옴. 숨어 있는 동안 멈춘 자동 주기도 다시 건다.
window.addEventListener('board:shown', () => {
  if (Date.now() - lastTry > 5_000) void refresh()
  else if (!reading) schedule()
})
window.addEventListener('pageshow', wake)

draw()
orca.storage
  .get(VIEW)
  .then((stored) => {
    if (touched) return
    view = parseView(stored)
    draw()
    if (!reading) schedule()
  })
  .catch(() => undefined)
void refresh()
