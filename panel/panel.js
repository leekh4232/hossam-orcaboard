// @ts-check
import { clock, duration, etaText, startOfDay, summary } from './format.js'
/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').Board} Board */

const REFRESH_MS = 30_000
const STATUS = { planned: '시작 전', in_progress: '진행 중', waiting: '기다리는 중', needs_you: '' }
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

const root = /** @type {HTMLElement} */ (document.getElementById('board'))
const offline = /** @type {HTMLElement} */ (document.getElementById('offline'))
const status = /** @type {HTMLElement} */ (document.getElementById('status'))

/** @type {Board | null} */
let board = null
let wholeWeek = false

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

/** @param {string} label @param {string} value @param {string} [className] */
function fact(label, value, className = '') {
  return el('li', className, label ? `${label} ` : '', label ? el('strong', '', value) : value)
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
      'summary',
      cell(
        all.percent === null ? '-' : `${all.percent}%`,
        all.percent === null ? '단계 기록 없음' : `전체 ${all.steps.length}단계 중 ${all.doneSteps}단계`
      ),
      cell(`${all.rest.length}개`, '남은 작업'),
      cell(all.end ?? '-', '모두 끝나는 예상 시각'),
      cell(`${all.asking.length}개`, '내 답을 기다림', all.asking.length ? 'warn' : '')
    ),
    all.steps.length ? bar([...all.steps].sort((a, b) => order[a.state] - order[b.state])) : null,
    notes.length ? el('p', 'note muted', notes.join(' ')) : null
  ]
}

/** @param {OpenTask} task @param {number} now */
function drawAsking(task, now) {
  const waited = task.askedAt === null ? '' : `${duration((now - task.askedAt) / 60_000)}째`
  return el(
    'article',
    'task asking',
    el('div', 'head', el('h3', '', task.title), el('span', '', waited)),
    task.question ? el('p', 'question', task.question) : null,
    el('ul', 'facts', fact(...etaText(task, now)), fact('', task.who))
  )
}

/** @param {OpenTask} task @param {number} now */
function drawTask(task, now) {
  const { steps } = task
  const done = steps.filter((step) => step.state === 'done').length
  const current = steps.filter((step) => step.state === 'now').map((step) => step.name)
  const next = steps.find((step) => step.state === 'left')
  return el(
    'article',
    'task',
    el(
      'div',
      'head',
      el('h3', '', task.title),
      steps.length ? el('span', '', `${Math.floor((done / steps.length) * 100)}%`) : null
    ),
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
      task.minutes === null ? null : fact('', `${duration(task.minutes)}째`),
      fact('', task.who)
    )
  )
}

/** @param {Board} data */
function drawDone(data) {
  const today = startOfDay(data.readAt)
  const tasks = data.done.filter((task) => wholeWeek || task.closedAt >= today)
  /** @param {string} label @param {boolean} week */
  const choice = (label, week) => {
    const button = el('button', '', label)
    button.setAttribute('aria-pressed', String(wholeWeek === week))
    button.addEventListener('click', () => {
      wholeWeek = week
      draw()
    })
    return button
  }
  const period = el('div', 'period', choice('오늘', false), choice('이번 주', true))
  period.setAttribute('role', 'group')
  period.setAttribute('aria-label', '기간')
  return [
    el(
      'div',
      'done-head',
      el('h2', '', `${wholeWeek ? '이번 주' : '오늘'} 끝낸 작업 ${tasks.length}개`),
      period
    ),
    tasks.length
      ? el(
          'ul',
          'finished',
          ...tasks.map((task) => {
            const day = task.closedAt < today ? `${WEEKDAYS[new Date(task.closedAt).getDay()]} ` : ''
            const took = task.minutes === null ? '' : ` · ${duration(task.minutes)} 걸림`
            return el(
              'li',
              '',
              task.title,
              el('small', '', `${day}${clock(task.closedAt)} 완료${took}`)
            )
          })
        )
      : el('p', 'muted', '아직 없습니다')
  ]
}

function draw() {
  if (!board) return
  const now = board.readAt
  const { asking, rest } = summary(board)
  const focused = root.contains(document.activeElement)
  root.replaceChildren(
    ...[
      ...drawSummary(board),
      asking.length ? el('h2', '', '내 답을 기다리는 일') : null,
      ...asking.map((task) => drawAsking(task, now)),
      el('h2', '', '남은 작업'),
      ...rest.map((task) => drawTask(task, now)),
      rest.length ? null : el('p', 'muted', '남은 작업이 없습니다'),
      ...drawDone(board)
    ].filter((node) => node !== null)
  )
  // 다시 그려도 키보드 초점은 기간 단추에 남긴다.
  const pressed = focused && root.querySelector('.period [aria-pressed="true"]')
  if (pressed instanceof HTMLElement) pressed.focus()
  offline.hidden = !board.offline.length
  offline.textContent = board.offline.map((name) => `${name}: 연결 안 됨`).join(', ')
}

async function refresh() {
  try {
    board = await orca.plugin.request('board.read', null)
    draw()
    status.className = 'muted'
    status.textContent = `${clock(board.readAt)} 갱신, 30초마다`
  } catch (error) {
    // 마지막으로 읽은 화면은 그대로 두고 언제 것인지 알린다.
    if (!board) root.replaceChildren()
    status.className = 'warn'
    const last = board ? ` 화면은 ${clock(board.readAt)}에 읽은 것입니다.` : ''
    status.textContent = `작업을 읽지 못했습니다.${last} 30초 뒤 다시 읽습니다. (${/** @type {Error} */ (error).message})`
  }
  setTimeout(refresh, REFRESH_MS)
}

void refresh()
