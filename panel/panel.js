// @ts-check
import {
  answerText,
  choices,
  clock,
  colorOf,
  copiedText,
  doneBlocked,
  duration,
  etaText,
  filterBoard,
  offlineText,
  parseView,
  PERIODS,
  startOfDay,
  summary
} from './format.js'
import { ageText, aiLines, meters, usageGroups } from './usage.js'
/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').WaitingChat} WaitingChat */
/** @typedef {import('../src/protocol').WorkingChat} WorkingChat */
/** @typedef {import('../src/protocol').Labels} Labels */
/** @typedef {import('../src/protocol').Board} Board */
/** @typedef {import('../src/protocol').UsageReport} UsageReport */
/** @typedef {import('../src/protocol').Ai} Ai */
/** @typedef {import('../src/protocol').Avatar} Avatar */

const STATUS = { planned: '시작 전', in_progress: '진행 중', waiting: '기다리는 중', needs_you: '' }
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']
const VIEW = 'view'
/** 일하는 워커가 없는 작업에 미리 채워 복사하는 글. 항목 카드에 붙여 넣으므로 작업 이름은 넣지 않는다 */
const ASKS = {
  resume: '이 작업을 마지막으로 진행한 지점부터 이어서 해 주세요. 막힌 것이 있으면 무엇이 막혔는지 알려 주세요.',
  report: '이 작업이 지금 어디까지 왔는지, 무엇을 기다리는지, 다음에 무엇을 할지 짧게 보고해 주세요.'
}

/** @template {HTMLElement} T @param {string} id @param {new () => T} type @returns {T} */
function get(id, type) {
  const node = document.getElementById(id)
  if (!(node instanceof type)) throw new Error(`#${id}가 없음`)
  return node
}
const readAt = get('read-at', HTMLElement)
const refreshButton = get('refresh', HTMLButtonElement)
const everySelect = get('every', HTMLSelectElement)
const botSelect = get('bot', HTMLSelectElement)
const projectSelect = get('project', HTMLSelectElement)
const usageBox = get('usage', HTMLElement)
const problem = get('problem', HTMLElement)
const offline = get('offline', HTMLElement)
const openStatus = get('open-status', HTMLElement)
const askingList = get('asking', HTMLElement)
const hiddenAsking = get('hidden-asking', HTMLButtonElement)
const doneToggle = get('done-toggle', HTMLButtonElement)
const doneList = get('done', HTMLElement)
const todayButton = get('today', HTMLButtonElement)
const weekButton = get('week', HTMLButtonElement)

/** @type {Board} */
const EMPTY = { readAt: 0, open: [], waitingChats: [], workingChats: [], chatsUnread: [], done: [], offline: [] }

/** @type {Board | null} */
let board = null
let view = parseView(null)
let wholeWeek = false
/**
 * 답할 곳, 타임라인, 완료할 카드 열기, 덧글·재개 요청·상태 보고 요청 글을 복사하고 열기
 * @typedef {'answer' | 'timeline' | 'card' | 'comment' | 'resume' | 'report'} Action
 */
/** 여는 중인 작업 @type {{ id: string, action: Action } | null} */
let opening = null
/** @typedef {{ id: string, text: string, failed: boolean }} Opened */
/** 마지막으로 누른 결과 @type {Opened | null} */
let opened = null
/** 덧글을 쓰고 있는 작업과 글. 다시 그려도 글이 남게 여기에 둔다 @type {{ id: string, text: string } | null} */
let writing = null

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
  node.setAttribute('aria-label', `${steps.length}단계 중 ${done}단계 끝남`)
  for (const step of steps) {
    const part = el('i', step.state)
    part.title = step.name
    node.append(part)
  }
  return node
}

/** 봇 id마다 한 번 물은 그림. 아직 답이 없거나 찾지 못했으면 null @type {Map<string, Avatar | null>} */
const avatars = new Map()

/** 이름이 바로 옆에 있어 화면 읽기에는 숨긴다 @param {Labels} labels */
function drawAvatar({ bot, botId }) {
  const avatar = botId && avatars.get(botId)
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

/** 처음 보는 봇의 그림만 묻는다. 작업 목록을 기다리게 하지 않고, 오면 다시 그린다 @param {Board} data */
async function loadAvatars(data) {
  const ids = [...data.open, ...data.waitingChats, ...data.workingChats, ...data.done].map(
    ({ labels }) => labels.botId
  )
  const fresh = [...new Set(ids)].filter((id) => id !== null && !avatars.has(id))
  if (!fresh.length) return
  await Promise.all(
    fresh.map(async (id) => {
      if (id === null) return
      avatars.set(id, null)
      avatars.set(id, await orca.plugin.request('avatar.read', { id }).catch(() => null))
    })
  )
  draw()
}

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

/** 작업을 하고 있는 AI와 그 AI의 남은 사용량 @param {Ai} ai @param {number} now */
function drawAi(ai, now) {
  return el('ul', 'ai', ...aiLines(ai, usage, now).map((line) => el('li', '', line)))
}

/** 진행 중인 작업에만 붙이는 회전 표시. 움직임을 줄인 설정에서는 돌지 않는다 */
function spinner() {
  const node = el('span', 'spinner')
  node.setAttribute('role', 'img')
  node.setAttribute('aria-label', '진행 중')
  return node
}

/** @param {Board} data */
function drawSummary(data) {
  const all = summary(data)
  const order = { done: 0, now: 1, left: 2 }
  /** @param {string} value @param {string} label @param {string} [className] */
  const cell = (value, label, className = '') =>
    el('div', '', el('dt', '', label), el('dd', className, value))
  const notes = [
    all.withoutSteps ? `단계가 없는 ${all.withoutSteps}개는 진행률에서 뺐습니다.` : '',
    all.end && all.untimed ? `언제 끝날지 모르는 ${all.untimed}개는 종료 시각에서 뺐습니다.` : ''
  ].filter(Boolean)
  return [
    el(
      'dl',
      '',
      cell(
        all.percent === null ? '-' : `${all.percent}%`,
        all.percent === null ? '단계 기록 없음' : `전체 ${all.steps.length}단계 중 ${all.doneSteps}단계`
      ),
      cell(`${all.restCount}개`, '남은 작업'),
      cell(all.end ?? '-', '모두 끝나는 예상 시각'),
      cell(`${all.askingCount}개`, '내 답을 기다림', all.askingCount ? 'warn' : '')
    ),
    all.steps.length ? bar([...all.steps].sort((a, b) => order[a.state] - order[b.state])) : '',
    notes.length ? el('p', 'note muted', notes.join(' ')) : ''
  ]
}

/** @param {OpenTask} task @param {number} now */
function drawAsking(task, now) {
  const waited = task.askedAt === null ? '' : `${duration((now - task.askedAt) / 60_000)}째`
  return askingBox(
    task,
    task.title,
    '카드 열고 답하기',
    waited,
    true,
    task.question ? el('p', 'question', task.question) : null,
    el('ul', 'facts', fact(...etaText(task, now))),
    drawAi(task.ai, now)
  )
}

/** 질문인지 권한 승인인지, 언제부터인지는 Orca가 알려 주지 않아 적지 않는다 @param {WaitingChat} chat */
function drawWaitingChat(chat) {
  const title = `대화: ${chat.title || '제목 없음'}`
  return askingBox(chat, title, '대화 열기', '', false, el('p', 'question', '대화에서 확인이 필요합니다'))
}

/**
 * @param {OpenTask | WaitingChat} task @param {string} title @param {string} action
 * @param {string} waited @param {boolean} timeline @param {...(HTMLElement | null)} body
 */
function askingBox(task, title, action, waited, timeline, ...body) {
  const canOpen = task.answerAt?.kind === 'item' || task.answerAt?.kind === 'chat'
  const elsewhere = answerText(task.answerAt)
  const box = el(
    'article',
    canOpen ? 'task asking openable' : 'task asking',
    el('div', 'head', el('h3', '', title), el('span', '', waited)),
    el('div', 'labels', ...drawLabels(task.labels)),
    ...body,
    elsewhere ? el('p', 'elsewhere', elsewhere) : null,
    canOpen || timeline
      ? el(
          'div',
          'actions',
          canOpen ? openButton(task.id, title, 'answer', action) : null,
          timeline ? openButton(task.id, title, 'timeline', '타임라인') : null
        )
      : null,
    drawOpened(task.id)
  )
  return onPress(box, (timelineButton) => {
    if (timelineButton) void open(task.id, 'timeline', '타임라인을 열었습니다')
    else if (canOpen) {
      const text = task.answerAt?.kind === 'chat' ? '대화를 열었습니다' : '카드를 열었습니다'
      void open(task.id, 'answer', text)
    }
  })
}

/**
 * 상자 어디를 눌러도 움직이게 한다. 단추를 눌러도 상자까지 전해진다.
 * @param {HTMLElement} box @param {(timelineButton: boolean) => void} press
 */
function onPress(box, press) {
  box.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest('button') : null
    // 글자를 끌어 선택한 것은 누른 것으로 치지 않는다.
    if (!button && getSelection()?.isCollapsed === false) return
    press(button?.dataset.action === 'timeline')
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
  const button = el('button', `open-button ${action}`, busy ? '여는 중' : label)
  button.setAttribute('type', 'button')
  button.setAttribute('aria-label', `${busy ? '여는 중' : label}: ${title}`)
  if (busy) button.setAttribute('aria-disabled', 'true')
  button.dataset.task = id
  button.dataset.action = action
  return button
}

/**
 * 상자나 줄 전체를 대신해 초점을 받는 제목. 눌러도 겉모습은 글자 그대로다
 * @param {OpenTask | import('../src/protocol').DoneTask} task
 */
function titleButton(task) {
  const button = openButton(task.id, task.title, 'timeline', '타임라인')
  button.className = 'title-button'
  button.textContent = task.title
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
  list.replaceChildren(...children)
  if (!held.task) return
  list.querySelectorAll('button').forEach((button) => {
    if (button.dataset.task === held.task && button.dataset.action === held.action) {
      button.focus({ preventScroll: true })
    }
  })
}

/** @param {OpenTask[]} tasks @param {WaitingChat[]} chats @param {number} now */
function drawAskingList(tasks, chats, now) {
  redraw(askingList, [
    ...(tasks.length || chats.length ? [el('h2', '', '내 답을 기다리는 일')] : []),
    ...chats.map(drawWaitingChat),
    ...tasks.map((task) => drawAsking(task, now))
  ])
}

/** @param {OpenTask} task @param {number} now */
function drawTask(task, now) {
  const { steps } = task
  const done = steps.filter((step) => step.state === 'done').length
  const current = steps.filter((step) => step.state === 'now').map((step) => step.name)
  const next = steps.find((step) => step.state === 'left')
  const box = el(
    'article',
    'task',
    el(
      'div',
      'head',
      el('h3', '', task.title),
      openingTimeline(task.id)
        ? el('span', '', '여는 중')
        : steps.length
          ? el('span', '', `${Math.floor((done / steps.length) * 100)}%`)
          : null,
      task.status === 'in_progress' ? spinner() : null
    ),
    el('div', 'labels', ...drawLabels(task.labels)),
    steps.length ? bar(steps) : null,
    el(
      'ul',
      'facts',
      !task.waitsOn && (task.status !== 'in_progress' || !steps.length)
        ? fact('', STATUS[task.status])
        : null,
      steps.length ? null : fact('', '단계 기록 없음'),
      task.waitsOn ? fact('기다리는 것', task.waitsOn) : null,
      current.length ? fact('지금', current.join(', ')) : next ? fact('다음', next.name) : null,
      fact(...etaText(task, now)),
      task.lateMinutes ? fact('', `예상보다 ${duration(task.lateMinutes)} 늦음`, 'warn') : null,
      task.minutes === null ? null : fact('', `${duration(task.minutes)}째`)
    ),
    drawAi(task.ai, now),
    ...taskActions(task, task.commentAt, false),
    drawOpened(task.id)
  )
  return box
}

/**
 * 남은 작업 카드의 단추와 덧글 칸. 상자를 눌러서는 열지 않고 단추로만 연다
 * @param {OpenTask | WorkingChat} task @param {import('../src/protocol').AnswerAt | null} at 덧글과 완료를 할 곳
 * @param {boolean} chat 항목 없는 대화 작업인지. 대시보드와 완료가 없다
 */
function taskActions(task, at, chat) {
  const { id } = task
  const open = writing?.id === id
  const comment = actionButton(id, 'comment', '덧글', '덧글 달기', null, () => {
    writing = open ? null : { id, text: '' }
    draw()
    if (writing) document.querySelector(`textarea[data-task="${CSS.escape(id)}"]`)?.closest('textarea')?.focus()
  })
  comment.setAttribute('aria-expanded', String(open))
  // 워커를 읽지 못한 것은 일하는 AI가 없다는 뜻이 아니라 내지 않는다.
  const idle = !chat && !task.ai.runners.length && !task.ai.unread
  // 한 줄에 놓고, 폭이 모자랄 때만 줄을 바꾼다(.actions의 flex-wrap).
  return [
    el(
      'div',
      'actions',
      actionButton(id, 'timeline', '대시보드', '대시보드 열기', chat ? '대화 작업은 항목이 없어 대시보드가 없습니다' : null),
      comment,
      chat ? null : actionButton(id, 'card', '완료', '완료하기', doneBlocked(at)),
      idle ? actionButton(id, 'resume', '재개 요청', '재개 요청', null, () => void copyComment(id, at, 'resume', ASKS.resume)) : null,
      idle ? actionButton(id, 'report', '상태 보고 요청', '상태 보고 요청', null, () => void copyComment(id, at, 'report', ASKS.report)) : null
    ),
    open ? commentBox(id, at) : null
  ]
}

/**
 * 플러그인은 덧글을 직접 보내지 않는다. 글을 복사하고 붙여 넣을 카드나 대화를 열어 준다
 * @param {string} id @param {import('../src/protocol').AnswerAt | null} at
 */
function commentBox(id, at) {
  const here = at?.kind === 'item' || at?.kind === 'chat'
  const text = el('textarea', 'comment-text')
  text.setAttribute('aria-label', '덧글 내용')
  text.setAttribute('rows', '3')
  text.dataset.task = id
  if (!(text instanceof HTMLTextAreaElement)) throw new Error('textarea')
  text.value = writing?.text ?? ''
  text.addEventListener('input', () => {
    if (writing?.id === id) writing.text = text.value
  })
  const busy = opening?.id === id && opening.action === 'comment'
  const send = el('button', 'open-button comment-send', busy ? '복사하는 중' : here ? '복사하고 열기' : '복사')
  send.setAttribute('type', 'button')
  send.dataset.task = id
  send.dataset.action = 'comment-send'
  if (busy) send.setAttribute('aria-disabled', 'true')
  send.addEventListener('click', () => {
    if (writing?.id === id) void copyComment(id, at, 'comment', writing.text)
  })
  const cancel = el('button', 'open-button', '취소')
  cancel.setAttribute('type', 'button')
  cancel.addEventListener('click', () => {
    writing = null
    draw()
  })
  return el('div', 'comment-box', text, el('div', 'actions', send, cancel))
}

/**
 * @param {string} id @param {Action} action @param {string} label @param {string} name 화면 읽기 이름
 * @param {string | null} blocked 쓸 수 없는 까닭. 툴팁으로 보인다 @param {() => void} [press] 없으면 open을 부른다
 */
function actionButton(id, action, label, name, blocked, press) {
  const busy = opening?.id === id && opening.action === action
  const button = el('button', `open-button ${action}`, busy ? '여는 중' : label)
  button.setAttribute('type', 'button')
  button.setAttribute('aria-label', name)
  // 키보드로도 까닭을 들을 수 있게 disabled 대신 aria-disabled를 쓴다.
  if (blocked) {
    button.setAttribute('aria-disabled', 'true')
    button.title = blocked
    button.setAttribute('aria-description', blocked)
  } else if (busy) button.setAttribute('aria-disabled', 'true')
  button.dataset.task = id
  button.dataset.action = action
  const opened = {
    timeline: '타임라인을 열었습니다',
    card: '카드를 열었습니다. 카드 위쪽 상태 단추에서 「완료」를 고르세요'
  }
  button.addEventListener('click', () => {
    if (blocked || busy) return
    if (press) press()
    else void open(id, action, action === 'card' ? opened.card : opened.timeline)
  })
  return button
}

/** 항목 없이 대화에서 일하는 봇. 덧글 단추로 그 대화를 연다 @param {WorkingChat} chat @param {number} now */
function drawWorkingChat(chat, now) {
  const elsewhere = answerText(chat.answerAt)
  const box = el(
    'article',
    'task',
    el(
      'div',
      'head',
      el('h3', '', chat.title),
      opening?.id === chat.id ? el('span', '', '여는 중') : null,
      spinner()
    ),
    el('div', 'labels', ...drawLabels(chat.labels)),
    el('ul', 'facts', fact('', '대화 작업'), fact('', '단계 기록 없음')),
    drawAi(chat.ai, now),
    elsewhere ? el('p', 'elsewhere', elsewhere) : null,
    ...taskActions(chat, chat.answerAt, true),
    drawOpened(chat.id)
  )
  return box
}

/** @param {Board} data */
function drawDone(data) {
  const today = startOfDay(data.readAt)
  const tasks = data.done.filter((task) => wholeWeek || task.closedAt >= today)
  doneToggle.textContent = `${wholeWeek ? '이번 주' : '오늘'} 끝낸 작업 ${tasks.length}개`
  todayButton.setAttribute('aria-pressed', String(!wholeWeek))
  weekButton.setAttribute('aria-pressed', String(wholeWeek))
  const items = tasks.map((task) => {
    const day = task.closedAt < today ? `${WEEKDAYS[new Date(task.closedAt).getDay()]} ` : ''
    const took = task.minutes === null ? '' : ` · ${duration(task.minutes)} 걸림`
    const when = `${day}${clock(task.closedAt)} 완료${took}`
    const row = el(
      'li',
      '',
      titleButton(task),
      el('div', 'labels', ...drawLabels(task.labels), el('small', '', openingTimeline(task.id) ? '여는 중' : when)),
      drawOpened(task.id)
    )
    return onPress(row, () => void open(task.id, 'timeline', '타임라인을 열었습니다'))
  })
  redraw(doneList, [
    items.length ? el('ul', 'finished', ...items) : el('p', 'muted', '아직 없습니다')
  ])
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

function draw() {
  fillSelect(everySelect, PERIODS, view.every)
  const { bots, projects } = choices(board ?? EMPTY, view)
  fillSelect(botSelect, bots, view.bot)
  fillSelect(projectSelect, projects, view.project)
  if (!board) return

  const shown = filterBoard(board, view)
  const { asking, askingCount, rest, workingChats } = summary(shown)
  const behind = summary(board).askingCount - askingCount
  hiddenAsking.hidden = !behind
  hiddenAsking.textContent = `내 답을 기다리는 일 ${behind}개가 필터에 가려져 있습니다. 필터 풀기`
  offline.hidden = !board.offline.length && !board.chatsUnread.length
  const now = board.readAt
  offline.textContent = [
    ...board.offline.map((computer) => offlineText(computer, now)),
    ...board.chatsUnread.map((name) => `${name}: 확인이 필요한 대화를 다 읽지 못했습니다.`)
  ].join(' ')

  get('summary', HTMLElement).replaceChildren(...drawSummary(shown))
  drawAskingList(asking, shown.waitingChats, now)
  // 덧글을 쓰는 동안 다시 그리면 한글 조합이 끊기므로, 칸을 떠난 뒤 다음에 그린다.
  const typing = document.activeElement instanceof HTMLTextAreaElement && document.activeElement.dataset.task
  if (!typing) redraw(get('rest', HTMLElement), [
    el('h2', '', '남은 작업'),
    ...rest.map((task) => drawTask(task, now)),
    ...workingChats.map((chat) => drawWorkingChat(chat, now)),
    ...(rest.length || workingChats.length ? [] : [el('p', 'muted', '남은 작업이 없습니다')])
  ])
  drawDone(shown)
  get('board', HTMLElement).hidden = false
}

// ---------- AI별 남은 사용량 ----------

/** 아직 읽지 않았으면 null. 새로고침 한 번에 한 번만 읽고, 카드도 이 값을 쓴다 @type {UsageReport | null} */
let usage = null
let readingUsage = false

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
  node.setAttribute('aria-label', percent === null ? '남은 양 확인 불가' : `${value} 남음`)
  return node
}

/** @param {import('./usage.js').Meter} meter */
function drawMeter(meter) {
  // 고리 가운데의 숫자는 남은 비율이다. 쓴 비율로 매긴 「사용량 많음」과 헷갈리지 않게 「남은」을 붙인다.
  const left = meter.percent === null ? '확인 불가' : `남은 ${meter.value}`
  return el(
    'li',
    meter.level,
    ring(meter),
    el(
      'div',
      '',
      el('b', '', `${meter.name} ${left}`),
      meter.word ? el('em', '', meter.word) : null,
      el('small', '', meter.detail)
    )
  )
}

function drawUsage() {
  const groups = usage ? usageGroups(usage, board) : []
  usageBox.hidden = !usage || (!groups.length && !usage.failed)
  if (!usage) return
  const now = Date.now()
  usageBox.replaceChildren(
    el('div', 'usage-head', el('h2', '', 'AI별 남은 사용량'), el('span', 'muted', '이 컴퓨터')),
    ...(groups.length ? [] : [el('p', 'muted', '사용량을 읽지 못했습니다')]),
    ...groups.map(({ name, usage: one }) => {
      const age = one ? ageText(one, now) : ''
      const list = one ? meters(one, now).map(drawMeter) : []
      const note = !one ? '확인 불가(Orca가 사용량을 주지 않음)' : list.length ? age : age || '확인 불가(값 없음)'
      return el(
        'div',
        'ai-usage',
        el('h3', '', name, el('span', 'muted', note)),
        ...(list.length ? [el('ul', age ? 'meters old' : 'meters', ...list)] : [])
      )
    })
  )
}

/** 작업 목록과 따로 읽는다. 실패한 까닭은 worker가 usage.failed로 알린다 */
async function refreshUsage() {
  if (readingUsage) return
  readingUsage = true
  try {
    usage = await orca.plugin.request('usage.read', null)
  } catch {
    if (usage) usage = { ...usage, failed: true }
  }
  readingUsage = false
  drawUsage()
  // 카드의 사용량도 같은 값을 쓴다.
  draw()
}
// 자동 새로고침을 꺼 두어도 풀리는 시각이 지난 값이 지금 값처럼 남지 않게, 읽지 않고 다시 그리기만 한다.
setInterval(drawUsage, 30_000)

// ---------- 새로고침 ----------

let reading = false
let timer = 0
let lastTry = 0

/** 마지막으로 읽은 때부터 주기를 센다 */
function schedule() {
  clearTimeout(timer)
  if (view.every) timer = setTimeout(refresh, Math.max(0, lastTry + view.every * 1000 - Date.now()))
}

async function refresh() {
  if (reading) return
  reading = true
  clearTimeout(timer)
  void refreshUsage()
  refreshButton.textContent = '읽는 중'
  // disabled로 바꾸면 키보드 초점을 잃으므로 쓰지 않는다.
  refreshButton.setAttribute('aria-disabled', 'true')
  try {
    board = await orca.plugin.request('board.read', null)
    readAt.textContent = `${clock(board.readAt)} 갱신`
    problem.hidden = true
    draw()
    // 일하는 AI가 바뀌면 사용량 묶음도 바뀐다.
    drawUsage()
    void loadAvatars(board)
  } catch (error) {
    // 마지막으로 읽은 화면은 그대로 두고 언제 것인지 알린다.
    const last = board ? ` 화면은 ${clock(board.readAt)}에 읽은 것입니다.` : ''
    problem.textContent = `작업을 읽지 못했습니다.${last} (${/** @type {Error} */ (error).message})`
    problem.hidden = false
  }
  reading = false
  refreshButton.textContent = '새로고침'
  refreshButton.removeAttribute('aria-disabled')
  lastTry = Date.now()
  schedule()
}

// ---------- 카드, 대화, 타임라인 열기 ----------

/** @param {string} id @param {Action} action @param {string} text 열었을 때 보일 글 */
async function open(id, action, text) {
  if (opening) return
  opening = { id, action }
  opened = null
  openStatus.textContent = ''
  draw()
  /** @type {Opened} */
  let result
  try {
    if (action === 'timeline') await orca.plugin.request('task.open', { id })
    else if (action === 'card') await orca.plugin.request('card.open', { id })
    else await orca.plugin.request('asking.open', { id })
    // 이미 보고 있던 화면이면 달라지는 것이 없으므로 눌린 것을 글로 알린다.
    result = { id, text, failed: false }
    setTimeout(() => {
      if (opened !== result) return
      opened = null
      draw()
    }, 5000)
  } catch (error) {
    const reason = /** @type {Error} */ (error).message
    result = { id, text: `화면에 띄우지 못했습니다. (${reason})`, failed: true }
  }
  opened = result
  openStatus.textContent = result.text
  opening = null
  draw()
}

/**
 * 글을 복사하고 붙여 넣을 곳을 연다
 * @param {string} id @param {import('../src/protocol').AnswerAt | null} at
 * @param {'comment' | 'resume' | 'report'} action @param {string} text
 */
async function copyComment(id, at, action, text) {
  if (opening) return
  if (!text.trim()) {
    show({ id, text: '덧글을 적어 주세요', failed: true })
    return
  }
  opening = { id, action }
  opened = null
  draw()
  /** @type {Opened} */
  let result
  try {
    const { opened: shown } = await orca.plugin.request('comment.copy', { id, text })
    result = { id, text: copiedText(at, shown), failed: false }
    if (action === 'comment' && writing?.id === id) writing = null
  } catch (error) {
    const reason = /** @type {Error} */ (error).message
    result = { id, text: `복사하지 못했습니다. (${reason})`, failed: true }
  }
  opening = null
  show(result)
}

/** 결과를 상자와 화면 읽기에 알린다 @param {Opened} result */
function show(result) {
  opened = result
  openStatus.textContent = result.text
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
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh()
})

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
