// Orca 내장 브라우저 탭의 대시보드(타임라인) 화면. 읽기만 하고, 보고 있는 작업의 id는 주소와 서버 알림으로 받는다.
// @ts-check
import { connect, request } from './api.js'
import { startAppBar } from '../panel/appbar.js'
import { clock, colorOf, duration, etaText, startOfDay } from '../panel/format.js'
import {
  costParts,
  dollars,
  entryText,
  forecast,
  groupAt,
  groups,
  lanes,
  modelText,
  outcomeText,
  spendingNotes,
  ticks,
  timeScale,
  tokenText,
  verdict
} from './format.js'
/** @typedef {import('../src/protocol').TaskDetail} TaskDetail */
/** @typedef {import('../src/protocol').Spending} Spending */
/** @typedef {import('../src/protocol').Avatar} Avatar */

const PERIOD = 30_000
const SHOWN = 7
const NARROW = 760
const STATUS = { planned: '시작 전', in_progress: '진행 중', waiting: '기다리는 중', needs_you: '답을 기다림' }

const get = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const main = /** @type {HTMLElement} */ (document.querySelector('main'))
const tip = get('tip')

let id = ''
/** 카드의 워커 줄에서 대시보드를 열었으면 그 워커의 dispatch id. 그 막대를 강조한다 */
let focusWorker = ''
/** @type {TaskDetail | null} */
let detail = null
/** 읽는 중이면 null @type {Spending | Error | null} */
let spending = null
/** 펼친 기록 묶음의 시각 @type {Set<number>} */
let opened = new Set()
let showAll = false
let tableOpen = false
let lastRead = 0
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

/** @param {HTMLElement} node @param {number} from @param {number} to 왼쪽 끝에서의 거리(%) */
function place(node, from, to = from) {
  node.style.setProperty('--from', `${from}%`)
  node.style.setProperty('--size', `${Math.max(0, to - from)}%`)
  return node
}

/** 봇 id마다 한 번 물은 그림. 아직 답이 없거나 찾지 못했으면 null @type {Map<string, Avatar | null>} */
const avatars = new Map()
/** 찾지 못한 그림을 물은 시각. 원격 봇은 그 컴퓨터가 꺼졌을 수 있어 5분 뒤 다시 묻는다(0.9.1) @type {Map<string, number>} */
const avatarAsked = new Map()
const AVATAR_RETRY_MS = 5 * 60_000

/** 이름이 바로 옆에 있어 화면 읽기에는 숨긴다 @param {import('../src/protocol').Labels} labels */
function drawAvatar({ bot, botId }) {
  const now = Date.now()
  if (botId && (!avatars.has(botId) || (avatars.get(botId) === null && now - (avatarAsked.get(botId) ?? 0) > AVATAR_RETRY_MS))) {
    avatars.set(botId, null)
    avatarAsked.set(botId, now)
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

// ---------- 요약 ----------

/** 끝난 만큼 채운 고리. 단계가 없으면 점선이다 @param {number | null} percent */
function drawRing(percent) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 96 96')
  svg.setAttribute('aria-hidden', 'true')
  /** @param {string} kind @param {number} share */
  const circle = (kind, share) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    for (const [name, value] of Object.entries({ class: kind, cx: 48, cy: 48, r: 42 })) node.setAttribute(name, String(value))
    if (share < 100) node.setAttribute('pathLength', '100')
    if (share < 100) node.style.strokeDasharray = `${share} 100`
    svg.append(node)
  }
  if (percent === null) circle('none', 100)
  else circle('track', 100)
  if (percent) circle('filled', percent)
  const text = percent === null ? el('strong', 'unknown', '단계 없음') : el('strong', '', `${percent}%`)
  return el('div', 'ring', svg, text)
}

/** @param {TaskDetail} data */
function drawSummary({ task, closedAt, startedAt, readAt, waitedMinutes, ...data }) {
  const done = task.steps.filter(({ state }) => state === 'done').length
  const now = task.steps.filter(({ state }) => state === 'now').map(({ name }) => name)
  /** @param {string} label @param {string | Node} value @param {string} [className] */
  const fact = (label, value, className = '') =>
    el('div', `fact ${className}`, el('span', 'muted', label), el('strong', '', value))

  const count = task.steps.length ? `${task.steps.length}단계 중 ${done}단계 끝남` : closedAt ? '상태' : '지금'
  // 언제 끝날지 모르면 예상 종료 칸을 뺀다(0.8.2)
  const eta = etaText(task, readAt)
  const { ok, text } = verdict({ task, closedAt, startedAt, readAt, waitedMinutes, ...data })
  const state = closedAt ? '끝남' : STATUS[task.status]
  const nodes = [
    drawRing(task.steps.length ? Math.floor((done / task.steps.length) * 100) : null),
    fact(now.length && !closedAt ? `${count}, 지금 하는 단계` : count, (!closedAt && now.join(', ')) || state),
    closedAt
      ? fact('끝난 시각', clock(closedAt), 'time')
      : eta
        ? fact('예상 종료', eta[1], eta[0] ? 'time' : 'long')
        : null,
    fact(
      waitedMinutes >= 0.5 ? `걸린 시간 (답 대기 ${duration(waitedMinutes)} 뺌)` : '걸린 시간',
      task.minutes === null ? (closedAt ? '기록 없음' : '시작 전') : duration(task.minutes),
      'time'
    ),
    fact('확인할 것', el('span', ok ? 'icon ok' : 'icon warn', text), 'long')
  ]
  if (task.waitsOn) nodes.push(el('p', 'wide', el('span', 'muted', '기다리는 것 '), task.waitsOn))
  return nodes.filter((node) => node !== null)
}

// ---------- 시간축 ----------

/** @param {TaskDetail} data */
function drawChart(data) {
  const { readAt, spans, left, waits, workers, timeline, closedAt } = data
  const ahead = forecast(data)
  const scale = timeScale(data, ahead ? Math.max(ahead.to, ...ahead.running, ...ahead.left.map(({ to }) => to)) : readAt)
  const { x } = scale
  const narrow = innerWidth < NARROW

  const grid = el('div', 'grid')
  const axis = el('div', 'axis')
  /** @param {string} className @param {number} from @param {number} to */
  const area = (className, from, to) => {
    const node = el('i', className)
    node.style.left = `${x(from)}%`
    if (to > from) node.style.width = `${x(to) - x(from)}%`
    grid.append(node)
    return node
  }
  if (ahead) area('end', ahead.from, ahead.to)
  for (const { at, label, now } of ticks(scale, readAt, narrow ? 5 : 8, closedAt ? '끝남' : '지금')) {
    const at100 = x(at)
    const text = el('span', now ? 'now' : at100 < 3 ? 'first' : at100 > 97 ? 'last' : '', label)
    text.style.left = `${at100}%`
    axis.append(text)
    if (!now) area('tick', at, at)
  }
  for (const { from, to } of waits) area(to === null ? 'hatch open' : 'hatch', from, to ?? readAt)
  for (const { from, to } of scale.folds) area('fold', from, to)
  if (!closedAt || scale.end > closedAt) area('now', readAt, readAt)

  /** @param {Node | string} name @param {HTMLElement[]} marks @param {string} [className] */
  const row = (name, marks, className = '') =>
    el('div', `row ${className}`, el('div', 'name', name), el('div', 'track', ...marks))
  /** 막대 옆 글. 자리가 없으면 왼쪽이나 막대 안에 둔다 @param {number} from @param {number} to @param {Node[]} body */
  const note = (from, to, ...body) => {
    const node = el('span', 'note', ...body)
    const room = narrow ? 55 : 74
    // 오른쪽에 두면 지금 선을 가리는 글은 왼쪽에 자리가 있으면 왼쪽에 둔다.
    const covers = !closedAt && to < x(readAt) && to + (narrow ? 34 : 20) > x(readAt)
    if (to <= room && !(covers && from >= 100 - room)) node.style.left = `max(${to}%, calc(min(${from}%, 100% - 12px) + 12px))`
    else if (from >= 100 - room) node.style.right = `max(${100 - from}%, 12px)`
    else {
      node.classList.add('inside')
      node.style.right = `calc(${100 - to}% + 6px)`
    }
    return node
  }
  /** @param {string} fill @param {number} from @param {number} to @param {string} text @param {number} at 누르면 펼칠 기록의 시각 */
  const bar = (fill, from, to, text, at) => {
    const node = place(el('button', `bar ${fill}`), x(from), x(to))
    node.setAttribute('type', 'button')
    node.setAttribute('aria-label', `${text}. 기록 펼치기`)
    node.dataset.tip = text
    node.dataset.at = String(at)
    return node
  }

  const rows = el('div', 'rows')
  let running = 0
  for (const span of spans) {
    const { name, estimate, from, end, minutes } = span
    const to = span.to ?? readAt
    const planned = estimate ? ` / 예상 ${duration(estimate)}` : ''
    const late = estimate !== null && minutes - estimate >= 1
    const marks = []
    let last = to
    if (end === 'now' && ahead) {
      last = Math.max(to, ahead.running[running++])
      if (last > to) marks.push(place(el('i', 'bar fill-rest'), x(from), x(last)))
    }
    const state = { now: closedAt ? '끝남 표시 없음' : '진행 중', done: '끝남', changed: '미뤄졌거나 이름이 바뀜' }[end]
    marks.push(
      bar(`fill-${end}`, from, to, `${name}: ${clock(from)}~${end === 'now' && !closedAt ? '' : clock(to)}, ${duration(minutes)}${planned}, ${state}`, span.to ?? from),
      note(x(from), x(last), el('b', late ? 'icon warn' : '', duration(minutes)), el('span', 'muted', planned))
    )
    rows.append(row(end === 'now' && !closedAt ? el('b', '', name) : name, marks))
  }
  left.forEach(({ name, estimate }, at) => {
    const text = estimate ? `예상 ${duration(estimate)}` : '예상 시간 없음'
    const when = ahead?.left[at]
    const marks = when && estimate ? [place(el('i', 'bar fill-left'), x(when.from), x(when.to))] : []
    const spot = when ? [x(when.from), x(when.to)] : [0, 0]
    const label = note(spot[0], spot[1], el('span', 'muted', when ? text : `${closedAt ? '시작 기록 없음' : '시작 전'}, ${text}`))
    if (!when) label.style.left = '0'
    rows.append(row(el('span', 'muted', name), [...marks, label]))
  })

  const total = workers.reduce((sum, { from, to }) => sum + (to ?? readAt) - from, 0) / 60_000
  lanes(workers).forEach((lane, at) => {
    const name = el('span', '', '워커 ', el('span', 'muted', `${workers.length}번 맡김, 모두 ${duration(total)}`))
    const marks = lane.map(({ id: worker, title, from, to, outcome }) => {
      const fill = { failed: 'failed', stopped: 'stopped', succeeded: 'work', running: 'work' }[outcome]
      const text = `${title}: ${clock(from)}~${to === null ? '' : clock(to)}, ${duration(((to ?? readAt) - from) / 60_000)}, ${outcomeText(outcome)}`
      const focused = worker === focusWorker
      return bar(`worker fill-${fill}${focused ? ' focus' : ''}`, from, to ?? readAt, focused ? `${text} (카드에서 고른 워커)` : text, to ?? from)
    })
    rows.append(row(at ? '' : name, marks, at ? 'packed' : 'slim gap'))
  })

  const dots = groups(timeline).map(({ at, list, top }) => {
    const [what, title] = entryText(top)
    const text = `${clock(at)} ${what}: ${title}${list.length > 1 ? ` (함께 ${list.length - 1}건)` : ''}`
    const node = place(el('button', `dot${list.length > 2 ? ' many' : ''}${opened.has(at) ? ' open' : ''}`), x(at))
    node.setAttribute('type', 'button')
    node.setAttribute('aria-label', `${text}. 기록 펼치기`)
    node.dataset.tip = text
    node.dataset.at = String(at)
    return node
  })
  rows.append(row(el('span', '', '기록 ', el('span', 'muted', '누르면 아래에서 펼쳐짐')), dots, 'slim'))

  /** @param {boolean} shown @param {string} key @param {string} text */
  const legend = (shown, key, text) => (shown ? el('span', '', el('i', `key ${key}`), text) : null)
  const ends = new Set(spans.map(({ end }) => end))
  const outcomes = new Set(workers.map(({ outcome }) => outcome))
  const notes = el(
    'div',
    'legend',
    legend(ends.has('done'), 'fill-done', '끝난 단계'),
    legend(ends.has('changed'), 'fill-changed', '미뤄졌거나 이름이 바뀐 단계'),
    legend(ends.has('now'), 'fill-now', closedAt ? '끝남 표시가 없는 단계' : '하고 있는 단계'),
    legend(!!ahead && ends.has('now'), 'fill-rest', '남은 예상'),
    legend(!!ahead && left.length > 0, 'fill-left', '남은 단계'),
    legend(!!ahead, 'end', '예상 종료 범위'),
    legend(workers.length > 0, 'fill-work', '워커'),
    legend(outcomes.has('stopped'), 'fill-stopped', '중단된 워커'),
    legend(outcomes.has('failed'), 'fill-failed', '실패한 워커'),
    legend(waits.length > 0, 'hatch', '답 대기'),
    legend(scale.folds.length > 0, 'fold', `기록이 없어 접은 시간 ${duration(scale.folds.reduce((sum, { from, to }) => sum + to - from, 0) / 60_000)}`)
  )
  const chart = get('chart')
  chart.classList.toggle('few', spans.length + left.length < 5)
  return [el('div', 'plot', grid, axis, rows), notes]
}

// ---------- 이슈, 기록 ----------

/** @param {TaskDetail} data */
function drawIssues({ issues }) {
  // 손볼 것을 먼저, 답을 받은 질문은 뒤에 둔다.
  const settled = (/** @type {TaskDetail['issues'][number]} */ issue) => (issue.kind === 'question' && !issue.open ? 1 : 0)
  return [...issues].sort((a, b) => settled(a) - settled(b)).map((issue) => {
    const at = el('span', 'clock', clock(issue.at))
    if (issue.kind === 'worker_failed') {
      return el('li', '', el('b', 'icon bad', '워커 실패 '), at, el('p', '', issue.title))
    }
    if (issue.kind === 'step_late') {
      const took = `예상 ${duration(issue.estimate)}, 실제 ${duration(issue.minutes)}`
      return el('li', '', el('b', 'icon warn', '예상 넘김 '), el('span', 'muted', took), el('p', '', issue.title))
    }
    const waited = `${duration(issue.minutes)} 기다림`
    if (issue.open) {
      return el('li', '', el('b', 'icon warn', '답을 기다리는 질문 '), el('span', 'muted', waited), el('p', '', issue.title))
    }
    return el(
      'li',
      '',
      el('b', '', '주인에게 물은 것 '),
      at,
      el('span', 'muted', `, ${waited}`),
      el('p', '', issue.title),
      el('p', 'muted', issue.answer === null ? '이 질문에 달린 답 기록 없음' : `답: ${issue.answer}`)
    )
  })
}

/** @param {TaskDetail} data */
function drawLog({ timeline }) {
  const all = groups(timeline).reverse()
  const shown = showAll ? all : all.slice(0, SHOWN)
  const days = new Set(all.map(({ at }) => startOfDay(at))).size
  let day = 0
  const nodes = shown.flatMap(({ at, list, top }) => {
    const [what, title] = entryText(top)
    const box = /** @type {HTMLDetailsElement} */ (document.createElement('details'))
    box.dataset.group = String(at)
    box.open = opened.has(at)
    box.append(
      el(
        'summary',
        '',
        el('span', 'clock', clock(at)),
        el('span', '', el('span', 'muted', `${what} `), title),
        el('span', 'muted more', list.length > 1 ? `함께 ${list.length - 1}건` : '')
      ),
      el(
        'ul',
        'inside-log',
        ...list.map((entry) => {
          const [name, text] = entryText(entry)
          return el('li', '', el('b', '', `${name} `), text, entry.text ? el('p', 'full', entry.text) : null)
        })
      )
    )
    box.addEventListener('toggle', () => {
      if (box.open) opened.add(at)
      else opened.delete(at)
      document.querySelector(`.dot[data-at="${at}"]`)?.classList.toggle('open', box.open)
    })
    const today = startOfDay(at)
    const head = days > 1 && today !== day
    day = today
    const date = new Date(at)
    return head ? [el('p', 'day', `${date.getMonth() + 1}월 ${date.getDate()}일`), box] : [box]
  })
  const more = get('more')
  more.hidden = all.length <= SHOWN
  more.textContent = showAll ? '최근 기록만 보기' : `앞선 기록 ${all.length - SHOWN}묶음 더 보기`
  return nodes
}

/** 막대나 점을 누르면 그 시각의 기록을 펼쳐 보인다 @param {number} at */
function openLog(at) {
  if (!detail) return
  const list = groups(detail.timeline)
  const index = groupAt(list, at)
  const group = list[index]
  if (!group) return
  opened.add(group.at)
  // 최근 것부터 SHOWN개만 보이므로, 그보다 앞선 묶음이면 모두 펼친다.
  showAll ||= index < list.length - SHOWN
  draw()
  const box = document.querySelector(`[data-group="${group.at}"]`)
  box?.scrollIntoView({ block: 'nearest' })
  const summary = box?.querySelector('summary')
  summary?.focus({ preventScroll: true })
}

// ---------- 사용량 ----------

/** @param {Spending} data */
function drawTable({ models }) {
  /** @param {string} name @param {string} tokens @param {string} cost */
  const line = (name, tokens, cost) => {
    const head = el('th', '', name)
    head.setAttribute('scope', 'row')
    return el('tr', '', head, el('td', '', tokens), el('td', '', cost))
  }
  const body = models.flatMap(({ name, tokens, cost }) => {
    const title = el('th', '', modelText(name))
    title.setAttribute('colspan', '3')
    /** @param {string} label @param {keyof import('../src/protocol').Tokens} kind */
    const kind = (label, kind) =>
      tokens[kind] ? line(label, tokens[kind].toLocaleString('ko'), cost ? dollars(cost[kind]) : '알 수 없음') : null
    return [
      el('tr', 'model', title),
      kind('입력', 'input'),
      kind('캐시 쓰기 (5분)', 'write5m'),
      kind('캐시 쓰기 (1시간)', 'write1h'),
      kind('캐시 읽기', 'read'),
      kind('출력', 'output')
    ]
  })
  return el(
    'table',
    '',
    el('thead', 'muted', el('tr', '', el('th', '', '구분'), el('th', '', '토큰'), el('th', '', '추정 요금'))),
    el('tbody', '', ...body)
  )
}

function drawSpending() {
  if (spending === null) return [el('p', 'muted', '사용량을 읽는 중입니다')]
  const again = el('button', '', '다시 읽기')
  again.id = 'read-spending'
  again.addEventListener('click', () => void readSpending())
  if (spending instanceof Error) {
    return [el('p', 'warn', `사용량을 읽지 못했습니다. (${spending.message})`), el('p', '', again)]
  }
  if (!spending.workers) return [el('p', 'muted', '맡긴 워커가 없습니다. 봇이 직접 쓴 양은 작업별로 나눌 수 없습니다.')]
  const { total, parts, tokens } = costParts(spending)
  const notes = spendingNotes(spending).map((text) => el('p', 'warn small', text))
  if (!spending.models.length) return [el('p', 'cost', '알 수 없음'), ...notes, el('p', '', again)]

  const stack = el('div', 'stack')
  stack.setAttribute('role', 'img')
  stack.setAttribute('aria-label', parts.map(({ name, cost }) => `${name} ${dollars(cost)}`).join(', '))
  const list = el('ul', 'parts')
  parts.forEach(({ name, cost }, at) => {
    if (total && cost / total > 0.002) {
      const part = el('i', `cost-${at}`)
      part.style.flex = String(cost)
      part.dataset.tip = `${name} ${dollars(cost)}, ${Math.round((cost / total) * 100)}%`
      stack.append(part)
    }
    list.append(el('li', '', el('span', '', el('i', `key cost-${at}`), name), el('span', '', dollars(cost))))
  })
  const table = /** @type {HTMLDetailsElement} */ (document.createElement('details'))
  table.append(el('summary', 'arrow', '모델별 토큰 표'), drawTable(spending))
  table.open = tableOpen
  table.addEventListener('toggle', () => (tableOpen = table.open))
  return [
    el('p', 'cost', total === null ? '요금 알 수 없음' : `약 ${dollars(total)}`),
    el('p', 'muted', `토큰 ${tokenText(tokens)}, ${spending.models.map(({ name }) => modelText(name)).join(', ')}`),
    ...(total ? [stack, list] : []),
    table,
    ...notes,
    el(
      'p',
      'muted small',
      `API 요금으로 환산한 추정치이며 실제 청구액이 아닙니다. 워커 사용량만 셌고, 봇이 대화에서 쓴 양과 Claude Code의 보조 호출은 빠져 있습니다. 요금표는 Anthropic 공식 문서에서 ${spending.pricedOn}에 확인한 것입니다.`
    ),
    el('p', '', again)
  ]
}

// ---------- 그리기와 읽기 ----------

function draw() {
  if (!detail) return
  const { task, readAt, closedAt, workersUnread } = detail
  // 다시 그려도 초점을 잃지 않게 같은 자리를 찾아 돌려준다.
  const active = document.activeElement
  const box = active?.closest('[data-group]')
  const focus =
    active instanceof HTMLElement
      ? active.id
        ? `#${active.id}`
        : box instanceof HTMLElement
          ? `[data-group="${box.dataset.group}"] summary`
          : active.dataset.tip && active.dataset.at
            ? `.${active.classList[0]}[data-at="${active.dataset.at}"]`
            : null
      : null

  document.title = task.title
  get('title').textContent = task.title
  const date = new Date(closedAt ?? readAt)
  const facts = [
    task.labels.projects.join(', '),
    closedAt ? `${date.getMonth() + 1}월 ${date.getDate()}일 끝남` : STATUS[task.status],
    closedAt ? '' : `${clock(readAt)} 기준`
  ]
  const bot = el('span', `bot color-${colorOf(task.labels.bot)}`, drawAvatar(task.labels), task.labels.bot)
  get('meta').replaceChildren(bot, ...facts.filter(Boolean).map((text) => el('span', '', text)))
  get('summary').replaceChildren(...drawSummary(detail))
  get('chart').replaceChildren(...drawChart(detail))
  const issues = drawIssues(detail)
  if (workersUnread) issues.push(el('li', 'warn', '워커 기록 일부를 읽지 못해 타임라인에서 빠졌을 수 있습니다.'))
  get('issues').hidden = !issues.length
  get('issues').querySelector('ul')?.replaceChildren(...issues)
  get('groups').replaceChildren(...drawLog(detail))
  get('spent').replaceChildren(...drawSpending())
  main.hidden = false
  tip.hidden = true
  if (focus) /** @type {HTMLElement | null} */ (document.querySelector(focus))?.focus({ preventScroll: true })
  // 카드에서 고른 워커는 처음 그릴 때 한 번만 화면 안으로 옮긴다.
  if (focusWorker && !scrolledTo) {
    const bar = document.querySelector('.bar.worker.focus')
    if (bar) {
      bar.scrollIntoView({ block: 'center', inline: 'center' })
      scrolledTo = true
    }
  }
}

/** 고른 워커의 막대로 이미 옮겼는지 */
let scrolledTo = false

async function readSpending() {
  const asked = id
  spending = null
  draw()
  const found = await request('task.usage', { id: asked }).catch((error) => /** @type {Error} */ (error))
  if (asked !== id) return
  spending = found
  draw()
}

function schedule() {
  clearTimeout(timer)
  if (!id || document.hidden || detail?.closedAt) return
  timer = setTimeout(() => void read(), Math.max(0, lastRead + PERIOD - Date.now()))
}

async function read() {
  const asked = id
  lastRead = Date.now()
  try {
    const found = await request('task.read', { id: asked })
    if (asked !== id) return
    detail = found
    get('problem').textContent = ''
  } catch (error) {
    if (asked !== id) return
    const reason = /** @type {Error} */ (error).message
    // 앞서 읽은 것이 있으면 지우지 않고, 낡았다는 것을 함께 알린다.
    get('problem').textContent = detail
      ? `새로 읽지 못해 ${clock(detail.readAt)}의 내용입니다. (${reason})`
      : `읽지 못했습니다. (${reason})`
    if (!detail) get('meta').textContent = ''
  }
  draw()
  schedule()
}

/** @param {string} next @param {string} [worker] 카드의 워커 줄에서 고른 워커 */
function show(next, worker = '') {
  if (!next) return
  if (worker !== focusWorker) {
    focusWorker = worker
    scrolledTo = false
    if (next === id) draw()
  }
  if (next === id) {
    // 같은 작업을 다시 누르면 새로 읽기만 한다.
    if (Date.now() - lastRead > 1000) void read()
    return
  }
  id = next
  detail = null
  spending = null
  opened = new Set()
  showAll = tableOpen = false
  main.hidden = true
  get('title').textContent = '작업 타임라인'
  get('meta').textContent = '읽는 중'
  get('problem').textContent = ''
  scrollTo(0, 0)
  void read().then(() => {
    if (id === next && detail) void readSpending()
  })
}

// 브라우저의 색 설정(prefers-color-scheme)을 따른다.
const dark = matchMedia('(prefers-color-scheme: dark)')
const paint = () => document.documentElement.classList.toggle('dark', dark.matches)
dark.addEventListener('change', paint)
paint()

// 이미 열린 탭에서 다른 작업의 대시보드를 누르면 서버가 알린다. 새로고침해도 그 작업이 보이게 주소도 바꾼다.
// 0.9.0 오른쪽 위 이름·버전과 업데이트 상태. 누르면 지금 확인한다
const appBarBox = document.getElementById('app-bar')
if (appBarBox) startAppBar(appBarBox, (name) => (name === 'update.check' ? request('update.check', null) : request('app.info', null)))

connect({
  show(next, worker) {
    const url = new URL(location.href)
    url.searchParams.set('id', next)
    if (worker) url.searchParams.set('worker', worker)
    else url.searchParams.delete('worker')
    history.replaceState(null, '', url)
    show(next, worker)
  },
  lost(lost) {
    get('lost').hidden = !lost
  }
})
show(new URL(location.href).searchParams.get('id') ?? '', new URL(location.href).searchParams.get('worker') ?? '')

// ---------- 조작 ----------

addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing) tip.hidden = true
})
get('more').addEventListener('click', () => {
  showAll = !showAll
  draw()
})
get('chart').addEventListener('click', (event) => {
  const mark = event.target instanceof Element ? event.target.closest('[data-at]') : null
  if (mark instanceof HTMLElement) openLog(Number(mark.dataset.at))
})
document.addEventListener('visibilitychange', schedule)

let width = innerWidth
addEventListener('resize', () => {
  if (innerWidth < NARROW !== width < NARROW) draw()
  width = innerWidth
})

/** 막대에 올리거나 초점을 두면 이름과 시간을 보인다 @param {Event} event */
function showTip(event) {
  const mark = event.target instanceof Element ? event.target.closest('[data-tip]') : null
  if (!(mark instanceof HTMLElement) || (event.type === 'focusin' && !mark.matches(':focus-visible'))) {
    tip.hidden = true
    return
  }
  tip.textContent = mark.dataset.tip ?? ''
  tip.hidden = false
  const spot = mark.getBoundingClientRect()
  const size = tip.getBoundingClientRect()
  tip.style.left = `${Math.max(8, Math.min(spot.left + spot.width / 2 - size.width / 2, innerWidth - size.width - 8))}px`
  tip.style.top = `${spot.top - size.height - 6 < 8 ? spot.bottom + 6 : spot.top - size.height - 6}px`
}
document.addEventListener('pointerover', showTip)
document.addEventListener('focusin', showTip)
document.addEventListener('focusout', () => (tip.hidden = true))
