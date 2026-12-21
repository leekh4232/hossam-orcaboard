// 0.9.30 조직 탭 「조직도」. 총괄 → 팀 → 직책 → 직원을 선으로 잇는다. 읽기만 한다.
// 직원 자료는 org.chart(봇 목록·이 컴퓨터 봇의 SOUL.md), 진행 중인 작업은 흐름 보기와 같은 board.read로 읽는다.
// @ts-check
import { connect, request } from './api.js'
import { avatarStore, AVATAR_EVERY_MS, clock, stepPercent } from '../panel/format.js'
import { unfold } from '../panel/office/view.js'
/** @typedef {import('../src/protocol').Board} Board */
/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').Avatar} Avatar */
/** @typedef {import('../src/orgchart').Chart} Chart */
/** @typedef {import('../src/orgchart').ChartBot} ChartBot */

const PERIOD = 30_000
/** 맨 위에 두는 팀 */
const LEAD = '총괄'

const get = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))

/** @type {Chart | null} */
let chart = null
/** @type {Board | null} */
let board = null
let lastRead = 0
let reading = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer
/** 접은 팀·직책 상자와 펼친 직원 칸. 30초마다 다시 그려도 남는다 */
const closed = new Set()
const opened = new Set()

/** 작업에서 온 글은 글자로만 넣는다(innerHTML을 쓰지 않음) @param {string} tag @param {string} className @param {...(Node | string | null)} children */
function el(tag, className, ...children) {
  const node = document.createElement(tag)
  if (className) node.className = className
  for (const child of children) if (child) node.append(child)
  return node
}

/** 작업의 상태 색과 낱말. 색만으로 뜻을 전하지 않게 낱말을 늘 함께 보인다 @param {OpenTask} task */
function stateOf(task) {
  if (task.status === 'needs_you' && !task.answered) return { tone: 'bad', word: '결정 필요' }
  if (task.status === 'waiting') return { tone: 'idle', word: '외부 대기' }
  if (task.status === 'planned') return { tone: 'idle', word: '시작 전' }
  if ((task.lateMinutes ?? 0) > 0) return { tone: 'warn', word: '늦어짐' }
  return { tone: 'ok', word: '진행 중' }
}

/** 봇 id마다 그 봇의 열린 항목(대표 카드는 펼쳐 실제 항목으로 셈) */
function tasksByBot() {
  /** @type {Map<string, OpenTask[]>} */
  const map = new Map()
  for (const task of unfold(board?.open)) {
    const id = task.labels?.botId
    if (id) map.set(id, [...(map.get(id) ?? []), task])
  }
  return map
}

const avatars = avatarStore((id) => /** @type {Promise<Avatar | null>} */ (request('avatar.read', { id })))
setInterval(() => {
  if (!document.hidden) void avatars.load(avatars.known()).then((changed) => changed && draw())
}, AVATAR_EVERY_MS)

/** @param {ChartBot} bot */
function drawAvatar(bot) {
  const avatar = avatars.get(bot.id)
  const node = el('span', 'face')
  node.setAttribute('aria-hidden', 'true')
  if (!avatar) node.append([...bot.name.replace(/^\[[^\]]*\]\s*/, '')][0] ?? '')
  else if ('emoji' in avatar) node.append(avatar.emoji)
  else {
    const image = new Image()
    image.alt = ''
    image.src = avatar.image
    node.append(image)
  }
  return node
}

/** 펼치고 접은 상태를 기억하는 상자 @param {Set<string>} memory @param {boolean} openByDefault @param {string} key @param {string} className @param {Node} summary @param {Node} body */
function fold(memory, openByDefault, key, className, summary, body) {
  const details = /** @type {HTMLDetailsElement} */ (el('details', className, summary, body))
  details.open = openByDefault !== memory.has(key)
  details.addEventListener('toggle', () => {
    if (details.open === openByDefault) memory.delete(key)
    else memory.add(key)
  })
  return details
}

/** @param {ChartBot} bot @param {OpenTask[]} tasks */
function drawCard(bot, tasks, lead = false) {
  const duties =
    bot.duties === null
      ? el('p', 'muted small', '다른 컴퓨터 봇이라 SOUL.md를 읽을 수 없습니다. 그 컴퓨터의 OrcaBoard에서 보세요.')
      : bot.duties.length
        ? el('ul', 'duty', ...bot.duties.map((d) => el('li', '', d)))
        : el('p', 'muted small', 'SOUL.md에서 담당 업무 목록을 찾지 못했습니다.')
  const list = tasks.length
    ? el(
        'ul',
        'list',
        ...tasks.map((task) => {
          const { tone, word } = stateOf(task)
          const percent = stepPercent(task.steps ?? [])
          return el('li', `st-${tone}`, el('b', '', word), ` #${task.number} ${task.title}${percent === null ? '' : ` · ${percent}%`}`)
        })
      )
    : el('p', 'muted small', '진행 중인 작업 없음')
  return el(
    'article',
    lead ? 'card lead' : 'card',
    el('header', '', drawAvatar(bot), el('div', '', el('h3', '', bot.name), el('p', 'where', bot.computer))),
    el('h4', '', '역할'),
    el('p', 'role', bot.role || '적힌 역할 없음'),
    fold(opened, false, bot.id, 'more', el('summary', '', '담당 업무와 진행 중인 작업 ', el('span', '', `${tasks.length}건`)), el('div', '', el('h4', '', '주요 담당 업무'), duties, el('h4', '', '진행 중인 작업'), list))
  )
}

/** @param {ChartBot[]} bots @param {Map<string, OpenTask[]>} work */
const countText = (bots, work) => {
  const n = bots.reduce((sum, b) => sum + (work.get(b.id)?.length ?? 0), 0)
  return `${bots.length}명 · ${n ? `진행 중 ${n}건` : '진행 중 없음'}`
}

/** 팀이나 직책 상자. 누르면 접히고 펼쳐진다 @param {string} key @param {string} kind @param {string} title @param {ChartBot[]} bots @param {Map<string, OpenTask[]>} work @param {Node} inside */
function drawNode(key, kind, title, bots, work, inside) {
  return el('li', 't', fold(closed, true, key, '', el('summary', `node ${kind}`, title, el('span', '', countText(bots, work))), inside))
}

/** @param {Map<string, ChartBot[]>} groups */
const byKey = (groups) => [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'ko'))
/** @param {ChartBot[]} bots @param {(b: ChartBot) => string} key */
function groupBy(bots, key) {
  /** @type {Map<string, ChartBot[]>} */
  const groups = new Map()
  for (const b of [...bots].sort((x, y) => x.name.localeCompare(y.name, 'ko'))) groups.set(key(b), [...(groups.get(key(b)) ?? []), b])
  return groups
}

function draw() {
  if (!chart) return
  const work = tasksByBot()
  const leads = chart.bots.filter((b) => b.team === LEAD)
  const teams = byKey(groupBy(chart.bots.filter((b) => b.team !== LEAD), (b) => b.team))
  const all = chart.bots.flatMap((b) => work.get(b.id) ?? [])
  const words = all.map((task) => stateOf(task).word)
  const parts = [leads.length ? `총괄 ${leads.length}` : '', ...teams.map(([team, bots]) => `${team} ${bots.length}`)].filter(Boolean)
  const tiles = [
    [`${chart.bots.length}명`, `직원 수(${parts.join(', ')})`],
    [`${all.length}건`, '진행 중인 작업'],
    [`${words.filter((w) => w === '결정 필요').length}건`, '주인 결정 대기'],
    [`${words.filter((w) => w === '외부 대기').length}건`, '외부 대기']
  ]
  get('kpi').replaceChildren(...tiles.map(([value, label]) => el('div', '', el('b', '', value), label)))
  get('kpi').hidden = false

  const teamNodes = teams.map(([team, bots]) =>
    drawNode(
      `team:${team}`,
      'team',
      `${team} · ${bots[0].computer}`,
      bots,
      work,
      el('ul', 't', ...byKey(groupBy(bots, (b) => b.position || '직책 없음')).map(([position, people]) =>
        drawNode(`pos:${team}:${position}`, 'pos', position, people, work, el('div', 'stack', ...people.map((b) => drawCard(b, work.get(b.id) ?? []))))
      ))
    )
  )
  const top = el('div', 'leads', ...leads.map((b) => drawCard(b, work.get(b.id) ?? [], true)))
  get('tree').replaceChildren(el('ul', 't', el('li', 't', top, teamNodes.length ? el('ul', 't', ...teamNodes) : null)))
  get('tree').hidden = false

  const offline = board?.offline?.map((c) => c.name) ?? []
  get('meta').replaceChildren(
    el('span', '', `기준 시각 ${clock(board?.readAt ?? chart.readAt)}`),
    el('span', '', '4팀 제외'),
    board ? null : el('span', '', '작업을 아직 읽지 못함'),
    offline.length ? el('span', '', `연결 안 된 컴퓨터(${offline.join(', ')})의 작업은 빠짐`) : null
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
  const [c, b] = await Promise.allSettled([request('org.chart', null), request('board.read', null)])
  const problems = []
  if (c.status === 'fulfilled') chart = c.value
  else problems.push(`봇 목록을 읽지 못했습니다. (${c.reason?.message ?? c.reason})`)
  if (b.status === 'fulfilled') board = b.value
  else problems.push(`작업을 읽지 못했습니다${board ? `. ${clock(board.readAt)}의 내용입니다` : ''}. (${b.reason?.message ?? b.reason})`)
  get('problem').textContent = problems.join(' ')
  if (!chart) get('meta').textContent = ''
  if (chart) void avatars.load(chart.bots.map((bot) => bot.id)).then((changed) => changed && draw())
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
  // 조직 탭에서 「조직도」를 다시 누르면 바로 다시 읽는다.
  reread() {
    if (Date.now() - lastRead > 1000) void read()
  },
  lost(lost) {
    get('lost').hidden = !lost
  }
})
document.addEventListener('visibilitychange', schedule)
void read()
