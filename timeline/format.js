// 타임라인 화면에 쓸 글자와 위치를 계산한다. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// @ts-check
import { clock, dayClock, duration, itemless, startOfDay } from '../panel/format.js'
import { langNow, locale, say, tr } from '../panel/i18n.js'
/** @typedef {import('../src/protocol').TaskDetail} TaskDetail */
/** @typedef {import('../src/protocol').Entry} Entry */
/** @typedef {import('../src/protocol').Spending} Spending */
/** @typedef {{ from: number, to: number, size: number, folded: boolean }} Piece */
/** 상태 색의 갈래. now 진행 중 / done 끝남 / bad 실패 / warn 확인 필요 / off 멈췄거나 끝을 모름 / left 시작 전 @typedef {'now' | 'done' | 'bad' | 'warn' | 'off' | 'left'} Tone */
/**
 * 간트차트의 한 줄. to가 null이면 막대가 아니라 from에 점 하나로 그린다(끝이나 시작을 모름)
 * @typedef {{ key: string, kind: string, title: string, from: number, to: number | null, tone: Tone, word: string, note: string, plan: string, late: boolean, entries: Entry[] }} GanttRow
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const OUTCOME = { succeeded: tr`완료`, failed: tr`실패`, stopped: tr`중단`, running: tr`진행 중` }

/**
 * 지금부터의 예상. 막대 길이는 처음 예상 시간의 비율을 따르되, 끝은 예상 종료 범위의 가운데에 맞춘다.
 * 언제 끝날지 모르거나 멈춰 있는 작업이면 null이다.
 * @param {TaskDetail} detail
 */
export function forecast({ readAt, task, spans, left }) {
  if (task.eta.kind !== 'range' || !['in_progress', 'waiting'].includes(task.status)) return null
  const { low, high } = task.eta
  const running = spans
    .filter((span) => span.end === 'now')
    .map((span) => Math.max(0, (span.estimate ?? 0) - span.minutes))
  const nowRest = Math.max(0, ...running)
  const total = nowRest + left.reduce((sum, { estimate }) => sum + (estimate ?? 0), 0)
  const unit = total ? ((low + high) / 2 / total) * MINUTE : 0
  let at = readAt + nowRest * unit
  return {
    from: readAt + low * MINUTE,
    to: readAt + high * MINUTE,
    /** 진행 중인 단계가 끝날 시각. spans의 진행 중인 단계와 같은 순서 */
    running: running.map((rest) => readAt + rest * unit),
    left: left.map(({ estimate }) => {
      const from = at
      at += (estimate ?? 0) * unit
      return { from, to: at }
    })
  }
}

/**
 * 워커 막대의 끝. 도는 중이면 now, 끝난 시각을 모르면 시작한 때
 * @param {TaskDetail['workers'][number]} worker @param {number} now
 */
export const workerEnd = ({ from, to, outcome }, now) => to ?? (outcome === 'running' ? now : from)

/**
 * 가로 시간축. 한 시간 넘게 기록도 일하는 워커도 없는 구간은 접어서 나머지 막대가 보이게 한다.
 * 끝난 작업은 끝난 뒤에 달린 댓글과 그때 끝난 워커까지 보인다.
 * @param {TaskDetail} detail @param {number} end 축의 끝
 */
export function timeScale(detail, end) {
  const { readAt, spans, waits, workers, timeline } = detail
  const start = Math.min(
    detail.startedAt ?? readAt,
    ...spans.map(({ from }) => from),
    ...workers.map(({ from }) => from),
    ...timeline.slice(0, 1).map(({ at }) => at)
  )
  const after = detail.closedAt ? [...timeline.map(({ at }) => at), ...workers.map(({ to }) => to ?? 0)] : []
  const last = Math.max(end, start + MINUTE, ...after)
  const busy = [
    ...workers.map((worker) => [worker.from, workerEnd(worker, readAt)]),
    ...[...timeline.map(({ at }) => at), ...waits.flatMap(({ from, to }) => [from, to ?? readAt])].map(
      (at) => [at, at]
    ),
    [readAt, after.length ? readAt : last]
  ].sort((a, b) => a[0] - b[0])

  /** @type {Piece[]} */
  const pieces = []
  let at = start
  let seen = start
  // 앞뒤로 조금 남겨 기록 점이 접힌 자리에 붙지 않게 한다.
  const margin = 5 * MINUTE
  for (const [from, to] of busy) {
    if (from - seen > HOUR) {
      pieces.push({ from: at, to: seen + margin, size: seen + margin - at, folded: false })
      pieces.push({ from: seen + margin, to: from - margin, size: 0, folded: true })
      at = from - margin
    }
    seen = Math.max(seen, to)
  }
  pieces.push({ from: at, to: last, size: last - at, folded: false })
  const open = pieces.reduce((sum, { size }) => sum + size, 0)
  for (const piece of pieces) if (piece.folded) piece.size = open * 0.05
  const total = pieces.reduce((sum, { size }) => sum + size, 0)

  /** 왼쪽 끝에서의 거리(%) @param {number} time */
  const x = (time) => {
    let before = 0
    for (const { from, to, size } of pieces) {
      if (time <= to) return ((before + (Math.max(0, time - from) / (to - from)) * size) / total) * 100
      before += size
    }
    return 100
  }
  return { start, end: last, x, open, folds: pieces.filter(({ folded }) => folded) }
}

/**
 * 눈금. 양 끝과 지금 시각을 먼저 놓고 글자가 겹치는 눈금은 뺀다.
 * @param {ReturnType<typeof timeScale>} scale @param {number} now @param {number} most 눈금 글자가 들어갈 수
 * @param {string} [name] now에 적을 글
 */
export function ticks({ start, end, x, open, folds }, now, most, name = tr`지금`) {
  // 여러 날에 걸치면 눈금에 날짜도 적는다. 글자가 길어 그만큼 띄운다
  const days = startOfDay(start) !== startOfDay(end)
  const gap = (days ? 140 : 70) / most
  /** @param {number} at */
  const stamp = (at) => (days ? `${new Date(at).getMonth() + 1}/${new Date(at).getDate()} ${clock(at)}` : clock(at))
  const future = end > now
  /** @type {{ at: number, label: string, now: boolean }[]} */
  const marks = []
  /** @param {number} at @param {string} label @param {boolean} [isNow] */
  const add = (at, label, isNow = false) => {
    if (marks.every((mark) => Math.abs(x(mark.at) - x(at)) >= gap)) marks.push({ at, label, now: isNow })
  }
  if (future) add(now, name, true)
  add(start, stamp(start))
  if (!future) add(end, stamp(end))
  const step =
    [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].find((size) => open / MINUTE / size <= most) ??
    1440
  // 정각에 맞추려고 그날 0시부터 센다.
  const day = new Date(start).setHours(0, 0, 0, 0)
  for (let at = day + Math.ceil((start - day) / (step * MINUTE)) * step * MINUTE; at < end; at += step * MINUTE) {
    if (folds.every(({ from, to }) => at < from || at > to)) add(at, stamp(at))
  }
  return marks.sort((a, b) => a.at - b.at)
}

/** 펼친 것을 새로 읽은 뒤에도 찾는 열쇠 @param {Entry} entry */
export const entryKey = ({ at, kind }) => `${kind}:${at}`

/** 가로로 겹칠 만큼 가까운 기록을 한 점으로 묶는다 @param {Entry[]} entries @param {(at: number) => number} x @param {number} gap 점 하나의 폭(%) */
export function clusters(entries, x, gap) {
  /** @type {Entry[][]} */
  const found = []
  for (const entry of entries) {
    const last = found[found.length - 1]
    if (last && x(entry.at) - x(last[0].at) < gap) last.push(entry)
    else found.push([entry])
  }
  return found
}

/** @type {Record<import('../src/protocol').Outcome, Tone>} */
const OUTCOME_TONE = { succeeded: 'done', failed: 'bad', stopped: 'off', running: 'now' }

/**
 * 간트차트의 줄. 단계, 워커, 질문마다 하나이고 시작한 순서다. 기록은 속한 일(of)로만 짝짓고, 어느 줄에도 들지 않은 것은 rest로 준다.
 * 아직 시작하지 않은 단계는 기록이 없어 넣지 않는다(left)
 * @param {TaskDetail} detail @returns {{ rows: GanttRow[], rest: Entry[] }}
 */
export function ganttRows({ readAt, closedAt, spans, workers, timeline, loose }) {
  let rest = timeline
  /** @param {(entry: Entry) => boolean} test */
  const take = (test) => {
    const found = rest.filter(test)
    rest = rest.filter((entry) => !found.includes(entry))
    return found
  }
  /** @type {GanttRow[]} */
  const rows = []
  /** @param {Pick<GanttRow, 'key' | 'kind' | 'title' | 'from' | 'to' | 'tone' | 'word' | 'note' | 'entries'> & Partial<GanttRow>} row */
  const add = (row) => rows.push({ plan: '', late: false, ...row })
  /** @param {number} minutes @param {boolean} running */
  const took = (minutes, running) => (running ? tr`지금까지 ${duration(minutes)}` : duration(minutes))

  for (const { key, name, estimate, from, to, end, minutes } of spans) {
    const running = end === 'now' && !closedAt
    /** @type {[Tone, string]} */
    const [tone, word] = running
      ? ['now', tr`진행 중`]
      : end === 'done' ? ['done', tr`끝남`] : end === 'changed' ? ['off', tr`미뤄졌거나 이름이 바뀜`] : ['warn', tr`끝남 표시 없음`]
    add({
      key: `step:${key}:${from}`, kind: say('단계', '한 줄'), title: name, from, to: to ?? readAt, tone, word, note: took(minutes, running),
      plan: estimate ? tr` / 예상 ${duration(estimate)}` : '',
      late: estimate !== null && minutes - estimate >= 1,
      entries: take((entry) => entry.kind.startsWith('step_') && entry.of === key && entry.at >= from && entry.at <= (to ?? readAt))
    })
  }
  for (const worker of workers) {
    const { id, title, from, to, outcome } = worker
    const running = outcome === 'running'
    // 워커 하나의 대시보드는 그 워커가 사람을 기다리는지, 쉬는지까지 안다
    const own = running && loose?.kind === 'worker' ? loose : null
    const lost = to === null && !running
    const end = workerEnd(worker, readAt)
    add({
      key: `worker:${id}`, kind: say('워커', '한 줄'), title, from, to: lost ? null : end,
      tone: own?.state === 'check' ? 'warn' : OUTCOME_TONE[outcome],
      word: own ? looseState(own) : OUTCOME[outcome],
      note: lost ? tr`끝난 시각 모름` : took((end - from) / MINUTE, running),
      entries: take((entry) => entry.kind.startsWith('worker_') && entry.of === id)
    })
  }
  for (const question of timeline) {
    if (question.kind !== 'question') continue
    const { of, at: from, title, open } = question
    const answer = timeline.find((entry) => entry.kind === 'answer' && entry.of === of)
    const to = answer?.at ?? (open ? readAt : null)
    /** @type {[Tone, string]} */
    const [tone, word] = open ? ['warn', tr`답을 기다림`] : answer ? ['done', tr`답 받음`] : ['off', tr`답 기록 없음`]
    add({
      key: `question:${of}`, kind: tr`질문`, title, from, to, tone, word, note: to === null ? tr`끝난 시각 모름` : took((to - from) / MINUTE, open),
      entries: take((entry) => entry === question || (entry.kind === 'answer' && entry.of === of))
    })
  }
  // 시작 기록 없이 끝난 단계처럼 짝이 없는 기록. 막대를 지어내지 않고 그때에 점만 둔다
  for (const entry of take(({ kind }) => /^(step|worker)_/.test(kind))) {
    const ended = entry.kind === 'step_done' || entry.kind === 'worker_end'
    add({
      key: entryKey(entry) + entry.of, kind: entry.kind.startsWith('step_') ? say('단계', '한 줄') : say('워커', '한 줄'), title: entry.title, from: entry.at, to: null,
      tone: entry.kind === 'step_done' ? 'done' : entry.kind === 'worker_end' ? OUTCOME_TONE[entry.outcome] : 'off',
      word: entryText(entry)[0], note: ended ? tr`시작 기록 없음` : tr`끝난 시각 모름`, entries: [entry]
    })
  }
  return { rows: rows.sort((a, b) => a.from - b.from), rest }
}

/** 묶음에서 앞에 세울 차례 @type {Entry['kind'][]} */
const ORDER = ['question', 'answer', 'worker_end', 'step_done', 'worker_start', 'comment', 'step_start', 'made', 'status']

/**
 * 1분 안에 일어난 일을 묶고 가장 중요한 것을 앞에 세운다.
 * @param {Entry[]} timeline
 */
export function groups(timeline) {
  /** @type {{ at: number, list: Entry[], top: Entry }[]} */
  const found = []
  for (const entry of timeline) {
    const last = found[found.length - 1]
    if (last && entry.at - last.at < MINUTE) last.list.push(entry)
    else found.push({ at: entry.at, list: [entry], top: entry })
  }
  for (const group of found) {
    group.top = [...group.list].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))[0]
  }
  return found
}

/** @param {Entry} entry @returns {[what: string, title: string]} */
export function entryText(entry) {
  const { title } = entry
  switch (entry.kind) {
    case 'made':
      return [tr`항목 생성`, title]
    case 'status':
      return [tr`상태`, title]
    case 'comment':
      return [tr`${entry.by} 댓글`, title]
    case 'question':
      return [entry.open ? tr`답을 기다리는 질문` : tr`사용자에게 질문`, title]
    case 'answer':
      return [tr`${entry.by}의 답`, title]
    case 'step_start':
      return [tr`단계 시작`, entry.estimate ? tr`${title} (예상 ${duration(entry.estimate)})` : title]
    case 'step_done':
      return [tr`단계 끝남`, entry.minutes === null ? title : `${title} (${duration(entry.minutes)})`]
    case 'worker_start':
      return [tr`워커 시작`, title]
    case 'worker_end': {
      const took = entry.minutes === null ? '' : ` (${duration(entry.minutes)})`
      return [tr`워커 ${OUTCOME[entry.outcome]}`, `${entry.result ?? title}${took}`]
    }
  }
}

/**
 * 손볼 것만 센다. 답을 받은 질문은 문제가 아니다.
 * @param {TaskDetail} detail
 */
export function verdict({ issues, workersUnread }) {
  /** @param {(issue: TaskDetail['issues'][number]) => boolean} test */
  const count = (test) => issues.filter(test).length
  const parts = [
    [count((issue) => issue.kind === 'question' && issue.open), tr`답할 질문`, tr`개`],
    [count((issue) => issue.kind === 'worker_failed'), tr`실패한 워커`, tr`개`],
    [count((issue) => issue.kind === 'step_late'), tr`예상 넘긴 단계`, tr`개`]
  ].filter(([number]) => number)
  if (parts.length) return { ok: false, text: parts.map(([number, name, unit]) => `${name} ${number}${unit}`).join(', ') }
  return workersUnread ? { ok: false, text: tr`워커 기록을 읽지 못함` } : { ok: true, text: tr`실패·지연 없음` }
}

const WORKER_STATE = { working: tr`작업 중`, check: tr`확인 필요`, idle: tr`쉬는 중`, ended: tr`끝남`, unknown: tr`상태 모름` }
const CHAT_STATE = { ...WORKER_STATE, idle: tr`차례를 마치고 쉬는 중`, ended: tr`닫힌 대화` }

/** 항목 없는 일의 지금 상태. 끝난 워커는 결과를 적는다 @param {import('../src/protocol').LooseDetail} loose */
export const looseState = ({ kind, state, outcome }) => (outcome ? OUTCOME[outcome] : (kind === 'chat' ? CHAT_STATE : WORKER_STATE)[state])

/**
 * 항목 없는 일의 요약 칸. Orca가 주지 않은 값은 칸을 만들지 않는다.
 * 대화에는 시작 시각이 없고, 워커의 시간은 맡긴 때부터의 지난 시간이다
 * @param {TaskDetail} detail @param {import('../src/protocol').LooseDetail} loose @param {(agent: string) => string} aiName
 * @returns {{ label: string, value: string, className: string }[]}
 */
export function looseFacts({ readAt, startedAt, closedAt, workers, task }, loose, aiName) {
  const { kind, state, activeAt } = loose
  const now = closedAt ?? readAt
  /** @type {[label: string, value: string | null, className?: string][]} */
  const facts = [[state === 'ended' ? tr`결과` : tr`지금 상태`, looseState(loose), 'long']]
  if (kind === 'worker') {
    facts.push([tr`맡긴 시각`, startedAt === null ? null : dayClock(startedAt, now)])
    if (closedAt !== null) facts.push([tr`끝난 시각`, dayClock(closedAt, now)])
    // 끝난 시각을 모르는 워커는 얼마나 걸렸는지도 모른다
    if (startedAt !== null && (closedAt !== null || state !== 'ended')) {
      facts.push([closedAt === null ? tr`맡긴 뒤 지난 시간` : tr`맡겨서 끝날 때까지`, duration((now - startedAt) / MINUTE)])
    }
  } else if (workers.length) {
    const running = workers.filter(({ outcome }) => outcome === 'running').length
    facts.push([tr`맡긴 워커`, running ? tr`${workers.length}개 (${running}개 진행 중)` : tr`${workers.length}개`])
  }
  facts.push([tr`마지막 활동`, activeAt === null ? null : dayClock(activeAt, now)])
  const runner = task.ai.runners[0]
  const ai = runner && [runner.model ? modelText(runner.model) : runner.agent && aiName(runner.agent), runner.effort].filter(Boolean).join(' · ')
  facts.push([tr`AI`, ai || null, 'long'])
  return facts.flatMap(([label, value, className = 'time']) => (value === null ? [] : [{ label, value, className }]))
}

/** 「claude-opus-5-5」를 「Claude Opus 5.5」로. 모르는 모양이면 그대로 둔다 @param {string} name */
export function modelText(name) {
  return name.replace(/^claude-([a-z])([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|\s)/, (_, first, rest, major, minor) =>
    `Claude ${first.toUpperCase()}${rest} ${major}${minor ? `.${minor}` : ''}`
  )
}

/** @param {number} value */
export function dollars(value) {
  if (!value) return '$0'
  return value < 0.01 ? tr`$0.01 미만` : `$${value.toFixed(2)}`
}

/** @param {number} value */
export function tokenText(value) {
  if (value < 10_000) return value.toLocaleString(locale())
  // 만 단위는 영어에 없어 12K, 3.4M으로 줄인다
  return langNow() === 'en' ? new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value) : `${Math.round(value / 10_000).toLocaleString('ko-KR')}만`
}

/**
 * 요금을 아는 모델의 합계와 구성. 아는 모델이 없으면 total이 null이다.
 * @param {Spending} spending
 */
export function costParts({ models }) {
  const priced = models.flatMap(({ tokens, cost }) => (cost ? [{ tokens, cost }] : []))
  /** @param {string} name @param {(keyof import('../src/protocol').Tokens)[]} kinds */
  const part = (name, kinds) => {
    let cost = 0
    for (const model of priced) for (const kind of kinds) cost += model.cost[kind]
    return { name, cost }
  }
  const parts = [
    part(tr`캐시 쓰기`, ['write5m', 'write1h']),
    part(tr`캐시 읽기`, ['read']),
    part(tr`출력`, ['output']),
    part(tr`입력`, ['input'])
  ]
  return {
    total: priced.length ? parts.reduce((sum, { cost }) => sum + cost, 0) : null,
    parts,
    tokens: models.reduce(
      (sum, { tokens }) => sum + Object.values(tokens).reduce((all, value) => all + value, 0),
      0
    )
  }
}

/** 합계에서 빠졌거나 겹칠 수 있는 것. 조용히 넘기지 않는다 @param {Spending} spending */
export function spendingNotes({ workers, missing, partial, unread, shared, models }) {
  /** @type {Map<string, number>} */
  const reasons = new Map()
  for (const { reason } of missing) reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  const unpriced = models.filter(({ cost }) => !cost).map(({ name }) => modelText(name))
  return [
    missing.length
      ? tr`워커 ${workers}개 중 ${missing.length}개는 사용량을 알 수 없어 합계에서 빠졌습니다. (${[...reasons].map(([reason, number]) => tr`${reason} ${number}개`).join(', ')})`
      : '',
    unpriced.length ? tr`${unpriced.join(', ')}의 요금은 알 수 없어 합계에서 빠졌습니다.` : '',
    partial ? tr`워커 ${partial}개는 하위 에이전트 일부를 연결하지 못해 실제보다 적게 셌습니다.` : '',
    unread ? tr`대화 기록 ${unread}곳을 읽지 못해 실제보다 적을 수 있습니다.` : '',
    shared ? tr`워커 ${shared}개는 다른 작업에도 연결돼 있어 두 작업에 모두 나옵니다.` : ''
  ].filter(Boolean)
}

/** 작업의 상태 색과 낱말. 색만으로 뜻을 전하지 않게 낱말을 늘 함께 보인다 @param {import('../src/protocol').OpenTask} task */
export function stateOf(task) {
  if (task.status === 'needs_you' && !task.answered) return { tone: 'bad', word: tr`결정 필요` }
  // 항목 없는 일의 waiting은 차례를 마치고 쉬는 워커다
  if (task.status === 'waiting' && itemless(task.id)) return { tone: 'idle', word: tr`쉬는 중` }
  if (task.status === 'waiting') return { tone: 'idle', word: tr`외부 대기` }
  if (task.status === 'planned') return { tone: 'idle', word: tr`시작 전` }
  if ((task.lateMinutes ?? 0) > 0) return { tone: 'warn', word: tr`늦어짐` }
  return { tone: 'ok', word: tr`진행 중` }
}

/** 실제로 진행 중인 작업 수. 시작 전·외부 대기·결정 필요는 세지 않는다 @param {import('../src/protocol').OpenTask[]} tasks */
export const workingCount = (tasks) => tasks.filter((task) => [tr`진행 중`, tr`늦어짐`].includes(stateOf(task).word)).length
