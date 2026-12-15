// 「남은 작업」 전체를 선행 순서의 열로 놓은 흐름 보기. 읽기만 하고, 모든 봇의 남은 작업을 보드와 같은 자료로 그린다.
// @ts-check
import { connect, request } from './api.js'
import { clock, colorOf, columnTitle, flowColumns } from '../panel/format.js'
/** @typedef {import('../src/protocol').Board} Board */
/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').Avatar} Avatar */

// 대시보드와 같은 주기로 다시 읽고, 숨겨진 동안은 읽지 않는다.
const PERIOD = 30_000
const STATUS = { planned: '시작 전', in_progress: '진행 중', waiting: '기다리는 중', needs_you: '내 답을 기다림' }
const SVG = 'http://www.w3.org/2000/svg'

const get = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const main = get('flow')

/** @type {Board | null} */
let board = null
let lastRead = 0
let reading = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer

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

/** 봇 id마다 한 번 물은 그림. 아직 답이 없거나 찾지 못했으면 null @type {Map<string, Avatar | null>} */
const avatars = new Map()

/** @param {import('../src/protocol').Labels} labels */
function drawAvatar({ bot, botId }) {
  if (botId && !avatars.has(botId)) {
    avatars.set(botId, null)
    request('avatar.read', { id: botId }).then((found) => {
      avatars.set(botId, found)
      if (found) draw()
    }, () => undefined)
  }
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

/** 상태 줄. 진행 중이면 패널 카드처럼 도는 표시와 진행률을 붙인다 @param {OpenTask} task */
function drawState(task) {
  const { steps } = task
  const done = steps.filter((step) => step.state === 'done').length
  const percent = steps.length && task.status === 'in_progress' ? ` · ${Math.floor((done / steps.length) * 100)}%` : ''
  let spin = null
  if (task.status === 'in_progress') {
    spin = el('span', 'spinner')
    spin.setAttribute('aria-hidden', 'true')
  }
  const state = el('p', 'state', spin, `${STATUS[task.status]}${percent}`)
  // 카드는 짧게 두고, 무엇을 기다리는지는 마우스를 올리면 보인다.
  if (task.waitsOn) state.title = `기다리는 것: ${task.waitsOn}`
  return state
}

/** @param {OpenTask} task */
function drawCard(task) {
  const { bot, projects } = task.labels
  const card = el(
    'article',
    task.status === 'needs_you' ? 'card asking' : 'card',
    el('h3', '', task.title),
    el(
      'div',
      'labels',
      el('span', `label bot color-${colorOf(bot)}`, drawAvatar(task.labels), bot),
      ...projects.map((name) => el('span', 'label', name))
    ),
    drawState(task)
  )
  card.dataset.id = task.id
  return card
}

function draw() {
  if (!board) return
  const { columns, links } = flowColumns(board.open)
  get('meta').textContent = `모든 봇의 남은 작업 ${board.open.length}개 · ${clock(board.readAt)} 기준`
  main.hidden = false
  if (!columns.length) {
    main.replaceChildren(el('p', 'muted empty', '남은 작업이 없습니다'))
    return
  }
  const left = main.scrollLeft
  const row = el(
    'div',
    'columns',
    ...columns.map((tasks, index) =>
      el('section', 'column', el('h2', '', columnTitle(index, columns.length)), el('div', 'stack', ...tasks.map(drawCard)))
    )
  )
  const wires = document.createElementNS(SVG, 'svg')
  wires.setAttribute('class', 'wires')
  wires.setAttribute('aria-hidden', 'true')
  row.prepend(wires)
  main.replaceChildren(row)
  main.scrollLeft = left
  drawWires(row, wires, links)
}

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
      ? `새로 읽지 못해 ${clock(board.readAt)}의 내용입니다. (${reason})`
      : `읽지 못했습니다. (${reason})`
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
  // 패널에서 「흐름 보기」를 다시 누르면 바로 다시 읽는다.
  reread() {
    if (Date.now() - lastRead > 1000) void read()
  },
  lost(lost) {
    get('lost').hidden = !lost
  }
})
document.addEventListener('visibilitychange', schedule)
// 폭이 바뀌면 카드 자리가 바뀌므로 선만 다시 긋는다.
addEventListener('resize', () => {
  const row = main.querySelector('.columns')
  const wires = row?.querySelector('.wires')
  if (row instanceof HTMLElement && wires instanceof SVGSVGElement && board) drawWires(row, wires, flowColumns(board.open).links)
})
void read()
