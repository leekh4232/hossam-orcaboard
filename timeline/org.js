// 0.9.30 조직 탭 「조직도」. 팀 → 직원을 선으로 잇는다. 읽기만 한다. 0.9.31부터 시스템 기본 웹 브라우저로 열린다.
// 0.9.32 처음 읽는 동안 화면 가운데 도는 고리를 보이고, 역할은 문장마다 나눈 블릿으로 짧게 보인다.
// 0.9.34 새 팀 체계: 운영팀 묶음을 맨 위 줄에 두고 그 아래로 다른 팀을 잇는다. 팀 상자는 팀 이름만 보이고 직책 상자는 없다.
// 밝기는 org.css가 브라우저의 색 설정(prefers-color-scheme)으로 정한다.
// 직원 자료는 org.chart(지금 연결된 컴퓨터의 봇 목록), 진행 중인 작업은 흐름 보기와 같은 board.read로 읽는다.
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
/** 팀 순서. 맨 앞 운영팀은 다른 모든 팀을 총괄해 맨 위 줄에 둔다. 여기 없는 팀은 그 뒤에 가나다순 */
const TEAMS = ['운영팀', '개발팀', '교무팀', '기획팀']
const LEAD = TEAMS[0]
/** 팀 안에서 맨 앞에 두는 봇 */
const CHIEF = /ㅣ\s*팀장$/

const get = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))

/** @type {Chart | null} */
let chart = null
/** @type {Board | null} */
let board = null
let lastRead = 0
let reading = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer
/** 접은 팀 상자와 펼친 직원 칸. 30초마다 다시 그려도 남는다 */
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

/** 역할 한 줄에 보일 글자 수. 넘치면 줄이고 「…」를 붙인다 */
const ROLE_CHARS = 40

/** SOUL.md 첫 문단을 짧은 명사형 한 줄로 줄인다. 첫 문장의 첫 마디(「며」·「하고」·「맡고」·「이고」 뒤 공백 앞)만 남기고,
    흔한 끝맺음만 명사형으로 바꾼다: 「을/를 ~하며·하고·합니다·함·한다」→「 ~」, 「을/를 맡으며·맡고·맡습니다·맡음·맡는다」→「 담당」,
    「이며·이고·입니다」→「」. 바꿀 수 없는 모양이면 첫 마디를 그대로 둔다. 요약하지 않고 원문을 자르기만 한다 @param {string} role */
function roleLine(role) {
  const line = role
    .trim()
    .split(/(?<=[.!?。])\s|(?<=며|하고|맡고|이고)\s/)[0]
    .replace(/[.!?。]$/, '')
    .replace(/(?:을|를)?\s+맡(?:으며|고|습니다|음|는다)$/, ' 담당')
    .replace(/(?:을|를)?(\s*\S+?)(?:하며|하고|합니다|함|한다)$/, '$1')
    .replace(/(?:이며|이고|입니다)$/, '')
  return [...line].length > ROLE_CHARS ? `${[...line].slice(0, ROLE_CHARS).join('').trimEnd()}…` : line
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

/** 역할 한 줄. 줄이거나 뺀 글은 마우스를 올리면 전부 보인다 @param {string} role */
function roleText(role) {
  const line = roleLine(role)
  if (!line) return el('p', 'role none', '적힌 역할 없음')
  const text = el('p', 'role', line)
  text.title = role
  return text
}

/** @param {ChartBot} bot @param {OpenTask[]} tasks */
function drawCard(bot, tasks) {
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
    : el('ul', 'list', el('li', 'none', '진행 중인 작업 없음'))
  return el(
    'article',
    'card',
    el('header', '', drawAvatar(bot), el('div', '', el('h3', '', bot.name), el('p', 'where', bot.computer))),
    // 역할과 주요 담당 업무는 모두 SOUL.md 첫 문단(specialty)이라 한 번만 보인다
    el('h4', '', '역할·주요 담당 업무'),
    roleText(bot.role),
    fold(opened, false, bot.id, 'more', el('summary', '', '진행 중인 작업 ', el('span', '', `${tasks.length}건`)), list)
  )
}

/** @param {ChartBot[]} bots @param {Map<string, OpenTask[]>} work */
const countText = (bots, work) => {
  const n = bots.reduce((sum, b) => sum + (work.get(b.id)?.length ?? 0), 0)
  return `${bots.length}명 · ${n ? `진행 중 ${n}건` : '진행 중 없음'}`
}

/** 팀 상자와 그 아래 직원 칸. 누르면 접히고 펼쳐진다. 운영팀은 직원 칸을 가로로 늘어놓고 below(다른 팀)를 그 아래에 잇는다
    @param {string} team @param {ChartBot[]} bots @param {Map<string, OpenTask[]>} work @param {Node | null} below */
function drawTeam(team, bots, work, below = null) {
  const cards = el('div', team === LEAD ? 'stack leads' : 'stack', ...bots.map((b) => drawCard(b, work.get(b.id) ?? [])))
  return el('li', 't', fold(closed, true, `team:${team}`, '', el('summary', 'node team', team, el('span', '', countText(bots, work))), cards), below)
}

/** 팀마다 묶은 봇. 팀은 TEAMS 순서, 그 밖의 팀은 뒤에 가나다순. 팀 안은 팀장 먼저, 나머지 가나다순 @param {ChartBot[]} bots */
function byTeam(bots) {
  const rank = (/** @type {string} */ team) => (TEAMS.includes(team) ? TEAMS.indexOf(team) : TEAMS.length)
  /** @type {Map<string, ChartBot[]>} */
  const groups = new Map()
  const sorted = [...bots].sort((x, y) => Number(CHIEF.test(y.name)) - Number(CHIEF.test(x.name)) || x.name.localeCompare(y.name, 'ko'))
  for (const b of sorted) groups.set(b.team, [...(groups.get(b.team) ?? []), b])
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, 'ko'))
}

function draw() {
  if (!chart) return
  const work = tasksByBot()
  const teams = byTeam(chart.bots)
  const all = chart.bots.flatMap((b) => work.get(b.id) ?? [])
  const words = all.map((task) => stateOf(task).word)
  const parts = teams.map(([team, bots]) => `${team} ${bots.length}`)
  const tiles = [
    [`${chart.bots.length}명`, `직원 수(${parts.join(', ')})`],
    [`${all.length}건`, '진행 중인 작업'],
    [`${words.filter((w) => w === '결정 필요').length}건`, '주인 결정 대기'],
    [`${words.filter((w) => w === '외부 대기').length}건`, '외부 대기']
  ]
  get('kpi').replaceChildren(...tiles.map(([value, label]) => el('div', '', el('b', '', value), label)))
  get('kpi').hidden = false

  // 운영팀이 있으면 맨 위 줄에 두고 나머지 팀을 그 아래에 잇는다. 없으면 팀들을 한 줄에 나란히 둔다
  const lead = teams.find(([team]) => team === LEAD)
  const others = teams.filter(([team]) => team !== LEAD).map(([team, bots]) => drawTeam(team, bots, work))
  const below = others.length ? el('ul', 't', ...others) : null
  get('tree').replaceChildren(lead ? el('ul', 't', drawTeam(LEAD, lead[1], work, below)) : below ?? '')
  get('tree').hidden = false

  get('meta').replaceChildren(
    el('span', '', `기준 시각 ${clock(board?.readAt ?? chart.readAt)}`),
    // replaceChildren은 null을 「null」 글자로 넣어 빈 글자로 둔다
    board ? '' : el('span', '', '작업을 아직 읽지 못함'),
    chart.offline.length ? el('span', '', `연결 안 된 컴퓨터(${chart.offline.join(', ')})의 봇은 뺌`) : '',
    el('span', '', '팀 상자를 누르면 접히고 펼쳐짐')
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
  get('loading').hidden = true
  if (chart) void avatars.load(chart.bots.map((bot) => bot.id)).then((changed) => changed && draw())
  reading = false
  draw()
  schedule()
}

connect({
  lost(lost) {
    get('lost').hidden = !lost
  }
})
document.addEventListener('visibilitychange', schedule)
void read()
