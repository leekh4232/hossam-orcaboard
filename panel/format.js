// 화면에 쓸 글자를 만든다. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// @ts-check
import { tr } from './i18n.js'

/** @typedef {import('../src/protocol').OpenTask} OpenTask */
/** @typedef {import('../src/protocol').Board} Board */
/** 흐름 보기의 카드. stateText는 항목 없는 일의 상태 글 @typedef {OpenTask & { stateText?: string }} FlowTask */

const MINUTE = 60_000

/** @param {number} at */
export function clock(at) {
  const time = new Date(at)
  return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

/** @param {number} at @param {number} now */
export function dayClock(at, now) {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / (24 * 60 * MINUTE))
  if (days === 0) return clock(at)
  if (days === 1) return tr`내일 ${clock(at)}`
  const day = new Date(at)
  return `${day.getMonth() + 1}/${day.getDate()} ${clock(at)}`
}

/** @param {number} now */
export function startOfDay(now) {
  return new Date(now).setHours(0, 0, 0, 0)
}

/** @param {number} value */
export function duration(value) {
  const minutes = Math.round(value)
  if (minutes < 1) return tr`1분 미만`
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return tr`${Math.floor(hours / 24)}일${hours % 24 ? tr` ${hours % 24}시간` : ''}`
  if (!hours) return tr`${minutes}분`
  return tr`${hours}시간${minutes % 60 ? tr` ${minutes % 60}분` : ''}`
}

/** 5분 단위로 바깥쪽에 맞춘 시각 범위 @param {number} low @param {number} high @param {number} now */
export function range(low, high, now) {
  const unit = 5 * MINUTE
  const from = Math.max(now, Math.floor((now + low * MINUTE) / unit) * unit)
  const to = Math.ceil((now + high * MINUTE) / unit) * unit
  const end = startOfDay(from) === startOfDay(to) ? clock(to) : dayClock(to, now)
  return `${dayClock(from, now)}~${end}`
}

/** @param {OpenTask} task @param {number} now @returns {[label: string, value: string] | null} */
export function etaText(task, now) {
  const { eta } = task
  // 언제 끝날지 모르면 적지 않는다(0.8.2)
  if (eta.kind === 'unknown') return null
  if (eta.kind === 'finishing') return ['', tr`모든 단계 끝남, 마무리 중`]
  if (eta.kind === 'overdue') return [tr`예상 종료`, tr`${dayClock(eta.at, now)} 지남`]
  const about = duration((eta.low + eta.high) / 2)
  if (task.status === 'needs_you' && !task.answered) return ['', tr`답하시면 약 ${about} 뒤 완료`]
  if (task.status === 'planned') return ['', tr`시작하면 약 ${about}`]
  return [tr`예상 종료`, range(eta.low, eta.high, now)]
}

/** 여기서 열 수 없을 때 대신 보일 안내 @param {import('../src/protocol').AnswerAt | null} at */
export function answerText(at) {
  if (at?.kind === 'computer') return tr`${at.name}에서 확인하세요`
  // 0.9.2: 누르면 이 컴퓨터의 Orca에 그 항목을 연다. 연 것만으로 답이 가지는 않는다
  if (at?.kind === 'remote') return tr`누르면 이 컴퓨터의 Orca에 항목을 엽니다. 답은 Orca의 답 단추로 합니다. 열리지 않으면 ${at.name}에서 확인하세요`
  if (at?.kind === 'none') return tr`여기서 열 수 없습니다. 봇의 항목에서 확인하세요`
  return null
}

/** 카드 제목. 항목이면 Orca 항목 번호를 앞에 붙인다(항목 없는 대화는 그대로) @param {{ number?: number }} task @param {string} title */
export function numbered(task, title) {
  return typeof task.number === 'number' ? `#${task.number} ${title}` : title
}

/** 항목 없는 대화(chat:)나 워커(worker:)의 카드인지 @param {string} id */
export const itemless = (id) => /^(chat|worker):/.test(id)

/**
 * 답글 앞에 붙는 머리말(src/reply.ts의 replyHead·workerHead와 같은 글). 항목 없는 대화는 없음
 * @param {{ number?: number, title?: string, worker?: { id: string } }} task
 */
export function replyLead(task) {
  if (typeof task.number === 'number') return tr`[항목 #${task.number}에 이어서]`
  return task.worker ? tr`[워커 「${task.title}」(${task.worker.id})에 이어서]` : null
}

/** 살아 있지만 일하지 않는 워커인지. 도는 표시를 붙이지 않는다 @param {import('../src/protocol').LooseWorker | undefined} worker */
export const isIdle = (worker) => Boolean(worker?.state && worker.state !== 'working')

/** 항목 없이 도는 워커의 상태 이름과 색 이름. 상태를 모르면 살아 있는 워커라 「작업 중」이다 @param {string | null} state */
const looseState = (state) =>
  state === 'blocked' || state === 'waiting' ? { label: tr`확인 필요`, tone: 'bad' } : state === 'done' ? { label: tr`쉬는 중`, tone: 'off' } : { label: tr`작업 중`, tone: 'run' }

/**
 * 워커 카드의 상태와 걸린 시간(0.9.52)
 * @param {import('../src/protocol').LooseWorker} worker @param {number} now
 */
export function looseWorkerText({ state, startedAt }, now) {
  const { label } = looseState(state)
  return startedAt === null ? label : tr`${label} · ${duration((now - startedAt) / MINUTE)}째`
}

/**
 * 답글을 보낸 뒤 보일 글
 * @param {import('../src/reply').ReplyResult} result
 */
export function sentText({ queued, opened, note, computer }) {
  const how = queued ? tr`보냈습니다. 대화가 하던 일을 마칠 때까지 차례를 기다립니다.` : tr`보냈습니다.`
  if (computer) return tr`${how} 이 대화는 ${computer}의 Orca에서 열립니다`
  return opened ? how : tr`${how} 대화는 열지 못했습니다. (${note})`
}

/** 0.9.53 업무 보고 요청을 보낸 뒤 보일 글 @param {import('../src/protocol').WorkReportSent} sent @param {boolean} all */
export function reportText({ bot, computer, queued }, all) {
  const where = computer ? tr`${computer}의 ${bot}` : bot
  return tr`${where} 봇의 Home 채팅에 ${all ? tr`전체 업무 보고` : tr`업무 보고`}를 요청했습니다.${queued ? tr` 봇이 하던 차례가 끝나면 읽습니다.` : ''} 보고서가 완성되면 봇이 ${computer ? tr`그 채팅에 보입니다` : tr`Orca 브라우저 탭으로 엽니다`}.`
}

/** 0.9.11 종료 단추 이름. 둘이 한눈에 갈리게 「완료」·「취소」를 앞에 둔다 */
export const STOP_LABELS = /** @type {const} */ ({ done: tr`완료로 종료`, canceled: tr`취소로 종료` })

/**
 * 0.9.11 「완료로 종료」·「취소로 종료」를 둘 카드인지. 열린 항목 카드이고 봇을 알아 답글을 보낼 수 있어야 한다.
 * 0.9.12부터 일하는 대화 작업 카드(chatWork)에도, 0.9.52부터 맡긴 봇을 아는 워커 카드에도 둔다. 답을 기다리는 대화 카드, 끝낸 작업, 항목은 닫히고 실행 항목만 남은 대표 카드에는 두지 않는다
 * @param {{ id: string, status?: string, replyBlocked?: string | null, closed?: boolean, chatWork?: boolean }} task
 */
export function canStop(task) {
  const open = itemless(task.id)
    ? task.chatWork === true
    : ['planned', 'in_progress', 'waiting', 'needs_you'].includes(task.status ?? '')
  return open && !task.replyBlocked && !task.closed
}

/**
 * 0.9.11 종료 요청을 마친 뒤의 알림. 한 일만 적고 항목이 닫혔다고 쓰지 않는다. 대화 작업(0.9.12)은 닫을 항목이 없다
 * @param {{ stopped: number, queued: boolean }} result @param {boolean} [chat] 대화 작업 카드인지
 */
export function stoppedText({ stopped, queued }, chat = false) {
  const asked = tr`봇에게 종료 요청 보냄${queued ? tr`(대화가 하던 일을 마친 뒤 읽음)` : ''}${chat ? '' : tr`. 항목은 봇이 닫습니다`}`
  return stopped ? tr`워커 ${stopped}개 멈춤, ${asked}` : asked
}

/**
 * 답글 글 칸의 키. 메인 채팅 입력 칸처럼 Enter는 보내기, Shift+Enter는 줄바꿈, Esc는 취소.
 * 한글 조합 중의 Enter(isComposing, keyCode 229)는 조합을 끝내는 키라 보내지 않는다
 * @param {{ key: string, shiftKey: boolean, isComposing: boolean, keyCode: number }} event
 * @returns {'send' | 'cancel' | null}
 */
export function replyKey({ key, shiftKey, isComposing, keyCode }) {
  if (isComposing || keyCode === 229) return null
  if (key === 'Escape') return 'cancel'
  if (key === 'Enter' && !shiftKey) return 'send'
  return null
}

/**
 * 답글 글 칸에 쓰는 중이면 카드 목록을 다시 그리지 않는다. 목록을 바꾸면 그 안의 글 칸이 잠시 문서에서 빠져
 * 초점과 한글 조합이 끊긴다. 보내는 중이거나 글 칸을 닫으면 그린다. 그동안 온 자료는 그다음 그릴 때 나온다
 * @param {{ action?: string, task?: string } | null} focused 초점이 있는 요소의 data-*
 * @param {{ has: (id: string) => boolean }} open 글 칸을 연 작업 id
 * @param {string | null} sending 보내는 중인 작업 id
 */
export function holdCards(focused, open, sending) {
  return focused?.action === 'reply-text' && typeof focused.task === 'string' && open.has(focused.task) && sending === null
}

/**
 * 작업 상자를 눌렀을 때 할 일(0.8.2). 상자를 누르면 이 컴퓨터의 작업이면 맡은 봇의 대화를 연다(옛 「채팅」 단추).
 * 단추를 누른 것은 상자까지 전해져도 그 단추의 일만 한다. 「대시보드」는 타임라인을 연다.
 * 다른 컴퓨터 봇의 답 대기 카드는 이 컴퓨터의 Orca에 그 항목을 연다(answer, 0.9.2)
 * @param {string | undefined} button 누른 단추의 data-action. 단추 밖을 눌렀으면 undefined
 * @param {import('../src/protocol').AnswerAt | null} at 열 곳
 * @returns {'timeline' | 'chat' | 'answer' | null}
 */
export function cardPress(button, at) {
  if (button === 'timeline') return 'timeline'
  if (at?.kind === 'remote') return 'answer'
  if (at?.kind !== 'item' && at?.kind !== 'chat') return null
  return 'chat'
}

/** @param {import('../src/protocol').OfflineComputer} computer @param {number} now */
export function offlineText({ name, doneReadAt }, now) {
  return doneReadAt === null
    ? tr`${name}: 연결 안 됨. 읽지 못한 작업은 빠져 있습니다.`
    : tr`${name}: 연결 안 됨. 끝낸 작업은 ${dayClock(doneReadAt, now)}에 읽은 것이고, 읽지 못한 남은 작업은 빠져 있습니다.`
}

/** 답하고 이만큼 안에 다시 물으면 「방금」이라 적는다 */
const REASKED_SOON = 10 * MINUTE

/**
 * 질문이 올라온 시각. 주인이 답한 뒤 다시 물었으면 앞 답의 시각도 적어, 같은 카드가 남은 것이 아니라 새 질문임을 알린다
 * @param {Pick<OpenTask, 'askedAt' | 'answeredAt'>} task @param {number} now
 * @returns {{ asked: string, again: string | null } | null}
 */
export function askedText({ askedAt, answeredAt }, now) {
  if (askedAt === null) return null
  const asked = tr`${dayClock(askedAt, now)}에 물음`
  if (answeredAt === null) return { asked, again: null }
  const soon = askedAt - answeredAt <= REASKED_SOON ? tr`방금 ` : ''
  return { asked, again: tr`${soon}다시 물음 · 앞 답 ${dayClock(answeredAt, now)}` }
}

/**
 * 마지막으로 읽은 화면이 낡았으면 경고할 글. 자동 새로고침 주기보다 30초 넘게, 그리고 1분 넘게 읽지 못하면 갱신이 멈춘 것으로 본다
 * @param {number} readAt @param {number} now @param {number} every 자동 새로고침 주기(초). 0이면 꺼짐
 */
export function staleText(readAt, now, every) {
  const age = now - readAt
  if (age <= Math.max(MINUTE, every * 1000 + 30_000)) return null
  const ago = tr`${duration(age / MINUTE)} 전(${clock(readAt)})`
  return every
    ? tr`갱신이 멈췄습니다. 화면은 ${ago}에 읽은 것입니다. 새로고침을 눌러 주세요.`
    : tr`자동 새로고침이 꺼져 있어 화면은 ${ago}에 읽은 것입니다.`
}

/**
 * 「선행:」 줄로 이은 기다림 트리. 작업은 먼저 끝나야 하는 작업(부모) 아래에만 놓인다.
 * 부모는 적힌 선행 가운데 이 목록에 있는(아직 열려 있고 필터에 보이는) 첫 번째다. 없으면 제자리에 따로 놓인다.
 * 서로를 기다리는 순환은 그 고리의 연결을 모두 버린다. 차례는 받은 목록의 차례를 지킨다
 * @param {OpenTask[]} tasks
 * @returns {{ roots: OpenTask[], children: Map<string, OpenTask[]>, count: Map<string, number> }} count는 아래에 놓인 작업 전부의 수
 */
export function waitTree(tasks) {
  const ids = new Set(tasks.map(({ id }) => id))
  /** @type {Map<string, string>} */
  const parent = new Map()
  for (const task of tasks) {
    const first = (task.after ?? []).find((id) => id !== task.id && ids.has(id))
    if (first) parent.set(task.id, first)
  }
  for (const { id } of tasks) {
    /** @type {string[]} */
    const path = []
    let at = id
    while (parent.has(at) && !path.includes(at)) {
      path.push(at)
      at = /** @type {string} */ (parent.get(at))
    }
    if (path.includes(at)) for (const looped of path.slice(path.indexOf(at))) parent.delete(looped)
  }
  /** @type {Map<string, OpenTask[]>} */
  const children = new Map()
  for (const task of tasks) {
    const up = parent.get(task.id)
    if (up) children.set(up, [...(children.get(up) ?? []), task])
  }
  /** @type {Map<string, number>} */
  const count = new Map()
  /** @param {string} id @returns {number} */
  const below = (id) => {
    const known = count.get(id)
    if (known !== undefined) return known
    const total = (children.get(id) ?? []).reduce((sum, child) => sum + 1 + below(child.id), 0)
    count.set(id, total)
    return total
  }
  for (const { id } of tasks) below(id)
  return { roots: tasks.filter(({ id }) => !parent.has(id)), children, count }
}

/**
 * 흐름 보기의 열. 열려 있는 선행이 없는 작업이 첫 열이고, 기다리는 작업은 열린 선행 가운데 가장 뒤 열의 다음 열에 놓인다.
 * 선은 열린 선행마다 하나다. 끝났거나 보드에 없는 선행은 없는 것으로 보고, 서로를 기다리는 고리 안의 연결은 트리처럼 모두 버린다.
 * 열 안의 차례는 받은 목록의 차례를 지킨다
 * @param {OpenTask[]} tasks
 * @returns {{ columns: OpenTask[][], links: { from: string, to: string }[] }} from이 먼저 끝나야 하는 작업
 */
export function flowColumns(tasks) {
  const ids = new Set(tasks.map(({ id }) => id))
  /** @type {Map<string, string[]>} */
  const before = new Map(
    tasks.map((task) => [task.id, [...new Set((task.after ?? []).filter((id) => id !== task.id && ids.has(id)))]])
  )
  /** 선행을 따라가 다시 자기에게 닿으면 고리다 @param {string} from @param {string} to */
  const reaches = (from, to) => {
    const seen = new Set()
    const stack = [from]
    while (stack.length) {
      const at = /** @type {string} */ (stack.pop())
      if (at === to) return true
      if (seen.has(at)) continue
      seen.add(at)
      stack.push(...(before.get(at) ?? []))
    }
    return false
  }
  // 고리 안의 연결(서로 닿는 두 작업 사이의 연결)을 한꺼번에 찾아 버린다.
  const looped = tasks.flatMap(({ id }) => (before.get(id) ?? []).filter((up) => reaches(up, id)).map((up) => [id, up]))
  for (const [id, up] of looped) before.set(id, (before.get(id) ?? []).filter((one) => one !== up))

  /** @type {Map<string, number>} */
  const column = new Map()
  /** @param {string} id @returns {number} */
  const place = (id) => {
    const known = column.get(id)
    if (known !== undefined) return known
    const ups = before.get(id) ?? []
    const at = ups.length ? Math.max(...ups.map(place)) + 1 : 0
    column.set(id, at)
    return at
  }
  /** @type {OpenTask[][]} */
  const columns = []
  for (const task of tasks) (columns[place(task.id)] ??= []).push(task)
  const links = tasks.flatMap(({ id }) => (before.get(id) ?? []).map((from) => ({ from, to: id })))
  return { columns, links }
}

/**
 * 흐름 보기에 놓을, 항목 없는 일(0.9.53): 확인이 필요한 대화, 일하는 대화, 워커. 단계와 선행이 없어 첫 열에 놓인다.
 * 흐름 보기가 읽는 칸만 채우고, 상태 글은 stateText로 준다
 * @param {Board} board @returns {FlowTask[]}
 */
export function flowLoose(board) {
  const blank = { steps: [], after: [], workers: [], waitsOn: null, question: null, answered: false }
  const cards = [
    ...board.waitingChats.map(({ id, title, labels, answerAt }) => {
      const ai = { computer: answerAt.kind === 'computer' ? answerAt.name : null, runners: [], unread: false }
      return { ...blank, id, title: title ? tr`대화: ${title}` : tr`대화`, labels, ai, chatAt: answerAt, status: 'needs_you', stateText: tr`대화에서 확인이 필요함` }
    }),
    ...board.workingChats.map(({ id, title, labels, answerAt, ai, worker, replyBlocked }) => {
      const stateText = worker ? tr`워커 작업 · ${looseWorkerText(worker, board.readAt)}` : tr`대화 작업`
      return { ...blank, id, title, labels, ai, chatAt: replyBlocked ? { kind: 'none' } : answerAt, status: isIdle(worker) ? 'waiting' : 'in_progress', stateText }
    })
  ]
  return /** @type {FlowTask[]} */ (/** @type {unknown} */ (cards))
}

/**
 * 흐름 보기에서 고른 작업과 이어진 것. 선을 거슬러 올라간 선행 전부와 따라 내려간 후속 전부, 그리고 고른 작업 자신.
 * 선은 두 끝이 모두 들어 있을 때만 밝게 둔다(0.8.6)
 * @param {{ from: string, to: string }[]} links flowColumns의 선 @param {string} id 고른 작업
 * @returns {Set<string>}
 */
export function flowLinked(links, id) {
  const linked = new Set([id])
  /** @param {'from' | 'to'} near @param {'from' | 'to'} far */
  const walk = (near, far) => {
    const stack = [id]
    const seen = new Set([id])
    while (stack.length) {
      const at = stack.pop()
      for (const link of links) {
        if (link[near] !== at || seen.has(link[far])) continue
        seen.add(link[far])
        linked.add(link[far])
        stack.push(link[far])
      }
    }
  }
  walk('to', 'from')
  walk('from', 'to')
  return linked
}

/**
 * 카드의 「지금 하는 일」 한 줄. 진행 중인 단계가 있으면 「지금」, 없으면 남은 첫 단계를 「다음」으로 적고, 둘 다 없으면 null.
 * 작업 현황 카드와 흐름 보기 상세가 같은 기준을 쓴다
 * @param {OpenTask['steps']} steps @returns {[string, string] | null}
 */
export function nowText(steps) {
  const current = steps.filter((step) => step.state === 'now').map((step) => step.name)
  if (current.length) return [tr`지금`, current.join(', ')]
  const next = steps.find((step) => step.state === 'left')
  return next ? [tr`다음`, next.name] : null
}

/**
 * 카드 한 장의 진행률(%). 항목 설명 `## 단계`의 끝낸 단계 수 ÷ 전체 단계 수, 단계가 없으면 null.
 * 작업 현황 카드와 조직 탭 봇 카드가 같은 기준을 쓴다
 * @param {OpenTask['steps']} steps @returns {number | null}
 */
export function stepPercent(steps) {
  const done = steps.filter((step) => step.state === 'done').length
  return steps.length ? Math.floor((done / steps.length) * 100) : null
}

/** 흐름 보기의 열 제목 @param {number} index @param {number} count 열 수 */
export function columnTitle(index, count) {
  if (index === 0) return tr`지금 풀 일`
  return index === count - 1 ? tr`마지막` : tr`그다음`
}

/** @typedef {import('../src/protocol').WorkingChat} WorkingChat */
/**
 * 봇 대화와 그 대화가 맡긴 항목 없는 워커. all은 맡긴 워커 전부, workers는 그 가운데 필터에 맞아 카드를 그릴 것
 * @typedef {{ chat: import('../src/protocol').ParentChat, all: WorkingChat[], workers: WorkingChat[] }} ChatGroup
 */

/**
 * 항목 없는 워커를 맡긴 대화 아래에 묶는다. 맡긴 대화를 모르는 워커와 워커 없는 대화는 그대로 하나씩 둔다.
 * 확인이 필요한 대화는 「내 답을 기다리는 일」의 카드 아래에 묶으므로 rest에서 뺀다. 수는 세지 않는다(summary가 센다)
 * @param {Board} board 거르기 전 @param {Board} shown 거른 뒤
 * @returns {{ groups: Map<string, ChatGroup>, rest: (WorkingChat | ChatGroup)[] }} groups의 열쇠는 대화 카드의 id
 */
export function chatGroups(board, shown) {
  const groups = new Map(
    (shown.parentChats ?? []).map((chat) => {
      const mine = (/** @type {WorkingChat} */ { parent }) => parent === chat.id
      return [chat.id, { chat, all: board.workingChats.filter(mine), workers: shown.workingChats.filter(mine) }]
    })
  )
  // 묶음은 첫 워커의 자리에 두고, 워커가 모두 필터에 가려진 묶음은 맨 뒤에 둔다
  const rows = new Set([...shown.workingChats.map((chat) => groups.get(chat.parent ?? '') ?? chat), ...groups.values()])
  for (const { id } of shown.waitingChats) {
    const group = groups.get(id)
    if (group) rows.delete(group)
  }
  return { groups, rest: [...rows] }
}

/**
 * 부모 대화 아래 접는 줄. 접혀 있거나 필터에 가려진 워커의 상태도 센다
 * @param {ChatGroup} group @returns {{ total: number, states: { label: string, tone: string, count: number }[] }}
 */
export function groupSummary({ all, workers }) {
  const states = ['waiting', 'working', 'done'].map((state) => {
    const { label, tone } = looseState(state)
    return { label, tone, count: all.filter(({ worker }) => looseState(worker?.state ?? null).label === label).length }
  })
  const rows = [...states, { label: tr`필터에 가려짐`, tone: 'off', count: all.length - workers.length }]
  return { total: all.length, states: rows.filter(({ count }) => count) }
}

/** 일하는 워커와 일하는 봇(자기 대화나 맡긴 워커가 일함)의 수. 쉬는 워커는 세지 않고, 맡긴 봇을 모르면 봇 수에서 뺀다 @param {Board['workingChats']} chats */
function busyCounts(chats) {
  const busy = chats.filter(({ worker }) => !isIdle(worker) || worker?.chatBusy)
  return {
    workers: chats.filter(({ worker }) => worker && !isIdle(worker)).length,
    bots: new Set(busy.flatMap(({ labels }) => labels.botId ?? [])).size
  }
}

/** @param {Board} board */
export function summary(board) {
  // 대표 카드에 묶인 실행 항목이 답을 기다려 따로 나온 카드(rep)는 대표 카드가 이미 센 단계를 다시 세지 않는다
  const counted = board.open.filter((task) => !task.rep)
  const steps = counted.flatMap((task) => task.steps)
  const doneSteps = steps.filter((step) => step.state === 'done').length
  // 0.9.6 「답했음」으로 내린 카드는 답 대기에서 빼고 남은 작업에 둔다
  const waits = (/** @type {OpenTask} */ task) => task.status === 'needs_you' && !task.answered
  const asking = board.open.filter(waits)
  // 「답했음」으로 내린 rep 카드는 대표 카드 안에만 둔다
  const rest = board.open.filter((task) => !waits(task) && !task.rep)
  const running = rest.filter((task) => task.status !== 'planned')
  const timed = running.flatMap((task) => (task.eta.kind === 'range' ? [task.eta] : []))
  const finishing = running.filter((task) => task.eta.kind === 'finishing').length
  // 일하는 대화는 단계가 없는 작업과 똑같이 진행률과 종료 시각에서 뺀다.
  const untimed = counted.length - timed.length - finishing + board.workingChats.length
  return {
    percent: steps.length ? Math.floor((doneSteps / steps.length) * 100) : null,
    steps,
    doneSteps,
    /** 열린 항목이 하나도 없고 항목 없는 일만 있을 때 진행률과 종료 시각 대신 보인다. 항목이 있으면 null */
    busy: !board.open.length && (board.workingChats.length || board.waitingChats.length) ? busyCounts(board.workingChats) : null,
    withoutSteps: counted.filter((task) => !task.steps.length).length + board.workingChats.length,
    asking,
    waitingChats: board.waitingChats,
    askingCount: asking.length + board.waitingChats.length,
    rest,
    workingChats: board.workingChats,
    restCount: rest.length + board.workingChats.length,
    untimed,
    end: timed.length
      ? range(
          Math.max(...timed.map((eta) => eta.low)),
          Math.max(...timed.map((eta) => eta.high)),
          board.readAt
        )
      : null
  }
}

/** 「프로젝트 없음」을 고른 값. 전체는 null이다 */
export const NO_PROJECT = ''
/** 0.9.10 「기타」를 고른 값. 적힌 이름에서 `*`를 지우므로 프로젝트 이름과 겹치지 않는다 */
export const OTHER_PROJECT = '*'

/**
 * 0.9.10 프로젝트 목록과 필터에 쓰는 이름. 등록된 이름이 없는 작업은 「기타」, 이름이 없으면 「프로젝트 없음」
 * @param {import('../src/protocol').Labels} labels @returns {string[]}
 */
function listedOf(labels) {
  if (!labels.projects.length) return [NO_PROJECT]
  const listed = labels.listed ?? labels.projects
  return listed.length ? listed : [OTHER_PROJECT]
}
/** 자동 새로고침 주기(초). 0은 끔 */
export const PERIODS = [
  { value: 5, label: tr`5초` },
  { value: 10, label: tr`10초` },
  { value: 15, label: tr`15초` },
  { value: 30, label: tr`30초` },
  { value: 60, label: tr`1분` },
  { value: 300, label: tr`5분` },
  { value: 0, label: tr`끔` }
]

/**
 * 다시 열어도 유지하는 값.
 * @typedef {{ bot: string | null, project: string | null, every: number }} View
 */

/** 0.9.54까지 화면에 다르게 적던 이름. 저장해 둔 필터와 고른 봇을 이어 쓴다 @type {Record<string, string>} */
export const OLD_NAMES = { windows: '윈도우', mac: '맥' }
const newBotName = (/** @type {string} */ bot) =>
  Object.entries(OLD_NAMES).reduce((name, [now, old]) => (name.endsWith(`(${old})`) ? `${name.slice(0, -old.length - 2)}(${now})` : name), bot === '주인' ? tr`사용자` : bot)

/** 저장된 값이 없거나 깨졌으면 그 값만 기본값으로 둔다 @param {unknown} stored @returns {View} */
export function parseView(stored) {
  const saved = /** @type {Record<string, unknown>} */ (
    typeof stored === 'object' && stored ? stored : {}
  )
  return {
    bot: typeof saved.bot === 'string' ? newBotName(saved.bot) : null,
    project: typeof saved.project === 'string' ? saved.project : null,
    // 저장된 주기가 없거나 선택지에 없을 때만 기본 10초를 쓴다.
    every: PERIODS.find(({ value }) => value === saved.every)?.value ?? 10
  }
}

/** @param {Board} board @param {View} view @returns {Board} */
export function filterBoard(board, view) {
  const matches = (/** @type {import('../src/protocol').Labels} */ labels) =>
    (view.bot === null || labels.bot === view.bot) &&
    (view.project === null || listedOf(labels).includes(view.project))
  // 대표 카드는 자기나 묶인 실행 항목 가운데 하나라도 맞으면 보인다
  /** @param {{ labels: import('../src/protocol').Labels, members?: unknown }} task */
  const chosen = ({ labels, members }) =>
    matches(labels) || (Array.isArray(members) && members.some((/** @type {import('../src/protocol').Member} */ member) => matches(member.task.labels)))
  const workingChats = board.workingChats.filter(chosen)
  const parents = new Set(workingChats.map(({ parent }) => parent))
  return {
    ...board,
    open: board.open.filter(chosen),
    waitingChats: board.waitingChats.filter(chosen),
    workingChats,
    // 맡긴 워커만 맞아도 어느 대화의 일인지 보이게 부모를 남긴다
    parentChats: (board.parentChats ?? []).filter((chat) => chosen(chat) || parents.has(chat.id)),
    done: board.done.filter(chosen),
    doneWorkers: (board.doneWorkers ?? []).filter(chosen)
  }
}

/**
 * 지금 자료에 있는 봇과 프로젝트. 고른 값이 자료에서 사라져도 선택지에 남겨 조용히 바뀌지 않게 한다.
 * @param {Board} board @param {View} view
 * @returns {Record<'bots' | 'projects', { value: string | null, label: string }[]>}
 */
export function choices(board, view) {
  const labels = [
    ...board.open.flatMap((task) => [task.labels, ...(task.members ?? []).map((member) => member.task.labels)]),
    ...[...board.waitingChats, ...board.workingChats, ...board.done, ...(board.doneWorkers ?? [])].map((task) => task.labels)
  ]
  /** @param {string} name */
  const nameOf = (name) => (name === OTHER_PROJECT ? tr`기타` : name || tr`프로젝트 없음`)
  /** @param {string[]} found @param {string | null} picked */
  const list = (found, picked) => {
    // 「기타」와 「프로젝트 없음」은 이름 뒤에 이 차례로 둔다
    const last = [OTHER_PROJECT, NO_PROJECT]
    const names = [...new Set(found)].sort((a, b) => last.indexOf(a) - last.indexOf(b) || a.localeCompare(b, 'ko'))
    const all = [
      { value: /** @type {string | null} */ (null), label: tr`전체` },
      ...names.map((name) => ({ value: name, label: nameOf(name) }))
    ]
    if (picked !== null && !names.includes(picked)) {
      all.push({ value: picked, label: tr`${nameOf(picked)} (작업 없음)` })
    }
    return all
  }
  return {
    bots: list(
      labels.map(({ bot }) => bot),
      view.bot
    ),
    projects: list(labels.flatMap(listedOf), view.project)
  }
}

/** 봇 이름마다 늘 같은 색 번호(0~7) @param {string} name */
export function colorOf(name) {
  let sum = 0
  for (const letter of name) sum = (sum * 41 + (letter.codePointAt(0) ?? 0)) % 9973
  return sum % 8
}

/** 문자열의 고정 해시(FNV-1a) @param {string} text */
export function hash(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/** 0.9.41 시스템 기본 계정의 표지. 데이터베이스의 기본 키(Primary Key)를 뜻하는 열쇠 */
const SYSTEM_MARK = '🔑'
/**
 * 계정 메일 앞 표지. 모양과 색이 서로 잘 갈리는 한 글자 이모지 80개(ZWJ 조합 없음).
 * 순서와 개수를 바꾸면 다른 계정의 이모지까지 바뀐다. 0.9.41 SYSTEM_MARK와 겹치던 열쇠 자리만 🧸로 바꿨다
 */
const MAIL_MARKS = [...
  '🍎🍊🍋🍉🍇🍓🍒🍑🍍🥝🥑🍆🥕🌽🥥🍄🥨🧀🍔🍕' +
  '🐶🐱🐭🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🦉🐙🦋🐢' +
  '🌵🌲🌻🌹🍀🌈🌙⭐🔥💧⚡🍩🌊🎈🎁🎯🎲🎸🎺🏀' +
  '⚽🚀🚲🚗⛵🏠🧸🔔💎👑🎩🧲🧭⏰📌📚🎨🧩🪁🛸'
]

/**
 * 0.9.29 계정 메일 앞에 붙일 이모지. 앞뒤 공백을 없애고 소문자로 바꾼 메일의 고정 해시로 고르므로
 * 서비스·컴퓨터·순서·다시 실행과 상관없이 같은 메일이면 늘 같다. 표시용이라 메일 값에는 섞지 않는다
 * @param {string} email @param {boolean} [system] 시스템 기본 계정이면 해시와 상관없이 열쇠
 */
export function mailMark(email, system = false) {
  if (system) return SYSTEM_MARK
  let h = hash(email.trim().toLowerCase())
  // FNV-1a 끝에 비트를 한 번 더 섞어 나머지가 고르게 퍼지게 한다
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h ^= h >>> 13
  return MAIL_MARKS[(h >>> 0) % MAIL_MARKS.length]
}

/** 워커 상태의 이름과 색 이름(CSS의 .run·.ok·.bad·.off) */
export const WORKER_STATES = /** @type {const} */ ({
  running: { label: tr`작업 중`, tone: 'run' },
  succeeded: { label: tr`끝남`, tone: 'ok' },
  failed: { label: tr`실패`, tone: 'bad' },
  stopped: { label: tr`멈춤`, tone: 'off' }
})

/**
 * 카드 맨 아래 접힌 줄. 워커 수와, 하나라도 있는 상태만 작업 중·끝남·실패·멈춤 순으로
 * @param {import('../src/protocol').CardWorker[]} workers
 * @returns {{ total: number, states: { label: string, tone: string, count: number }[] }}
 */
export function workerSummary(workers) {
  const states = Object.entries(WORKER_STATES).flatMap(([outcome, { label, tone }]) => {
    const count = workers.filter((worker) => worker.outcome === outcome).length
    return count ? [{ label, tone, count }] : []
  })
  return { total: workers.length, states }
}

/**
 * 대표 카드의 「이 지시의 실행 N」 접는 줄(0.9.8 뒤 시험판). 주인이 알아야 하는 상태를 하나라도 있는 것만 차례로 센다.
 * 답 대기는 「답했음」으로 내리지 않은 것, 실패·멈춘 워커는 실행 항목 카드의 워커 줄과 같은 기준이다
 * @param {import('../src/protocol').Member[]} members
 * @returns {{ total: number, states: { label: string, tone: string, count: number }[] }}
 */
export function memberSummary(members) {
  const open = members.filter((member) => member.closedAt === null).map((member) => member.task)
  const workers = members.flatMap((member) => member.task.workers)
  const rows = [
    { label: tr`답 대기`, tone: 'bad', count: open.filter((task) => task.status === 'needs_you' && !task.answered).length },
    { label: tr`실패 워커`, tone: 'bad', count: workers.filter((worker) => worker.outcome === 'failed').length },
    { label: tr`늦음`, tone: 'bad', count: open.filter((task) => task.lateMinutes).length },
    { label: tr`기다림`, tone: 'off', count: open.filter((task) => task.status === 'waiting').length },
    { label: tr`진행 중`, tone: 'run', count: open.filter((task) => task.status === 'in_progress' || task.answered).length },
    { label: tr`시작 전`, tone: 'off', count: open.filter((task) => task.status === 'planned').length },
    { label: tr`멈춘 워커`, tone: 'off', count: workers.filter((worker) => worker.outcome === 'stopped').length },
    { label: tr`끝남`, tone: 'ok', count: members.length - open.length }
  ]
  return { total: members.length, states: rows.filter((row) => row.count) }
}

/**
 * 펼친 워커 한 명의 두 줄. 윗줄 오른쪽은 상태와 시간(일하는 중이면 「N분째」, 끝났으면 걸린 시간),
 * 아랫줄은 AI · 모델 · 작업 공간. 모르는 값은 그 칸만 뺀다
 * @param {import('../src/protocol').CardWorker} worker @param {number} now @param {(agent: string) => string} aiName
 */
export function workerLines(worker, now, aiName) {
  const { label, tone } = WORKER_STATES[worker.outcome]
  const { startedAt, endedAt } = worker
  const time =
    startedAt === null
      ? ''
      : endedAt === null
        ? worker.outcome === 'running'
          ? tr`${duration((now - startedAt) / MINUTE)}째`
          : ''
        : duration((endedAt - startedAt) / MINUTE)
  const meta = [worker.agent && aiName(worker.agent), worker.model, worker.workspace].filter(Boolean).join(' · ')
  return { tone, state: time ? `${label} · ${time}` : label, meta }
}

/** 봇 그림을 다시 묻는 간격(0.9.2). 원격 봇의 그림을 바꾸면 2분 안에 보이게 */
export const AVATAR_EVERY_MS = 30_000

/**
 * 화면 네 곳(작업 현황·대시보드·흐름 보기·조직 탭)이 함께 쓰는 봇 그림 저장소(0.9.2).
 * 처음 보는 봇과 물은 지 30초가 지난 봇만 묻고, 묻기에 실패하면 보이던 그림을 그대로 둔다.
 * 워커가 null을 주면(그림을 없앴거나 사진을 줄이지 못함) 이름 첫 글자로 돌아간다.
 * @template T
 * @param {(id: string) => Promise<T | null>} ask
 * @param {() => number} now
 */
export function avatarStore(ask, now = () => Date.now()) {
  /** @type {Map<string, T | null>} */
  const values = new Map()
  /** @type {Map<string, number>} */
  const asked = new Map()
  return {
    /** @param {string | null | undefined} id */
    get: (id) => (id ? (values.get(id) ?? null) : null),
    /** 물은 적 있는 봇 id */
    known: () => [...asked.keys()],
    /** @param {(string | null | undefined)[]} ids @returns {Promise<boolean>} 값이 달라진 봇이 있으면 true(다시 그릴 때) */
    async load(ids) {
      const at = now()
      // 주기 타이머가 조금 일찍 돌아도 넘기지 않게 1초 여유
      const due = [...new Set(ids)].filter((id) => typeof id === 'string' && id && at - (asked.get(id) ?? -Infinity) >= AVATAR_EVERY_MS - 1000)
      for (const id of due) asked.set(/** @type {string} */ (id), at)
      const changed = await Promise.all(
        due.map(async (id) => {
          const key = /** @type {string} */ (id)
          const found = await ask(key).then((value) => value ?? null, () => undefined)
          if (found === undefined || JSON.stringify(found) === JSON.stringify(values.get(key) ?? null)) return false
          values.set(key, found)
          return true
        })
      )
      return changed.includes(true)
    }
  }
}
