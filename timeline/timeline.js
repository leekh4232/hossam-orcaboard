// 시스템 기본 브라우저의 대시보드(타임라인) 화면. 읽기만 하고, 보고 있는 작업의 id는 주소로 받는다.
// @ts-check
import { connect, request } from './api.js'
import { startAppBar } from '../panel/appbar.js'
import { avatarStore, AVATAR_EVERY_MS, clock, colorOf, dayClock, duration, etaText, startOfDay } from '../panel/format.js'
import { aiName } from '../panel/usage.js'
import {
  clusters,
  costParts,
  dollars,
  entryKey,
  entryText,
  forecast,
  ganttRows,
  groups,
  looseFacts,
  looseState,
  modelText,
  spendingNotes,
  ticks,
  timeScale,
  tokenText,
  verdict,
  workerEnd
} from './format.js'
import { locale, say, tr } from '../panel/i18n.js'
/** @typedef {import('../src/protocol').TaskDetail} TaskDetail */
/** @typedef {import('../src/protocol').Spending} Spending */
/** @typedef {import('../src/protocol').Avatar} Avatar */

const PERIOD = 30_000
const SHOWN = 7
const NARROW = 760
const STATUS = { planned: tr`시작 전`, in_progress: tr`진행 중`, waiting: tr`기다리는 중`, needs_you: tr`답을 기다림` }

const get = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const main = /** @type {HTMLElement} */ (document.querySelector('main'))
const tip = get('tip')

let id = ''
/** 카드의 워커 줄에서 대시보드를 열었으면 그 워커의 dispatch id. 그 줄을 강조한다 */
let focusWorker = ''
/** @type {TaskDetail | null} */
let detail = null
/** 읽는 중이면 null @type {Spending | Error | null} */
let spending = null
/** 기록 표에서 펼친 묶음의 시각 @type {Set<number>} */
let opened = new Set()
/** 간트차트에서 펼친 줄과 기록의 열쇠. 새로 읽어도 남는다 @type {Set<string>} */
let openRows = new Set()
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

/** 봇 id마다 물은 그림. 30초마다 다시 물어 바뀌면 다시 그린다(0.9.2) */
const avatars = avatarStore((id) => /** @type {Promise<Avatar | null>} */ (request('avatar.read', { id })))
/** @param {(string | null)[]} ids */
const loadAvatars = (ids) => void avatars.load(ids).then((changed) => changed && draw())

// 한 번 보인 봇은 화면이 보이는 동안 30초마다 다시 묻는다(작업이 끝나 읽기를 멈춘 뒤에도)
setInterval(() => {
  if (!document.hidden) loadAvatars(avatars.known())
}, AVATAR_EVERY_MS)

/** 이름이 바로 옆에 있어 화면 읽기에는 숨긴다 @param {import('../src/protocol').Labels} labels */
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
  const text = percent === null ? el('strong', 'unknown', tr`단계 없음`) : el('strong', '', `${percent}%`)
  return el('div', 'ring', svg, text)
}

/** @param {string} label @param {string | Node} value @param {string} [className] */
const fact = (label, value, className = '') => el('div', `fact ${className}`, el('span', 'muted', label), el('strong', '', value))

/** 항목 없는 대화나 워커의 요약. 모르는 값은 칸째로 뺀다 @param {TaskDetail} data @param {import('../src/protocol').LooseDetail} loose */
function drawLoose(data, loose) {
  const { ok, text } = verdict(data)
  /** @param {string} label @param {string} body */
  const line = (label, body) => el('p', 'wide said', el('span', 'muted', `${label} `), body)
  const nodes = [
    ...looseFacts(data, loose, aiName).map(({ label, value, className }) => fact(label, value, className)),
    ok ? null : fact(tr`확인할 것`, el('span', 'icon warn', text), 'long'),
    loose.note ? line(loose.note.at === null ? tr`워커가 남긴 메모` : tr`워커가 남긴 메모 (${dayClock(loose.note.at, data.readAt)})`, loose.note.text) : null,
    loose.said ? line(tr`마지막 말`, loose.said) : null,
    el('p', 'wide muted', loose.kind === 'chat'
      ? tr`업무 항목이 없는 대화입니다. 언제 시작한 일인지는 Orca가 알려 주지 않습니다. 마지막 활동은 대화가 마지막으로 움직인 시각입니다. 워커는 오늘 이 대화가 맡겼거나 아직 일하는 것이고, 최근에 맡긴 워커 100개 안에서 찾습니다.`
      : tr`업무 항목 없이 맡긴 워커입니다. 맡긴 뒤 지난 시간에는 쉬거나 답을 기다린 시간도 들어 있습니다. 실제로 일한 시간은 Orca가 알려 주지 않습니다.`)
  ]
  return nodes.filter((node) => node !== null)
}

/** @param {TaskDetail} data */
function drawSummary({ task, closedAt, startedAt, readAt, waitedMinutes, ...data }) {
  const done = task.steps.filter(({ state }) => state === 'done').length
  const now = task.steps.filter(({ state }) => state === 'now').map(({ name }) => name)
  const count = task.steps.length ? tr`${task.steps.length}단계 중 ${done}단계 끝남` : closedAt ? tr`상태` : tr`지금`
  // 언제 끝날지 모르면 예상 종료 칸을 뺀다(0.8.2)
  const eta = etaText(task, readAt)
  const { ok, text } = verdict({ task, closedAt, startedAt, readAt, waitedMinutes, ...data })
  const state = closedAt ? tr`끝남` : STATUS[task.status]
  const nodes = [
    drawRing(task.steps.length ? Math.floor((done / task.steps.length) * 100) : null),
    fact(now.length && !closedAt ? tr`${count}, 지금 하는 단계` : count, (!closedAt && now.join(', ')) || state),
    closedAt
      ? fact(tr`끝난 시각`, clock(closedAt), 'time')
      : eta
        ? fact(tr`예상 종료`, eta[1], eta[0] ? 'time' : 'long')
        : null,
    fact(
      waitedMinutes >= 0.5 ? tr`걸린 시간 (답 대기 ${duration(waitedMinutes)} 뺌)` : tr`걸린 시간`,
      task.minutes === null ? (closedAt ? tr`기록 없음` : tr`시작 전`) : duration(task.minutes),
      'time'
    ),
    fact(tr`확인할 것`, el('span', ok ? 'icon ok' : 'icon warn', text), 'long')
  ]
  if (task.waitsOn) nodes.push(el('p', 'wide', el('span', 'muted', tr`기다리는 것 `), task.waitsOn))
  return nodes.filter((node) => node !== null)
}

// ---------- 간트차트 ----------

/** 펼친 상세의 기록 목록. 간트차트와 기록 표가 함께 쓴다 @param {import('../src/protocol').Entry[]} list @param {number} [now] 주면 기록마다 시각을 적는다 */
const drawEntries = (list, now) =>
  el(
    'ul',
    'inside-log',
    ...list.map((entry) => {
      const [name, text] = entryText(entry)
      const at = now === undefined ? null : el('span', 'clock', `${dayClock(entry.at, now)} `)
      return el('li', '', at, el('b', '', `${name} `), text, entry.text ? el('p', 'full', entry.text) : null)
    })
  )

/** 모두 펼쳐져 있으면 닫고, 아니면 펼친다 @param {string[]} keys */
function toggleRows(keys) {
  const open = isOpen(keys)
  for (const key of keys) {
    if (open) openRows.delete(key)
    else openRows.add(key)
  }
  draw()
}
/** @param {string[]} keys */
const isOpen = (keys) => keys.every((key) => openRows.has(key))

/** @param {TaskDetail} data */
function drawGantt(data) {
  const { readAt, left, waits, workers, untimed, closedAt } = data
  const { rows: jobs, rest } = ganttRows(data)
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
  }
  if (ahead) area('end', ahead.from, ahead.to)
  for (const { at, label, now } of ticks(scale, readAt, narrow ? 4 : 8, closedAt ? tr`끝남` : tr`지금`)) {
    const at100 = x(at)
    const text = el('span', now ? 'now' : at100 < 3 ? 'first' : at100 > 97 ? 'last' : '', label)
    text.style.left = `${at100}%`
    axis.append(text)
    if (!now) area('tick', at, at)
  }
  for (const { from, to } of waits) area(to === null ? 'hatch open' : 'hatch', from, to ?? readAt)
  for (const { from, to } of scale.folds) area('fold', from, to)
  if (!closedAt || scale.end > closedAt) area('now', readAt, readAt)

  /** 막대 옆 글. 자리가 없으면 왼쪽이나 막대 안에 둔다 @param {number} from @param {number} to @param {(Node | null)[]} body */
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
  /** 이름 칸은 단추다. 키보드로는 여기서 펼친다 @param {string} title @param {Node} under @param {string[]} keys */
  const nameButton = (title, under, keys) => {
    const node = el('button', 'name', el('span', 'title', title), under)
    node.setAttribute('type', 'button')
    node.setAttribute('aria-expanded', String(isOpen(keys)))
    node.dataset.key = keys[0]
    return node
  }

  const rows = el('div', 'rows')
  /** @param {import('./format.js').GanttRow} job @param {number} [end] 남은 예상까지 더한 끝 @param {boolean} [placed] 거짓이면 시각을 몰라 글만 둔다 */
  const drawJob = ({ key, kind, title, from, to, tone, word, note: took, plan, late, entries }, end = to ?? from, placed = true) => {
    const when = to === null ? dayClock(from, readAt) : `${dayClock(from, readAt)}~${to === readAt && !closedAt ? tr`지금` : dayClock(to, readAt)}`
    const facts = [word, ...(tone === 'left' || !placed ? [] : [when]), `${took}${plan}`].join(' · ')
    const marks = []
    if (placed) {
      if (end > (to ?? from)) marks.push(place(el('i', 'bar fill-rest'), x(from), x(end)))
      const bar = place(el('i', to === null ? 'point' : 'bar'), x(from), x(to ?? from))
      bar.dataset.tip = `${title}: ${facts}`
      marks.push(bar)
    }
    const beside = note(placed ? x(from) : 0, placed ? x(end) : 0, el('b', late ? 'icon warn' : '', took), plan ? el('span', 'muted', plan) : null)
    if (!placed) beside.style.left = '0'
    const state = el('span', 'state', el('span', 'icon', word), el('span', 'muted', ` · ${kind}`))
    const row = el('div', `row t-${tone}${key === `worker:${focusWorker}` ? ' focus' : ''}`, nameButton(title, state, [key]), el('div', 'track', ...marks, beside))
    row.addEventListener('click', () => toggleRows([key]))
    rows.append(row)
    if (!openRows.has(key)) return
    rows.append(el('div', `pane t-${tone}`, el('p', '', el('b', '', title)), el('p', 'muted', facts), entries.length ? drawEntries(entries, readAt) : null))
  }

  let running = 0
  for (const job of jobs) {
    // 남은 예상은 진행 중인 단계에만 있고, spans와 같은 순서다
    const until = ahead && job.key.startsWith('step:') && job.tone === 'now' ? ahead.running[running++] : 0
    drawJob(job, Math.max(job.to ?? job.from, until))
  }
  left.forEach(({ name, estimate }, at) => {
    const when = ahead?.left[at]
    drawJob(
      {
        key: `left:${at}:${name}`, kind: say('단계', '한 줄'), title: name, from: when?.from ?? readAt, to: when?.to ?? null, tone: 'left',
        word: closedAt ? tr`시작 기록 없음` : tr`시작 전`, note: estimate ? tr`예상 ${duration(estimate)}` : tr`예상 시간 없음`, plan: '', late: false, entries: []
      },
      undefined,
      !!when
    )
  })

  for (const { id: worker, title } of untimed) {
    drawJob(
      {
        key: `worker:${worker}`, kind: say('워커', '한 줄'), title, from: readAt, to: null, tone: 'off',
        word: tr`기록을 읽지 못함`, note: tr`맡긴 시각 모름`, plan: '', late: false, entries: []
      },
      undefined,
      false
    )
  }

  if (rest.length) {
    const all = rest.map(entryKey)
    const name = nameButton(tr`그 밖의 기록`, el('span', 'muted', tr`${rest.length}건, 점마다 펼침`), all)
    name.dataset.key = 'rest'
    name.addEventListener('click', () => toggleRows(all))
    const dots = clusters(rest, x, narrow ? 8 : 2.8).map((list) => {
      const [what, title] = entryText(list[0])
      const keys = list.map(entryKey)
      const text = `${dayClock(list[0].at, readAt)} ${what}: ${title}${list.length > 1 ? tr` (함께 ${list.length - 1}건)` : ''}`
      const dot = place(el('button', 'dot', list.length > 1 ? String(list.length) : null), x(list[0].at))
      dot.setAttribute('type', 'button')
      dot.setAttribute('aria-label', tr`${text}. 기록 펼치기`)
      dot.setAttribute('aria-expanded', String(isOpen(keys)))
      dot.dataset.tip = text
      dot.dataset.key = keys[0]
      dot.addEventListener('click', () => toggleRows(keys))
      return dot
    })
    rows.append(el('div', 'row rest', name, el('div', 'track', ...dots)))
    const shown = rest.filter((entry) => openRows.has(entryKey(entry)))
    if (shown.length) rows.append(el('div', 'pane rest', drawEntries(shown, readAt)))
  }

  /** @param {unknown} shown @param {string} key @param {string} text */
  const legend = (shown, key, text) => (shown ? el('span', '', el('i', `key ${key}`), text) : null)
  const tones = new Set(jobs.map(({ tone }) => tone))
  const notes = el(
    'div',
    'legend',
    legend(tones.has('now'), 't-now', tr`진행 중`),
    legend(tones.has('done'), 't-done', tr`완료`),
    legend(tones.has('bad'), 't-bad', tr`실패`),
    legend(tones.has('warn'), 't-warn', tr`확인 필요`),
    legend(tones.has('off'), 't-off', tr`중단됐거나 미뤄졌거나 끝을 모름`),
    legend(ahead?.running.some((until) => until > readAt), 'fill-rest', tr`남은 예상`),
    legend(ahead && left.length, 't-left', tr`남은 단계`),
    legend(ahead, 'end', tr`예상 종료 범위`),
    legend(waits.length, 'hatch', tr`답 대기`),
    legend(scale.folds.length, 'fold', tr`기록이 없어 접은 시간 ${duration(scale.folds.reduce((sum, { from, to }) => sum + to - from, 0) / 60_000)}`)
  )
  const total = workers.reduce((sum, worker) => sum + workerEnd(worker, readAt) - worker.from, 0) / 60_000
  const chart = get('chart')
  chart.classList.toggle('few', jobs.length + left.length < 5)
  return [
    el('h2', '', tr`간트차트`),
    workers.length ? el('p', 'muted', tr`워커 ${workers.length}번 맡김, 모두 ${duration(total)}. 워커 막대는 맡긴 때부터 끝난 때(끝나지 않았으면 지금)까지이며, 쉬거나 답을 기다린 시간도 들어 있어 실제로 일한 시간이 아닙니다.`) : null,
    // 시각을 아는 것이 하나도 없으면 시간축을 그리지 않는다
    el('div', 'plot', ...(jobs.length + left.length + rest.length ? [grid, axis] : []), rows),
    notes
  ].filter((node) => node !== null)
}

// ---------- 이슈, 기록 ----------

/** @param {TaskDetail} data */
function drawIssues({ issues }) {
  // 손볼 것을 먼저, 답을 받은 질문은 뒤에 둔다.
  const settled = (/** @type {TaskDetail['issues'][number]} */ issue) => (issue.kind === 'question' && !issue.open ? 1 : 0)
  return [...issues].sort((a, b) => settled(a) - settled(b)).map((issue) => {
    const at = el('span', 'clock', clock(issue.at))
    if (issue.kind === 'worker_failed') {
      return el('li', '', el('b', 'icon bad', tr`워커 실패 `), at, el('p', '', issue.title))
    }
    if (issue.kind === 'step_late') {
      const took = tr`예상 ${duration(issue.estimate)}, 실제 ${duration(issue.minutes)}`
      return el('li', '', el('b', 'icon warn', tr`예상 넘김 `), el('span', 'muted', took), el('p', '', issue.title))
    }
    const waited = tr`${duration(issue.minutes)} 기다림`
    if (issue.open) {
      return el('li', '', el('b', 'icon warn', tr`답을 기다리는 질문 `), el('span', 'muted', waited), el('p', '', issue.title))
    }
    return el(
      'li',
      '',
      el('b', '', tr`나에게 물은 것 `),
      at,
      el('span', 'muted', `, ${waited}`),
      el('p', '', issue.title),
      el('p', 'muted', issue.answer === null ? tr`이 질문에 달린 답 기록 없음` : tr`답: ${issue.answer}`)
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
        el('span', 'muted more', list.length > 1 ? tr`함께 ${list.length - 1}건` : '')
      ),
      drawEntries(list)
    )
    box.addEventListener('toggle', () => {
      if (box.open) opened.add(at)
      else opened.delete(at)
    })
    const today = startOfDay(at)
    const head = days > 1 && today !== day
    day = today
    const date = new Date(at)
    return head ? [el('p', 'day', tr`${date.getMonth() + 1}월 ${date.getDate()}일`), box] : [box]
  })
  const more = get('more')
  more.hidden = all.length <= SHOWN
  more.textContent = showAll ? tr`최근 기록만 보기` : tr`앞선 기록 ${all.length - SHOWN}묶음 더 보기`
  return nodes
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
      tokens[kind] ? line(label, tokens[kind].toLocaleString(locale()), cost ? dollars(cost[kind]) : tr`알 수 없음`) : null
    return [
      el('tr', 'model', title),
      kind(tr`입력`, 'input'),
      kind(tr`캐시 쓰기 (5분)`, 'write5m'),
      kind(tr`캐시 쓰기 (1시간)`, 'write1h'),
      kind(tr`캐시 읽기`, 'read'),
      kind(tr`출력`, 'output')
    ]
  })
  return el(
    'table',
    '',
    el('thead', 'muted', el('tr', '', el('th', '', tr`구분`), el('th', '', tr`토큰`), el('th', '', tr`추정 요금`))),
    el('tbody', '', ...body)
  )
}

function drawSpending() {
  if (spending === null) return [el('p', 'muted', tr`사용량을 읽는 중입니다`)]
  const again = el('button', '', tr`다시 읽기`)
  again.id = 'read-spending'
  again.addEventListener('click', () => void readSpending())
  if (spending instanceof Error) {
    return [el('p', 'warn', tr`사용량을 읽지 못했습니다. (${spending.message})`), el('p', '', again)]
  }
  if (!spending.workers) return [el('p', 'muted', tr`맡긴 워커가 없습니다. 봇이 직접 쓴 양은 작업별로 나눌 수 없습니다.`)]
  const { total, parts, tokens } = costParts(spending)
  const notes = spendingNotes(spending).map((text) => el('p', 'warn small', text))
  if (!spending.models.length) return [el('p', 'cost', tr`알 수 없음`), ...notes, el('p', '', again)]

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
  table.append(el('summary', 'arrow', tr`모델별 토큰 표`), drawTable(spending))
  table.open = tableOpen
  table.addEventListener('toggle', () => (tableOpen = table.open))
  return [
    el('p', 'cost', total === null ? tr`요금 알 수 없음` : tr`약 ${dollars(total)}`),
    el('p', 'muted', tr`토큰 ${tokenText(tokens)}, ${spending.models.map(({ name }) => modelText(name)).join(', ')}`),
    ...(total ? [stack, list] : []),
    table,
    ...notes,
    el(
      'p',
      'muted small',
      tr`API 요금으로 환산한 추정치이며 실제 청구액이 아닙니다. 요금은 Claude만 계산합니다. 워커 사용량만 셌고, 봇이 대화에서 쓴 양과 Claude Code의 보조 호출은 빠져 있습니다. 요금표는 Anthropic 공식 문서에서 ${spending.pricedOn}에 확인한 것입니다.`
    ),
    el('p', '', again)
  ]
}

// ---------- 그리기와 읽기 ----------

function draw() {
  if (!detail) return
  const { task, readAt, closedAt, workersUnread, loose } = detail
  // 다시 그려도 초점을 잃지 않게 같은 자리를 찾아 돌려준다.
  const active = document.activeElement
  const box = active?.closest('[data-group]')
  const focus =
    active instanceof HTMLElement
      ? active.id
        ? `#${active.id}`
        : box instanceof HTMLElement
          ? `[data-group="${box.dataset.group}"] summary`
          : active.dataset.key
            ? `[data-key="${CSS.escape(active.dataset.key)}"]`
            : null
      : null

  document.title = task.title
  get('title').textContent = task.title
  const date = new Date(closedAt ?? readAt)
  const facts = [
    task.labels.projects.join(', '),
    closedAt ? tr`${date.getMonth() + 1}월 ${date.getDate()}일 끝남` : loose ? looseState(loose) : STATUS[task.status],
    closedAt ? '' : tr`${clock(readAt)} 기준`
  ]
  const bot = el('span', `bot color-${colorOf(task.labels.bot)}`, drawAvatar(task.labels), task.labels.bot)
  get('meta').replaceChildren(bot, ...facts.filter(Boolean).map((text) => el('span', '', text)))
  get('summary').classList.toggle('loose', !!loose)
  get('summary').replaceChildren(...(loose ? drawLoose(detail, loose) : drawSummary(detail)))
  get('stale').hidden = !loose?.stale
  get('stale').textContent = loose?.stale ? tr`${dayClock(readAt, Date.now())}에 마지막으로 읽은 내용입니다. 지금은 새로 읽지 못했습니다.` : ''
  // 맡긴 워커가 없는 대화에는 그릴 시간축도 셀 사용량도 없다
  const empty = !!loose && !detail.workers.length && !detail.untimed.length
  for (const name of ['chart', 'log', 'spending']) get(name).hidden = empty
  get('chart').replaceChildren(...(empty ? [] : drawGantt(detail)))
  const issues = drawIssues(detail)
  if (workersUnread) issues.push(el('li', 'warn', tr`워커 기록 일부를 읽지 못해 타임라인에서 빠졌을 수 있습니다.`))
  get('issues').hidden = !issues.length
  get('issues').querySelector('ul')?.replaceChildren(...issues)
  get('groups').replaceChildren(...drawLog(detail))
  get('spent').replaceChildren(...drawSpending())
  main.hidden = false
  tip.hidden = true
  if (focus) /** @type {HTMLElement | null} */ (document.querySelector(focus))?.focus({ preventScroll: true })
  // 카드에서 고른 워커는 처음 그릴 때 한 번만 화면 안으로 옮긴다.
  if (focusWorker && !scrolledTo) {
    const row = document.querySelector('.row.focus')
    if (row) {
      row.scrollIntoView({ block: 'center', inline: 'center' })
      scrolledTo = true
    }
  }
}

/** 고른 워커의 줄로 이미 옮겼는지 */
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
      ? tr`새로 읽지 못해 ${clock(detail.readAt)}의 내용입니다. (${reason})`
      : tr`읽지 못했습니다. (${reason})`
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
  openRows = new Set()
  showAll = tableOpen = false
  main.hidden = true
  get('title').textContent = tr`작업 타임라인`
  get('meta').textContent = tr`읽는 중`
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

// 0.9.0 오른쪽 위 이름·버전과 업데이트 상태. 누르면 지금 확인한다
const appBarBox = document.getElementById('app-bar')
if (appBarBox) startAppBar(appBarBox, (name) => (name === 'update.check' ? request('update.check', null) : request('app.info', null)))

connect({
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
