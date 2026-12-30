// 「남은 작업」 전체를 선행 순서의 열로 놓은 흐름 보기. 읽기만 하고, 모든 봇의 남은 작업을 보드와 같은 자료로 그린다.
// 카드를 누르면 그 카드를 고르고(0.8.6), 이어진 선행·후속과 그 사이 선만 밝게 두고 고른 카드를 제자리에서 펼친다.
// 이 화면에서 다른 화면을 여는 것은 상세의 「대시보드」·「채팅」 단추뿐이다.
// 0.9.39 주소에 computer가 있으면 그 컴퓨터 봇의 작업만 보인다(작업 현황의 「서버 대시보드」).
// @ts-check
import { connect, request } from './api.js'
import { avatarStore, AVATAR_EVERY_MS, cardPress, clock, colorOf, columnTitle, duration, flowColumns, flowLinked, flowLoose, nowText, workerLines } from '../panel/format.js'
import { aiName } from '../panel/usage.js'
import { holdFocus } from '../panel/screen.js'
import { unfold } from '../panel/office/view.js'
import { tr } from '../panel/i18n.js'
/** @typedef {import('../src/protocol').Board} Board */
/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').Avatar} Avatar */

// 대시보드와 같은 주기로 다시 읽고, 숨겨진 동안은 읽지 않는다.
const PERIOD = 30_000
const STATUS = { planned: tr`시작 전`, in_progress: tr`진행 중`, waiting: tr`기다리는 중`, needs_you: tr`내 답을 기다림` }
const SVG = 'http://www.w3.org/2000/svg'

const get = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const main = get('flow')

/** @type {Board | null} */
let board = null
let lastRead = 0
let reading = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer
/** 고른 작업. 다시 읽어도 남고, 목록에서 사라지면 푼다 @type {string | null} */
let selected = null
/** @typedef {'chat' | 'task'} Opens 「채팅」, 「대시보드」 */
/** 상세의 단추를 누른 작업과 보일 글. 실패하면 까닭을 적는다 @type {{ id: string, what: Opens, text: string, busy: boolean } | null} */
let opened = null
/** 이 컴퓨터의 작업만 보인다. 빈 글이면 모든 봇 */
const query = new URL(location.href).searchParams
const computer = query.get('computer') ?? ''
/** 0.9.62 다른 컴퓨터가 부탁해 이 화면을 띄운 컴퓨터 자신을 보면 here. 자기 작업에는 컴퓨터 이름이 없다 */
const shownOn = query.has('here') ? null : computer
/** 다른 컴퓨터에서 보는 화면. 「채팅」은 화면을 띄운 컴퓨터에 열리므로 두지 않는다 */
const away = query.has('away')

/** 화면에 놓을 작업 @param {Board} from @returns {import('../panel/format.js').FlowTask[]} */
function shownTasks(from) {
  // 0.9.53 항목 없이 맡긴 워커와 대화도 작업 현황처럼 보인다. 항목만 그리면 항목을 쓰지 않는 봇의 일이 하나도 나오지 않는다
  const loose = flowLoose(from)
  // 이 컴퓨터의 대표 카드에 묶인 그 서버의 실행 항목도 보이게 대표 카드를 펼쳐서 거른다
  if (computer) return [...unfold(from.open), ...loose].filter((task) => task.ai.computer === shownOn)
  // 대표 카드에 묶인 실행 항목이 답을 기다려 따로 나온 카드(rep)는 대표 카드로 이미 세므로 뺀다
  return [...from.open.filter((task) => !task.rep), ...loose]
}

/**
 * 작업에서 온 글은 글자로만 넣는다(innerHTML을 쓰지 않음).
 * @param {string} tag @param {string} className @param {...(Node | string | null)} children
 */
function el(tag, className, ...children) {
  const node = document.createElement(tag)
  if (className) node.className = className
  for (const child of children) if (child) node.append(child)
  return node
}

/** 봇 id마다 물은 그림. 30초마다 다시 물어 바뀌면 다시 그린다(0.9.2) */
const avatars = avatarStore((id) => /** @type {Promise<Avatar | null>} */ (request('avatar.read', { id })))
/** @param {(string | null)[]} ids */
const loadAvatars = (ids) => void avatars.load(ids).then((changed) => changed && draw())

// 한 번 보인 봇은 화면이 보이는 동안 30초마다 다시 묻는다(작업이 끝나 읽기를 멈춘 뒤에도)
setInterval(() => {
  if (!document.hidden) loadAvatars(avatars.known())
}, AVATAR_EVERY_MS)

/** @param {import('../src/protocol').Labels} labels */
function drawAvatar({ bot, botId }) {
  if (botId && !avatars.known().includes(botId)) loadAvatars([botId])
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

/** 상태 줄. 진행 중이면 패널 카드처럼 도는 표시와 진행률을 붙인다 @param {import('../panel/format.js').FlowTask} task */
function drawState(task) {
  const { steps } = task
  const done = steps.filter((step) => step.state === 'done').length
  const percent = steps.length && task.status === 'in_progress' ? ` · ${Math.floor((done / steps.length) * 100)}%` : ''
  let spin = null
  if (task.status === 'in_progress') {
    spin = el('span', 'spinner')
    spin.setAttribute('aria-hidden', 'true')
  }
  // 0.9.6 「답했음」으로 내린 카드는 패널의 남은 작업 카드와 같은 글을 쓴다
  const state = el('p', 'state', spin, `${task.answered ? tr`답함, 봇 처리 대기` : (task.stateText ?? STATUS[task.status])}${percent}`)
  // 카드는 짧게 두고, 무엇을 기다리는지는 마우스를 올리면 보인다.
  if (task.waitsOn) state.title = tr`기다리는 것: ${task.waitsOn}`
  return state
}

/** @param {OpenTask} task @param {Set<string> | null} lit 고른 작업과 이어진 작업. 고르지 않았으면 null */
function drawCard(task, lit) {
  const { bot, projects } = task.labels
  const open = task.id === selected
  const classes = ['card', task.status === 'needs_you' && !task.answered ? 'asking' : '', lit && !lit.has(task.id) ? 'dim' : '']
  const card = el(
    'article',
    classes.filter(Boolean).join(' '),
    el('h3', '', task.title),
    el(
      'div',
      'labels',
      el('span', `label bot color-${colorOf(bot)}`, drawAvatar(task.labels), bot),
      ...projects.map((name) => el('span', 'label', name))
    ),
    drawState(task),
    open ? drawDetail(task) : null
  )
  card.dataset.id = task.id
  // 키보드로도 고를 수 있게 한다. 모양은 바꾸지 않는다
  card.tabIndex = 0
  card.setAttribute('role', 'button')
  card.setAttribute('aria-expanded', String(open))
  return card
}

/** 상세의 한 구역. 내용이 없으면 구역째 뺀다 @param {string} title @param {...(Node | null)} body */
function part(title, ...body) {
  const filled = body.filter(Boolean)
  return filled.length ? el('section', 'part', el('h4', '', title), ...filled) : null
}

const STEP_MARK = { done: tr`끝남`, now: tr`하는 중`, left: tr`남음` }

/**
 * 고른 카드 아래로 펼치는 상세. 단계, 지금 하는 일, 기다리는 것, 워커, 「대시보드」·「채팅」 단추 순이고 값이 없는 줄과 구역은 뺀다
 * @param {OpenTask} task
 */
function drawDetail(task) {
  const now = Date.now()
  const steps = task.steps.length
    ? el(
        'ol',
        'steps',
        ...task.steps.map((step) => {
          const mark = el('span', `mark ${step.state}`)
          mark.setAttribute('role', 'img')
          mark.setAttribute('aria-label', STEP_MARK[step.state])
          mark.title = STEP_MARK[step.state]
          return el(
            'li',
            step.state,
            mark,
            el('span', 'step-name', step.name),
            step.estimate === null ? null : el('span', 'estimate', duration(step.estimate))
          )
        })
      )
    : null
  const doing = nowText(task.steps)
  const waits = task.waitsOn ? [tr`기다리는 것`, task.waitsOn] : task.question ? [tr`물은 것`, task.question] : null
  const facts = [doing, waits].flatMap((pair) => (pair ? [el('li', '', `${pair[0]} `, el('strong', '', pair[1]))] : []))
  const workers = task.workers.length
    ? el(
        'ul',
        'workers',
        ...task.workers.map((worker) => {
          const { tone, state, meta } = workerLines(worker, now, aiName)
          // timeline.css의 .dot(타임라인 점)과 겹치지 않게 이름을 따로 둔다
          const dot = el('span', `tone-dot ${tone}`)
          dot.setAttribute('aria-hidden', 'true')
          return el(
            'li',
            tone,
            el('div', 'w1', dot, el('strong', 'worker-name', worker.title), el('span', 'when', state)),
            meta ? el('div', 'w2', meta) : null
          )
        })
      )
    : null
  return el(
    'div',
    'detail',
    part(tr`단계`, steps),
    facts.length ? el('ul', 'facts', ...facts) : null,
    part(tr`워커 ${task.workers.length}`, workers),
    drawActions(task)
  )
}

const OPENS = { chat: tr`채팅`, task: tr`대시보드` }

/** 작업의 타임라인과 맡은 봇의 대화를 여는 단추. 「채팅」은 패널 카드처럼 이 컴퓨터에서 열 수 있는 작업에만 둔다 @param {OpenTask} task */
function drawActions(task) {
  const mine = opened?.id === task.id ? opened : null
  /** @param {Opens} what */
  const button = (what) => {
    const busy = mine?.busy && mine.what === what
    const node = el('button', 'open', busy ? tr`여는 중` : OPENS[what])
    node.setAttribute('type', 'button')
    node.dataset.action = what
    if (mine?.busy) node.setAttribute('disabled', '')
    return node
  }
  return el(
    'div',
    'actions',
    button('task'),
    !away && cardPress(undefined, task.chatAt) === 'chat' ? button('chat') : null,
    mine && !mine.busy ? el('p', 'muted said', mine.text) : null
  )
}

/** @param {string} id @param {Opens} what */
async function open(id, what) {
  if (opened?.busy) return
  opened = { id, what, text: '', busy: true }
  draw()
  /** @type {NonNullable<typeof opened>} */
  let result
  try {
    await request(`${what}.open`, { id })
    result = { id, what, text: tr`${OPENS[what]} 화면을 열었습니다.`, busy: false }
    setTimeout(() => {
      if (opened !== result) return
      opened = null
      draw()
    }, 5000)
  } catch (error) {
    result = { id, what, text: tr`${OPENS[what]} 화면을 열지 못했습니다. (${/** @type {Error} */ (error).message})`, busy: false }
  }
  opened = result
  draw()
}

function draw() {
  if (!board) return
  const tasks = shownTasks(board)
  const { columns, links } = flowColumns(tasks)
  // 고른 작업이 목록에서 사라졌으면 고름을 푼다.
  if (selected && !tasks.some(({ id }) => id === selected)) selected = null
  const lit = selected ? flowLinked(links, selected) : null
  get('meta').textContent = tr`${computer || tr`모든 봇`}의 남은 작업 ${tasks.length}개 · ${clock(board.readAt)} 기준`
  main.hidden = false
  if (!columns.length) {
    const offline = board.offline.some(({ name }) => name === shownOn)
    main.replaceChildren(el('p', 'muted empty', offline ? tr`${computer} 연결이 끊겨 작업을 읽지 못했습니다` : tr`남은 작업이 없습니다`))
    return
  }
  const left = main.scrollLeft
  const restore = holdFocus(main)
  const row = el(
    'div',
    'columns',
    ...columns.map((tasks, index) =>
      el('section', 'column', el('h2', '', columnTitle(index, columns.length)), el('div', 'stack', ...tasks.map((task) => drawCard(task, lit))))
    )
  )
  const wires = document.createElementNS(SVG, 'svg')
  wires.setAttribute('class', 'wires')
  wires.setAttribute('aria-hidden', 'true')
  row.prepend(wires)
  main.replaceChildren(row)
  main.scrollLeft = left
  restore()
  drawWires(row, wires, links)
}

/** 카드를 누르면 고르고, 같은 카드나 카드 없는 곳을 누르면 푼다 @param {string | null} id */
function choose(id) {
  selected = id === null || id === selected ? null : id
  draw()
}

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null
  const button = /** @type {HTMLElement | null} */ (target?.closest('button[data-action]') ?? null)
  if (button) {
    const id = /** @type {HTMLElement | null} */ (button.closest('.card'))?.dataset.id
    if (id) void open(id, /** @type {Opens} */ (button.dataset.action))
    return
  }
  // 글자를 끌어 선택한 것은 누른 것으로 치지 않는다.
  if (getSelection()?.isCollapsed === false) return
  const card = /** @type {HTMLElement | null} */ (target?.closest('.card') ?? null)
  if (card) choose(card.dataset.id ?? null)
  else if (selected) choose(null)
})
document.addEventListener('keydown', (event) => {
  const target = event.target instanceof HTMLElement ? event.target : null
  if (!target?.classList.contains('card') || (event.key !== 'Enter' && event.key !== ' ')) return
  event.preventDefault()
  choose(target.dataset.id ?? null)
  main.querySelector(`.card[data-id="${CSS.escape(target.dataset.id ?? '')}"]`)?.closest('article')?.focus()
})

/**
 * 선행 카드의 오른쪽 가운데에서 기다리는 카드의 왼쪽 가운데로 곡선을 긋는다. 카드 자리는 그린 뒤에야 알 수 있다
 * @param {HTMLElement} row @param {SVGSVGElement} wires @param {{ from: string, to: string }[]} links
 */
function drawWires(row, wires, links) {
  const base = row.getBoundingClientRect()
  /** @param {string} id */
  const box = (id) => row.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect()
  wires.setAttribute('width', String(row.scrollWidth))
  wires.setAttribute('height', String(row.scrollHeight))
  const lit = selected ? flowLinked(links, selected) : null
  wires.replaceChildren(
    ...links.flatMap(({ from, to }) => {
      const a = box(from)
      const b = box(to)
      if (!a || !b) return []
      const x1 = a.right - base.left
      const y1 = a.top + a.height / 2 - base.top
      const x2 = b.left - base.left
      const y2 = b.top + b.height / 2 - base.top
      const mid = (x1 + x2) / 2
      const path = document.createElementNS(SVG, 'path')
      path.setAttribute('d', `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`)
      if (lit && !(lit.has(from) && lit.has(to))) path.setAttribute('class', 'dim')
      return [path]
    })
  )
}

function schedule() {
  clearTimeout(timer)
  if (document.hidden) return
  timer = setTimeout(() => void read(), Math.max(0, lastRead + PERIOD - Date.now()))
}

async function read() {
  if (reading) return
  reading = true
  lastRead = Date.now()
  try {
    board = await request('board.read', null)
    get('problem').textContent = ''
  } catch (error) {
    const reason = /** @type {Error} */ (error).message
    // 앞서 읽은 것이 있으면 지우지 않고, 낡았다는 것을 함께 알린다.
    get('problem').textContent = board
      ? tr`새로 읽지 못해 ${clock(board.readAt)}의 내용입니다. (${reason})`
      : tr`읽지 못했습니다. (${reason})`
    if (!board) get('meta').textContent = ''
  }
  reading = false
  draw()
  schedule()
}

// 브라우저의 색 설정(prefers-color-scheme)을 따른다.
const dark = matchMedia('(prefers-color-scheme: dark)')
const paint = () => document.documentElement.classList.toggle('dark', dark.matches)
dark.addEventListener('change', paint)
paint()

connect({
  lost(lost) {
    get('lost').hidden = !lost
  }
})
document.addEventListener('visibilitychange', schedule)
// 폭이 바뀌면 카드 자리가 바뀌므로 선만 다시 긋는다.
addEventListener('resize', () => {
  const row = main.querySelector('.columns')
  const wires = row?.querySelector('.wires')
  if (row instanceof HTMLElement && wires instanceof SVGSVGElement && board) drawWires(row, wires, flowColumns(shownTasks(board)).links)
})
void read()
