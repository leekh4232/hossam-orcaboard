// @ts-check
import { assert, test } from 'orca/testing'
import {
  canStop,
  stoppedText,
  numbered,
  replyKey,
  holdCards,
  looseWorkerText,
  replyLead,
  sentText,
  avatarStore,
  AVATAR_EVERY_MS,
  answerText,
  askedText,
  cardPress,
  chatGroups,
  choices,
  columnTitle,
  flowColumns,
  flowLinked,
  nowText,
  stepPercent,
  colorOf,
  duration,
  etaText,
  filterBoard,
  groupSummary,
  NO_PROJECT,
  offlineText,
  OTHER_PROJECT,
  parseView,
  PERIODS,
  range,
  staleText,
  summary,
  waitTree,
  workerLines,
  workerSummary
} from './format.js'
/** @typedef {import('../src/protocol').OpenTask} OpenTask */

/** @type {Pick<import('../src/protocol').Board, 'waitingChats' | 'workingChats' | 'chatsUnread'>} */
const NO_CHATS = { waitingChats: [], workingChats: [], chatsUnread: [] }
const NOW = new Date(2026, 11, 14, 16, 22).getTime()

/** @param {Partial<OpenTask>} more @returns {OpenTask} */
const task = (more) => ({
  id: '1',
  title: '작업',
  status: 'in_progress',
  labels: { bot: '팀장', botId: null, projects: [] },
  steps: [],
  eta: { kind: 'unknown' },
  lateMinutes: null,
  minutes: 1,
  waitsOn: null,
  question: null,
  askedAt: null,
  answeredAt: null,
  answerAt: null,
  askKey: null,
  answered: false,
  number: 1,
  replyBlocked: null,
  chatAt: { kind: 'item' },
  ai: { computer: null, runners: [], unread: false },
  workers: [],
  after: [],
  members: [],
  extras: [],
  ownStatus: null,
  closed: false,
  rep: null,
  ...more
})

test('시간과 시각 범위를 적는다', () => {
  assert.equal(duration(0.2), '1분 미만')
  assert.equal(duration(60), '1시간')
  assert.equal(duration(95), '1시간 35분')
  assert.equal(range(40, 60, NOW), '17:00~17:25')
  assert.equal(range(1, 2, NOW), '16:22~16:25') // 이미 지난 시각으로 시작하지 않음
  assert.equal(range(440, 480, NOW), '23:40~내일 00:25')
})

test('상태에 맞는 종료 문구를 고른다', () => {
  const eta = /** @type {const} */ ({ kind: 'range', low: 48, high: 72 })
  assert.deepEqual(etaText(task({ eta }), NOW), ['예상 종료', '17:10~17:35'])
  assert.deepEqual(etaText(task({ eta, status: 'needs_you' }), NOW), ['', '답하시면 약 1시간 뒤 완료'])
  assert.deepEqual(etaText(task({ eta, status: 'planned' }), NOW), ['', '시작하면 약 1시간'])
  // 0.8.2: 언제 끝날지 모르면 자리 채움 글 없이 뺀다
  assert.equal(etaText(task({}), NOW), null)
})

// 0.9.6 「답했음」으로 내린 답 대기 카드는 답 대기 수에서 빼고 남은 작업에 두며, 종료 문구도 남은 작업처럼 쓴다
test('답했음으로 내린 카드는 남은 작업으로 세고 답 대기 수에서 뺀다', () => {
  const eta = /** @type {const} */ ({ kind: 'range', low: 48, high: 72 })
  const down = task({ id: 'down', eta, status: 'needs_you', askKey: 's1 ', answered: true })
  const up = task({ id: 'up', status: 'needs_you', askKey: 's2 ' })
  const all = summary({ readAt: NOW, open: [down, up], done: [], offline: [], ...NO_CHATS })
  assert.deepEqual(all.asking.map(({ id }) => id), ['up'])
  assert.deepEqual(all.rest.map(({ id }) => id), ['down'])
  assert.equal(all.askingCount, 1)
  assert.deepEqual(etaText(down, NOW), ['예상 종료', '17:10~17:35'])
})

test('단계가 없는 항목은 전체 진행률에서 빼고 그 수를 센다', () => {
  const steps = /** @type {OpenTask['steps']} */ ([
    { name: '가', state: 'done', estimate: null },
    { name: '나', state: 'now', estimate: null },
    { name: '다', state: 'left', estimate: null }
  ])
  const eta = /** @type {const} */ ({ kind: 'range', low: 8, high: 12 })
  const open = [task({ steps, eta }), task({}), task({ status: 'needs_you' })]
  const all = summary({ readAt: NOW, open, done: [], offline: [], ...NO_CHATS })
  assert.equal(all.percent, 33)
  assert.equal(all.withoutSteps, 2)
  assert.equal(all.rest.length, 2)
  assert.equal(all.asking.length, 1)
  assert.equal(all.untimed, 2)
  assert.equal(all.end, '16:30~16:35')
  assert.equal(summary({ readAt: NOW, open: [task({})], done: [], offline: [], ...NO_CHATS }).percent, null)
})

const ALL = parseView(null)
/** @param {string} bot @param {...string} projects */
const labels = (bot, ...projects) => ({ bot, botId: null, projects })
const eta = /** @type {const} */ ({ kind: 'range', low: 8, high: 12 })
/** @type {import('../src/protocol').Board} */
const mixed = {
  readAt: NOW,
  offline: [],
  ...NO_CHATS,
  open: [
    task({ id: 'a', labels: labels('팀장', 'soriamp', 'blog'), steps: [{ name: '가', state: 'done', estimate: null }] }),
    task({ id: 'b', labels: labels('비서(윈도우)', 'soriamp'), steps: [{ name: '나', state: 'now', estimate: null }], eta }),
    task({ id: 'c', labels: labels('팀장'), status: 'needs_you' })
  ],
  done: [{ id: 'd', number: 4, replyBlocked: null, title: '끝', labels: labels('팀장', 'blog'), closedAt: NOW, minutes: 1 }]
}
/** @param {Partial<import('./format.js').View>} view */
const ids = (view) => {
  const { open, done } = filterBoard(mixed, { ...ALL, ...view })
  return [...open, ...done].map(({ id }) => id).join('')
}

test('봇과 프로젝트로 거르고, 둘을 함께 걸 수 있다', () => {
  assert.equal(ids({}), 'abcd')
  assert.equal(ids({ bot: '팀장' }), 'acd')
  assert.equal(ids({ project: 'soriamp' }), 'ab')
  assert.equal(ids({ project: 'blog' }), 'ad') // 여러 프로젝트에 걸친 작업은 양쪽에서 나온다
  assert.equal(ids({ bot: '팀장', project: 'soriamp' }), 'a')
  assert.equal(ids({ project: NO_PROJECT }), 'c')
})

test('거른 작업만으로 요약을 다시 계산한다', () => {
  assert.equal(summary(mixed).percent, 50)
  const only = summary(filterBoard(mixed, { ...ALL, bot: '비서(윈도우)' }))
  assert.deepEqual([only.percent, only.rest.length, only.asking.length], [0, 1, 0])
  assert.equal(only.end, '16:30~16:35')
  assert.equal(summary(filterBoard(mixed, { ...ALL, bot: '팀장' })).end, null)
})

test('선택지는 자료에 있는 것만 보이되, 고른 값은 사라져도 남긴다', () => {
  const { bots, projects } = choices(mixed, { ...ALL, bot: '조교' })
  assert.deepEqual(
    bots.map(({ label }) => label),
    ['전체', '비서(윈도우)', '팀장', '조교 (작업 없음)']
  )
  assert.deepEqual(
    projects.map(({ label }) => label),
    ['전체', 'blog', 'soriamp', '프로젝트 없음']
  )
})

// 0.9.10: 목록에는 그 컴퓨터에 등록된 이름(labels.listed)만 올리고, 등록된 이름이 없는 작업은 「기타」에 넣는다
test('프로젝트 목록은 등록된 이름, 기타, 프로젝트 없음 차례이고 어느 작업도 빠지지 않는다', () => {
  /** @param {string} id @param {string[]} projects @param {string[]} [listed] */
  const tagged = (id, projects, listed) =>
    task({ id, labels: { bot: '팀장', botId: null, projects, ...(listed ? { listed } : {}) } })
  /** @type {import('../src/protocol').Board} */
  const board = {
    readAt: NOW,
    offline: [],
    ...NO_CHATS,
    open: [
      tagged('e', ['옛이름'], []), // 등록되지 않은 이름만 있음: 기타
      tagged('f', ['소리앱', '지운앱'], ['소리앱']), // 등록된 이름에만 넣음
      tagged('g', ['원격앱']), // 등록 목록을 못 읽은 컴퓨터: 적힌 이름 그대로
      tagged('h', [], []), // 이름 없음
      { ...tagged('i', ['대표앱'], []), members: [{ task: tagged('j', ['가나앱'], ['가나앱']), closedAt: null }] }
    ],
    done: [{ id: 'k', number: 9, replyBlocked: null, title: '끝', labels: { bot: '팀장', botId: null, projects: ['옛이름'], listed: [] }, closedAt: NOW, minutes: 1 }]
  }
  const { projects } = choices(board, ALL)
  assert.deepEqual(
    projects.map(({ label }) => label),
    ['전체', '가나앱', '소리앱', '원격앱', '기타', '프로젝트 없음']
  )
  /** @param {string | null} project */
  const shown = (project) => {
    const { open, done } = filterBoard(board, { ...ALL, project })
    return [...open, ...done].map(({ id }) => id).join('')
  }
  assert.equal(shown(null), 'efghik')
  assert.equal(shown(OTHER_PROJECT), 'eik')
  assert.equal(shown('소리앱'), 'f')
  assert.equal(shown('지운앱'), '')
  assert.equal(shown('원격앱'), 'g')
  assert.equal(shown('가나앱'), 'i') // 대표 카드는 묶인 실행 항목의 프로젝트로도 보인다
  assert.equal(shown(NO_PROJECT), 'h')
  // 목록의 어느 칸에도 들지 않는 작업이 없다
  const seen = new Set(projects.slice(1).flatMap(({ value }) => shown(value).split('')))
  assert.deepEqual([...seen].sort().join(''), 'efghik')
  // 고른 「기타」나 이름이 목록에서 사라지면 (작업 없음)으로 남긴다
  const empty = { ...board, open: [], done: [] }
  assert.deepEqual(choices(empty, { ...ALL, project: OTHER_PROJECT }).projects.map(({ label }) => label), ['전체', '기타 (작업 없음)'])
  assert.deepEqual(choices(board, { ...ALL, project: '지운앱' }).projects.at(-1)?.label, '지운앱 (작업 없음)')
})

test('저장된 값이 깨졌으면 기본값을 쓴다', () => {
  assert.deepEqual(ALL, { bot: null, project: null, every: 10 })
  assert.deepEqual(PERIODS.map(({ label }) => label), ['5초', '10초', '15초', '30초', '1분', '5분', '끔'])
  // 이미 골라 둔 주기는 기본값이 바뀌어도 그대로 둔다.
  assert.equal(parseView({ every: 30 }).every, 30)
  assert.equal(parseView({ every: 5 }).every, 5)
  assert.deepEqual(parseView('엉뚱한 값'), ALL)
  assert.deepEqual(parseView({ bot: 3, project: '', every: 7 }), { ...ALL, project: NO_PROJECT })
  assert.deepEqual(parseView({ bot: '팀장', every: 0 }), { ...ALL, bot: '팀장', every: 0 })
})

test('지금 있는 봇들의 색이 서로 다르다', () => {
  assert.equal(new Set(['개발팀장', '쭈조교', '쭈비서(윈도우)', '주인'].map(colorOf)).size, 4)
})

test('꺼진 컴퓨터의 작업이 언제 읽은 것인지 알린다', () => {
  const at = new Date(2026, 11, 14, 14, 5).getTime()
  assert.equal(
    offlineText({ name: '윈도우', doneReadAt: at }, NOW),
    '윈도우: 연결 안 됨. 끝낸 작업은 14:05에 읽은 것이고, 읽지 못한 남은 작업은 빠져 있습니다.'
  )
  assert.match(offlineText({ name: '윈도우', doneReadAt: at }, NOW + 86_400_000), /12\/14 14:05에/)
  assert.equal(
    offlineText({ name: '맥', doneReadAt: null }, NOW),
    '맥: 연결 안 됨. 읽지 못한 작업은 빠져 있습니다.'
  )
})

test('이 화면에서 열 수 없는 질문은 어디에서 볼지 알린다', () => {
  assert.equal(answerText({ kind: 'chat' }), null)
  assert.equal(answerText({ kind: 'item' }), null)
  assert.equal(answerText({ kind: 'computer', name: '윈도우' }), '윈도우에서 확인하세요')
  assert.match(answerText({ kind: 'none' }) ?? '', /봇의 항목에서 확인하세요/)
  // 열 수 있어도 답이 간 것처럼 적지 않고, 열리지 않을 때 볼 곳을 남긴다
  const remote = answerText({ kind: 'remote', name: '윈도우' }) ?? ''
  assert.match(remote, /윈도우에서 확인하세요$/)
  assert.match(remote, /답 단추/)
  assert.ok(!/답했|보냈/.test(remote))
})

test('항목이 아닌 답 대기는 기다리는 수에만 넣고, 필터를 똑같이 적용한다', () => {
  /** @param {string} id @param {string} bot @returns {import('../src/protocol').WaitingChat} */
  const chat = (id, bot) => ({ id, title: 'Home', labels: labels(bot), answerAt: { kind: 'chat' } })
  const board = { ...mixed, waitingChats: [chat('x', '팀장'), chat('y', '조교')] }
  const { askingCount, waitingChats, ...rest } = summary(board)
  const { askingCount: before, waitingChats: none, ...same } = summary(mixed)
  assert.deepEqual([askingCount, before], [3, 1])
  assert.deepEqual([waitingChats.length, none.length], [2, 0])
  assert.deepEqual(rest, same) // 진행률, 남은 작업 수, 예상 시각은 그대로
  assert.equal(summary(filterBoard(board, { ...ALL, bot: '조교' })).askingCount, 1)
  assert.equal(summary(filterBoard(board, { ...ALL, project: 'soriamp' })).askingCount, 0)
  assert.ok(choices(board, ALL).bots.some(({ value }) => value === '조교'))
})

test('일하는 대화는 남은 작업 수에 넣고, 진행률과 예상 시각은 단계 없는 작업처럼 뺀다', () => {
  /** @param {string} id @param {string} bot @returns {import('../src/protocol').WorkingChat} */
  const chat = (id, bot) => ({
    id,
    title: '일',
    labels: labels(bot),
    answerAt: { kind: 'chat' },
    ai: { computer: null, runners: [], unread: false }
  })
  const board = { ...mixed, workingChats: [chat('x', '팀장'), chat('y', '조교')] }
  const now = summary(board)
  const before = summary(mixed)
  assert.equal(now.restCount, before.restCount + 2)
  assert.equal(now.withoutSteps, before.withoutSteps + 2)
  assert.equal(now.untimed, before.untimed + 2)
  assert.deepEqual([now.percent, now.end, now.askingCount], [before.percent, before.end, before.askingCount])
  assert.equal(summary(filterBoard(board, { ...ALL, bot: '조교' })).workingChats.length, 1)
  assert.equal(summary(filterBoard(board, { ...ALL, project: 'soriamp' })).workingChats.length, 0)
  assert.ok(choices(board, ALL).bots.some(({ value }) => value === '조교'))
})

// 0.8.2: 상자를 누르면 맡은 봇의 대화를(옛 「채팅」 단추), 「대시보드」 단추는 타임라인을 연다.
test('상자를 누르면 대화를 열고, 단추는 상자까지 전해져도 그 단추의 일만 한다', () => {
  // 단추 밖이나 제목 단추(data-action="chat")를 누름: 맡은 봇의 대화
  assert.equal(cardPress(undefined, { kind: 'item' }), 'chat')
  assert.equal(cardPress('chat', { kind: 'item' }), 'chat')
  assert.equal(cardPress(undefined, { kind: 'chat' }), 'chat')
  // 「대시보드」 단추: 항목 카드도 대화도 열지 않는다
  assert.equal(cardPress('timeline', { kind: 'item' }), 'timeline')
  assert.equal(cardPress('timeline', { kind: 'computer', name: '윈도우' }), 'timeline')
  // 이 컴퓨터에서 열 수 없는 작업
  assert.equal(cardPress(undefined, { kind: 'computer', name: '윈도우' }), null)
  assert.equal(cardPress('chat', { kind: 'computer', name: '윈도우' }), null)
  assert.equal(cardPress(undefined, { kind: 'none' }), null)
  assert.equal(cardPress(undefined, null), null)
})

test('질문 시각을 적고, 답한 뒤 다시 물었으면 앞 답 시각을 붙인다', () => {
  const MIN = 60_000
  assert.equal(askedText({ askedAt: null, answeredAt: null }, NOW), null)
  assert.deepEqual(askedText({ askedAt: NOW - 5 * MIN, answeredAt: null }, NOW), { asked: '16:17에 물음', again: null })
  assert.deepEqual(askedText({ askedAt: NOW - 2 * MIN, answeredAt: NOW - 3 * MIN }, NOW), {
    asked: '16:20에 물음',
    again: '방금 다시 물음 · 앞 답 16:19'
  })
  // 한참 뒤에 다시 물으면 「방금」을 붙이지 않는다
  assert.equal(askedText({ askedAt: NOW - 2 * MIN, answeredAt: NOW - 60 * MIN }, NOW)?.again, '다시 물음 · 앞 답 15:22')
})

test('갱신이 주기보다 30초 넘게, 그리고 1분 넘게 멈추면 경고한다', () => {
  const SEC = 1000
  assert.equal(staleText(NOW - 60 * SEC, NOW, 30), null)
  assert.match(staleText(NOW - 61 * SEC, NOW, 30) ?? '', /^갱신이 멈췄습니다\. 화면은 1분 전\(16:20\)/)
  // 5분마다 읽으면 5분 30초까지는 정상이다
  assert.equal(staleText(NOW - 330 * SEC, NOW, 300), null)
  assert.match(staleText(NOW - 331 * SEC, NOW, 300) ?? '', /^갱신이 멈췄습니다/)
  assert.match(staleText(NOW - 2 * 60 * SEC, NOW, 0) ?? '', /^자동 새로고침이 꺼져 있어/)
})

test('워커 줄은 상태별 수를 있는 것만 적고, 모르는 값은 그 칸만 뺀다', () => {
  /** @param {Partial<import('../src/protocol').CardWorker>} more @returns {import('../src/protocol').CardWorker} */
  const worker = (more) => ({ id: 'c1', title: '일', outcome: 'running', startedAt: NOW - 18 * 60_000, endedAt: null, agent: 'claude', model: 'claude-opus-5-5', workspace: 'hom-merge', openable: true, ...more })
  const workers = [worker({}), worker({ outcome: 'succeeded', endedAt: NOW - 9 * 60_000 }), worker({ outcome: 'failed' })]
  assert.deepEqual(workerSummary(workers), {
    total: 3,
    states: [
      { label: '작업 중', tone: 'run', count: 1 },
      { label: '끝남', tone: 'ok', count: 1 },
      { label: '실패', tone: 'bad', count: 1 }
    ]
  })
  const name = (/** @type {string} */ agent) => (agent === 'claude' ? 'Claude' : agent)
  assert.deepEqual(workerLines(workers[0], NOW, name), { tone: 'run', state: '작업 중 · 18분째', meta: 'Claude · claude-opus-5-5 · hom-merge' })
  assert.deepEqual(workerLines(workers[1], NOW, name), { tone: 'ok', state: '끝남 · 9분', meta: 'Claude · claude-opus-5-5 · hom-merge' })
  assert.deepEqual(workerLines(worker({ outcome: 'stopped', startedAt: null, model: null, workspace: null }), NOW, name), { tone: 'off', state: '멈춤', meta: 'Claude' })
})

/** @param {ReturnType<typeof waitTree>} tree */
const shape = (tree) => ({
  roots: tree.roots.map(({ id }) => id),
  children: Object.fromEntries([...tree.children].map(([id, list]) => [id, list.map((child) => child.id)])),
  count: Object.fromEntries([...tree.count].filter(([, n]) => n))
})

test('선행 작업 아래에 기다리는 작업을 여러 단계로 놓는다', () => {
  const tasks = [
    task({ id: 'a', after: ['b'] }),
    task({ id: 'b', status: 'needs_you' }),
    task({ id: 'c', after: ['a'] }),
    task({ id: 'd', after: ['a'] }),
    task({ id: 'e' })
  ]
  assert.deepEqual(shape(waitTree(tasks)), {
    roots: ['b', 'e'],
    children: { b: ['a'], a: ['c', 'd'] },
    count: { b: 3, a: 2 }
  })
})

test('끝났거나 보드에 없는 선행은 건너뛰고, 여럿이면 열린 것 가운데 적힌 순서의 첫째 아래에 둔다', () => {
  // done은 끝나서 보드의 열린 목록에 없다.
  const tasks = [task({ id: 'a', after: ['done', 'c', 'b'] }), task({ id: 'b' }), task({ id: 'c' }), task({ id: 'x', after: ['done'] })]
  assert.deepEqual(shape(waitTree(tasks)), { roots: ['b', 'c', 'x'], children: { c: ['a'] }, count: { c: 1 } })
})

test('서로를 기다리는 순환은 그 연결을 버리고 따로 둔다', () => {
  const tasks = [
    task({ id: 'a', after: ['b'] }),
    task({ id: 'b', after: ['c'] }),
    task({ id: 'c', after: ['a'] }),
    task({ id: 'd', after: ['b'] }),
    task({ id: 'e', after: ['e'] })
  ]
  assert.deepEqual(shape(waitTree(tasks)), { roots: ['a', 'b', 'c', 'e'], children: { b: ['d'] }, count: { b: 1 } })
})

test('선행이 없으면 받은 차례 그대로 따로 둔다', () => {
  const tasks = [task({ id: 'a' }), task({ id: 'b' })]
  assert.deepEqual(shape(waitTree(tasks)), { roots: ['a', 'b'], children: {}, count: {} })
})

/** @param {ReturnType<typeof flowColumns>} flow */
const flowShape = (flow) => ({
  columns: flow.columns.map((column) => column.map(({ id }) => id)),
  links: flow.links.map(({ from, to }) => `${from}>${to}`)
})

test('흐름 보기는 선행이 없는 작업을 첫 열에, 기다리는 작업을 다음 열에 여러 단계로 놓는다', () => {
  const tasks = [
    task({ id: '43', after: ['42'] }),
    task({ id: '49', status: 'needs_you' }),
    task({ id: '42', after: ['49'] }),
    task({ id: '44', after: ['42'] }),
    task({ id: '45', after: ['42'] }),
    task({ id: 'x' })
  ]
  assert.deepEqual(flowShape(flowColumns(tasks)), {
    columns: [['49', 'x'], ['42'], ['43', '44', '45']],
    links: ['42>43', '49>42', '42>44', '42>45']
  })
})

test('흐름 보기는 선행이 여럿이면 가장 뒤 열의 다음에 두고 선은 선행마다 긋는다', () => {
  const tasks = [task({ id: 'a' }), task({ id: 'b', after: ['a'] }), task({ id: 'c', after: ['a', 'b', 'a'] })]
  assert.deepEqual(flowShape(flowColumns(tasks)), { columns: [['a'], ['b'], ['c']], links: ['a>b', 'a>c', 'b>c'] })
})

test('흐름 보기는 끝났거나 보드에 없는 선행을 없는 것으로 본다', () => {
  const tasks = [task({ id: 'a', after: ['done'] }), task({ id: 'b', after: ['done', 'a'] })]
  assert.deepEqual(flowShape(flowColumns(tasks)), { columns: [['a'], ['b']], links: ['a>b'] })
})

test('흐름 보기는 서로를 기다리는 고리의 연결을 버린다', () => {
  const tasks = [
    task({ id: 'a', after: ['b'] }),
    task({ id: 'b', after: ['c'] }),
    task({ id: 'c', after: ['a'] }),
    task({ id: 'd', after: ['b'] }),
    task({ id: 'e', after: ['e'] })
  ]
  assert.deepEqual(flowShape(flowColumns(tasks)), { columns: [['a', 'b', 'c', 'e'], ['d']], links: ['b>d'] })
})

test('흐름 보기는 선후관계가 없으면 한 열이고 제목은 「지금 풀 일」뿐이다', () => {
  assert.deepEqual(flowShape(flowColumns([task({ id: 'a' }), task({ id: 'b' })])), { columns: [['a', 'b']], links: [] })
  assert.deepEqual(flowShape(flowColumns([])), { columns: [], links: [] })
  assert.equal(columnTitle(0, 1), '지금 풀 일')
  assert.deepEqual([0, 1, 2, 3].map((index) => columnTitle(index, 4)), ['지금 풀 일', '그다음', '그다음', '마지막'])
  assert.deepEqual([0, 1].map((index) => columnTitle(index, 2)), ['지금 풀 일', '마지막'])
})

test('흐름 보기에서 고른 작업의 선행 전부와 후속 전부를 찾는다', () => {
  // a → b → c → d, x → c, b → e. y는 따로 있다
  const links = [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'c' },
    { from: 'c', to: 'd' },
    { from: 'x', to: 'c' },
    { from: 'b', to: 'e' }
  ]
  const sorted = (/** @type {Set<string>} */ set) => [...set].sort()
  assert.deepEqual(sorted(flowLinked(links, 'b')), ['a', 'b', 'c', 'd', 'e'])
  // 후속의 다른 선행(x)은 이어진 것이 아니다
  assert.deepEqual(sorted(flowLinked(links, 'a')), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(sorted(flowLinked(links, 'c')), ['a', 'b', 'c', 'd', 'x'])
  assert.deepEqual(sorted(flowLinked(links, 'y')), ['y'])
})

test('지금 하는 일은 하는 단계, 없으면 남은 첫 단계다', () => {
  /** @param {...[string, 'done' | 'now' | 'left']} steps */
  const of = (...steps) => steps.map(([name, state]) => ({ name, state, estimate: null }))
  assert.deepEqual(nowText(of(['가', 'done'], ['나', 'now'], ['다', 'now'])), ['지금', '나, 다'])
  assert.deepEqual(nowText(of(['가', 'done'], ['나', 'left'], ['다', 'left'])), ['다음', '나'])
  assert.equal(nowText(of(['가', 'done'])), null)
  assert.equal(nowText([]), null)
})

test('카드 진행률은 끝낸 단계 ÷ 전체 단계의 내림, 단계가 없으면 null', () => {
  /** @param {...('done' | 'now' | 'left')} states */
  const of = (...states) => states.map((state) => ({ name: '단계', state, estimate: null }))
  assert.equal(stepPercent(of('done', 'now', 'left')), 33)
  assert.equal(stepPercent(of('done', 'done')), 100)
  assert.equal(stepPercent(of('left')), 0)
  assert.equal(stepPercent([]), null)
})

test('화면의 봇 그림은 30초마다 다시 묻고, 값이 달라졌을 때만 다시 그리며, 잠깐 실패하면 보이던 그림을 둔다', async () => {
  let now = 1_000_000
  /** @type {Record<string, unknown>} */
  const answers = { a: { image: 'data:image/svg+xml;base64,QQ==' }, b: null }
  let fail = false
  /** @type {string[]} */
  const asked = []
  const store = avatarStore(async (id) => {
    asked.push(id)
    if (fail) throw new Error('워커가 내려가는 중')
    return /** @type {any} */ (answers[id])
  }, () => now)
  // 처음: a는 그림이 와서 다시 그림, b는 없음(첫 글자)
  assert.equal(await store.load(['a', 'b', 'a', null]), true)
  assert.deepEqual(store.get('a'), answers.a)
  assert.equal(store.get('b'), null)
  assert.equal(store.get(null), null)
  // 30초 안에는 다시 묻지 않는다
  now += 10_000
  assert.equal(await store.load(['a', 'b']), false)
  assert.equal(asked.length, 2)
  // 30초 뒤 같은 값이면 다시 그리지 않는다
  now += AVATAR_EVERY_MS
  assert.equal(await store.load(['a', 'b']), false)
  assert.equal(asked.length, 4)
  // 원격에서 캐릭터 → 사진으로 바꿈: 새 값으로 다시 그린다
  answers.a = { image: 'data:image/png;base64,iVBORw==' }
  now += AVATAR_EVERY_MS
  assert.equal(await store.load(store.known()), true)
  assert.deepEqual(store.get('a'), answers.a)
  // 잠깐 묻지 못함: 보이던 그림을 그대로 둔다
  fail = true
  now += AVATAR_EVERY_MS
  assert.equal(await store.load(store.known()), false)
  assert.deepEqual(store.get('a'), answers.a)
  // 그림을 없앴거나 사진을 줄이지 못함(워커가 null): 이름 첫 글자로
  fail = false
  answers.a = null
  now += AVATAR_EVERY_MS
  assert.equal(await store.load(store.known()), true)
  assert.equal(store.get('a'), null)
})

test('카드 제목 앞에 항목 번호를 붙이고, 항목 없는 대화는 그대로 둔다', () => {
  assert.equal(numbered({ number: 121 }, '저자 필터'), '#121 저자 필터')
  assert.equal(numbered({}, '대화: 홈'), '대화: 홈')
})

test('답글을 보낸 뒤의 글은 차례 기다림·열지 못함·다른 컴퓨터를 구분한다', () => {
  assert.equal(sentText({ queued: false, opened: true, note: null, computer: null }), '보냈습니다.')
  assert.equal(sentText({ queued: true, opened: true, note: null, computer: null }), '보냈습니다. 대화가 하던 일을 마칠 때까지 차례를 기다립니다.')
  assert.equal(sentText({ queued: false, opened: false, note: '탭 없음', computer: null }), '보냈습니다. 대화는 열지 못했습니다. (탭 없음)')
  assert.equal(sentText({ queued: false, opened: false, note: null, computer: '윈도우' }), '보냈습니다. 이 대화는 윈도우의 Orca에서 열립니다')
})

test('답글 글 칸의 키는 Enter 보내기, Shift+Enter 줄바꿈, Esc 취소이고 한글 조합 중 Enter는 보내지 않는다', () => {
  /** @param {Partial<{ key: string, shiftKey: boolean, isComposing: boolean, keyCode: number }>} more */
  const key = (more) => replyKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, ...more })
  assert.equal(key({}), 'send')
  assert.equal(key({ shiftKey: true }), null)
  assert.equal(key({ isComposing: true }), null)
  assert.equal(key({ keyCode: 229 }), null)
  assert.equal(key({ key: 'Escape', keyCode: 27 }), 'cancel')
  assert.equal(key({ key: 'a', keyCode: 65 }), null)
})

test('답글 글 칸에 쓰는 동안만 카드 목록을 다시 그리지 않는다', () => {
  const open = new Set(['t1'])
  assert.equal(holdCards({ action: 'reply-text', task: 't1' }, open, null), true)
  // 보내는 중이면 결과를 보여야 하므로 그린다
  assert.equal(holdCards({ action: 'reply-text', task: 't1' }, open, 't1'), false)
  // 닫은 글 칸, 다른 단추, 초점 없음은 지금처럼 그린다
  assert.equal(holdCards({ action: 'reply-text', task: 't2' }, open, null), false)
  assert.equal(holdCards({ action: 'reply', task: 't1' }, open, null), false)
  assert.equal(holdCards({}, open, null), false)
  assert.equal(holdCards(null, open, null), false)
})

test('0.9.11 종료 단추는 봇을 아는 열린 항목 카드에만 둔다', () => {
  for (const status of ['planned', 'in_progress', 'waiting', 'needs_you']) {
    assert.equal(canStop({ id: 'u1', status, replyBlocked: null, closed: false }), true)
  }
  assert.equal(canStop({ id: 'u1', status: 'done', replyBlocked: null }), false)
  assert.equal(canStop({ id: 'chat:c1', replyBlocked: null }), false)
  assert.equal(canStop({ id: 'u1', status: 'in_progress', replyBlocked: '윈도우의 Orca에서 답하세요' }), false)
  assert.equal(canStop({ id: 'u1', status: 'in_progress', replyBlocked: null, closed: true }), false)
})

test('0.9.12 종료 단추는 일하는 대화 작업 카드에도 두고, 답을 기다리는 대화 카드에는 두지 않는다', () => {
  assert.equal(canStop({ id: 'chat:c1', replyBlocked: null, chatWork: true }), true)
  assert.equal(canStop({ id: 'chat:c1', chatWork: true }), true)
  assert.equal(canStop({ id: 'chat:c1', replyBlocked: null }), false)
  // 항목 카드는 chatWork가 있어도 상태로만 본다
  assert.equal(canStop({ id: 'u1', status: 'done', chatWork: true }), false)
})

test('0.9.11 종료 알림은 한 일만 적고 항목이 닫혔다고 쓰지 않는다', () => {
  assert.equal(stoppedText({ stopped: 2, queued: false }), '워커 2개 멈춤, 봇에게 종료 요청 보냄. 항목은 봇이 닫습니다')
  assert.equal(stoppedText({ stopped: 0, queued: true }), '봇에게 종료 요청 보냄(대화가 하던 일을 마친 뒤 읽음). 항목은 봇이 닫습니다')
})

test('0.9.12 대화 작업의 종료 알림에는 「항목은 봇이 닫습니다」가 없다', () => {
  assert.equal(stoppedText({ stopped: 1, queued: false }, true), '워커 1개 멈춤, 봇에게 종료 요청 보냄')
  assert.equal(stoppedText({ stopped: 0, queued: true }, true), '봇에게 종료 요청 보냄(대화가 하던 일을 마친 뒤 읽음)')
})

test('워커 카드는 상태와 걸린 시간을 적고, 봇을 알 때만 종료 단추를 두며, 답글 머리말로 워커를 가리킨다(0.9.52)', () => {
  const at = 100 * 60_000
  const worker = { id: 'k1', startedAt: at - 12 * 60_000, chatBusy: false }
  assert.equal(looseWorkerText({ ...worker, state: 'working' }, at), `작업 중 · ${duration(12)}째`)
  assert.equal(looseWorkerText({ ...worker, state: 'done' }, at), `쉬는 중 · ${duration(12)}째`)
  assert.equal(looseWorkerText({ ...worker, state: 'blocked', startedAt: null }, at), '확인 필요')
  assert.equal(canStop({ id: 'worker:k1', chatWork: true, replyBlocked: null }), true)
  assert.equal(canStop({ id: 'worker:k1', chatWork: true, replyBlocked: '봇 모름' }), false)
  assert.equal(replyLead({ title: '일', worker }), '[워커 「일」(k1)에 이어서]')
  assert.equal(replyLead({ number: 3 }), '[항목 #3에 이어서]')
  assert.equal(replyLead({ title: '대화' }), null)
})

test('0.9.55 저장해 둔 봇 필터의 옛 이름을 지금 이름으로 이어 쓴다', () => {
  assert.equal(parseView({ bot: '비서(윈도우)' }).bot, '비서(windows)')
  assert.equal(parseView({ bot: '비서(맥)' }).bot, '비서(mac)')
  assert.equal(parseView({ bot: '주인' }).bot, '사용자')
  assert.equal(parseView({ bot: '비서(내 맥)' }).bot, '비서(내 맥)')
})

test('워커를 맡긴 대화 아래로 묶되 수는 워커로만 세고, 필터에 가려진 것도 알린다', () => {
  /** @param {string} id @param {string | null} state @param {string[]} projects @param {string} [parent] @returns {import('../src/protocol').WorkingChat} */
  const loose = (id, state, projects, parent) => ({
    id: `worker:${id}`, title: id, labels: { bot: '팀장', botId: 'b1', projects }, answerAt: { kind: 'chat' },
    ai: { computer: null, runners: [], unread: false }, worker: { id, startedAt: NOW, state, chatBusy: false }, ...(parent ? { parent } : {})
  })
  /** @param {string} id @param {'idle' | 'check'} state @returns {import('../src/protocol').ParentChat} */
  const parent = (id, state) => ({ id, title: id, labels: { bot: '팀장', botId: 'b1', projects: [] }, answerAt: { kind: 'chat' }, ai: { computer: null, runners: [], unread: false }, state, chatWork: false })
  const board = {
    ...mixed,
    workingChats: [loose('1', 'working', ['a'], 'chat:x'), loose('lost', null, ['a']), loose('2', 'blocked', ['b'], 'chat:x'), loose('3', 'done', ['b'], 'chat:y')],
    parentChats: [parent('chat:x', 'idle'), parent('chat:y', 'check')],
    waitingChats: [{ id: 'chat:y', title: 'y', labels: { bot: '팀장', botId: 'b1', projects: [] }, answerAt: /** @type {const} */ ({ kind: 'chat' }) }]
  }
  /** @param {ReturnType<typeof chatGroups>['rest']} rows */
  const names = (rows) => rows.map((row) => ('all' in row ? [row.chat.id, ...row.workers.map(({ id }) => id)] : row.id))
  const all = chatGroups(board, filterBoard(board, ALL))
  // 확인이 필요한 대화(chat:y)는 「내 답을 기다리는 일」의 카드 아래에 둔다
  assert.deepEqual(names(all.rest), [['chat:x', 'worker:1', 'worker:2'], 'worker:lost'])
  assert.deepEqual(all.groups.get('chat:y')?.workers.map(({ id }) => id), ['worker:3'])
  assert.deepEqual(groupSummary(/** @type {import('./format.js').ChatGroup} */ (all.groups.get('chat:x'))).states.map(({ label, count }) => [label, count]), [['확인 필요', 1], ['작업 중', 1]])
  // 부모는 어느 수에도 들어가지 않는다
  assert.deepEqual(summary(board), summary({ ...board, parentChats: [] }))
  assert.deepEqual(choices(board, ALL), choices({ ...board, parentChats: [] }, ALL))
  // 워커만 필터에 맞아도 부모가 남고, 가려진 워커의 확인 필요도 센다
  const shown = filterBoard(board, { ...ALL, project: 'a' })
  const some = chatGroups(board, shown)
  assert.deepEqual(names(some.rest), [['chat:x', 'worker:1'], 'worker:lost'])
  assert.deepEqual(groupSummary(/** @type {import('./format.js').ChatGroup} */ (some.groups.get('chat:x'))).states.map(({ label, count }) => [label, count]), [['확인 필요', 1], ['작업 중', 1], ['필터에 가려짐', 1]])
  assert.equal(summary(shown).workingChats.length, 2)
})
