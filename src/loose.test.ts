// 항목 없는 대화와 워커의 대시보드: 자료 계산과 「대시보드」 단추
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { filterBoard, parseView, summary } from '../panel/format.js'
import { botLoads, botWork, looseTasks } from '../panel/office/view.js'
import { looseFacts, looseState } from '../timeline/format.js'
import { createBoardReader, type Known, type LooseTask } from './board'
import type { createWorkerReader, WorkerRun } from './detail'
import { createFinder } from './find'
import { createLooseReader } from './loose'
import type { Board, TaskDetail, WorkingChat } from './protocol'

const NOW = new Date(2026, 11, 16, 15, 0).getTime() // 수요일
const MIN = 60_000
const DAY = 24 * 60 * MIN
const iso = (at: number) => new Date(at).toISOString()

const labels = { bot: '팀장', botId: 'b1', projects: [], listed: [] }
const ai = { computer: null, runners: [{ agent: 'claude', model: null, effort: null, configured: false }], unread: false }
const loose = (id: string, more: Partial<LooseTask> = {}): LooseTask => ({ id, title: '조사', labels, ai, on: [], botId: 'b1', chatId: 'c1', ...more })
const run = (id: string, more: Partial<WorkerRun> = {}): WorkerRun => ({
  id, title: `일 ${id}`, model: null, agent: 'claude', sessionId: `s-${id}`, here: true, workspace: null, terminal: null, shared: false,
  startedAt: NOW - 30 * MIN, endedAt: null, outcome: 'running', report: null, note: null, ...more
})

const factsOf = (detail: TaskDetail) => Object.fromEntries(looseFacts(detail, detail.loose!, () => 'Claude').map(({ label, value }) => [label, value]))

/** 정해 둔 워커를 주는 읽개. 값을 바꿔 가며 다시 읽는다 */
function setup() {
  const orca = {
    agents: [] as unknown[],
    chats: [] as unknown[],
    rows: [] as { dispatchId: string; taskId: string }[],
    origins: {} as Record<string, { chat: string | null; origin?: string }>,
    runs: {} as Record<string, WorkerRun>,
    unread: false
  }
  const runOrca = async (args: string[]) => {
    const line = args.join(' ')
    if (line === 'agent list') return { agents: orca.agents }
    if (line === 'bot chats --bot b1') return { chats: orca.chats }
    if (line === 'orchestration worker-list') return { workers: orca.rows }
    if (line.startsWith('orchestration dispatch-show --task t-')) {
      const id = args[3].slice(2)
      return { dispatch: { id, creator_orca_session_id: orca.origins[id].chat, origin_ref: orca.origins[id].origin ?? null } }
    }
    throw new Error(`모르는 명령: ${line}`)
  }
  const readWorkers = (async (_uid, links) => ({ runs: links.flatMap(({ ref }) => orca.runs[ref] ?? []), unread: orca.unread })) as ReturnType<typeof createWorkerReader>
  return { orca, ...createLooseReader(runOrca, readWorkers) }
}

test('워커: 맡긴 시각부터의 지난 시간과 마지막 활동만 주고, 끝나면 결과를, 끊기면 마지막 내용을 준다', async () => {
  const { orca, read } = setup()
  const task = loose('worker:d1')
  orca.runs.d1 = run('d1', { note: { text: '절반 함 a.b@example.com', at: NOW - 5 * MIN } })
  orca.agents = [{ orcaSessionId: 'S-D1', state: 'working', updatedAt: NOW - 2 * MIN, lastAssistantMessage: '확인 중 a.b@example.com' }]
  const working = await read(task, NOW)
  assert.deepEqual(working.loose, {
    kind: 'worker', state: 'working', outcome: null, activeAt: NOW - 2 * MIN, said: '확인 중 (메일 주소)', note: { text: '절반 함 (메일 주소)', at: NOW - 5 * MIN }, stale: false
  })
  assert.deepEqual([working.startedAt, working.closedAt, working.task.steps, working.task.eta], [NOW - 30 * MIN, null, [], { kind: 'unknown' }])
  assert.deepEqual(factsOf(working), { '지금 상태': '작업 중', '맡긴 시각': '14:30', '맡긴 뒤 지난 시간': '30분', '마지막 활동': '14:58', AI: 'Claude' })

  // 차례를 마친 것은 끝난 것이 아니다
  orca.agents = [{ orcaSessionId: 's-d1', state: 'done', updatedAt: NOW }]
  assert.equal(looseState((await read(task, NOW)).loose!), '쉬는 중')

  // 읽지 못하면 앞서 읽은 내용을 그대로 준다
  orca.unread = true
  orca.runs = {}
  const stale = await read(task, NOW + MIN)
  assert.deepEqual([stale.loose?.stale, stale.readAt, stale.startedAt], [true, NOW, NOW - 30 * MIN])

  orca.unread = false
  orca.runs.d1 = run('d1', { outcome: 'succeeded', endedAt: NOW - 10 * MIN })
  const ended = await read(task, NOW)
  assert.deepEqual([ended.loose?.state, ended.closedAt], ['ended', NOW - 10 * MIN])
  assert.deepEqual(factsOf(ended), { 결과: '완료', '맡긴 시각': '14:30', '끝난 시각': '14:50', '맡겨서 끝날 때까지': '20분', AI: 'Claude' })
})

test('대화: 시작 시각을 지어내지 않고, 오늘 맡긴 항목 없는 워커만 세고, 닫혀도 마지막 내용을 준다', async () => {
  const { orca, read } = setup()
  const task = loose('chat:c1')
  orca.chats = [{ id: 'c1', title: '새 기능', lastActivityAt: NOW - MIN }]
  orca.agents = [{ orcaSessionId: 'c1', state: 'working', updatedAt: NOW - MIN, lastAssistantMessage: '하고 있습니다' }]
  orca.origins = { now: { chat: 'C1' }, item: { chat: 'c1', origin: 'bot-item:u1' }, other: { chat: 'c2' }, old: { chat: 'c1' }, done: { chat: 'c1' } }
  orca.rows = Object.keys(orca.origins).map((dispatchId) => ({ dispatchId, taskId: `t-${dispatchId}` }))
  orca.runs = {
    now: run('now'), item: run('item'), other: run('other'),
    old: run('old', { startedAt: NOW - 2 * DAY, endedAt: NOW - 2 * DAY + MIN, outcome: 'succeeded' }),
    done: run('done', { endedAt: NOW - 5 * MIN, outcome: 'succeeded' })
  }
  const open = await read(task, NOW)
  assert.deepEqual([open.startedAt, open.closedAt, open.loose?.said], [null, null, '하고 있습니다'])
  assert.deepEqual(factsOf(open), { '지금 상태': '작업 중', '맡긴 워커': '2개 (1개 진행 중)', '마지막 활동': '14:59', AI: 'Claude' })

  orca.chats = []
  orca.agents = []
  const closed = await read(task, NOW + MIN)
  assert.deepEqual([closed.loose?.state, closed.loose?.said, closed.loose?.activeAt], ['ended', '하고 있습니다', NOW - MIN])
  assert.equal(looseState(closed.loose!), '닫힌 대화')
})

test('현황: 이번 주에 잘 끝난 항목 없는 워커만 따로 주고, 끝난 뒤에도 대시보드가 찾는다', async () => {
  const ended: Record<string, { at: number; origin?: string }> = {
    free: { at: NOW - 20 * MIN },
    linked: { at: NOW - 20 * MIN },
    origin: { at: NOW - 20 * MIN, origin: 'bot-item:gone' },
    old: { at: NOW - 8 * DAY }
  }
  const item = {
    uid: 'u1', number: 1, title: '작업 1', description: null, status: 'waiting', assignee: { kind: 'bot', botId: 'b1', name: '팀장' }, owner: { name: '팀장' },
    question: null, wait: null, version: 1, lastEventId: 'e1', createdAt: NOW - DAY, updatedAt: NOW, closedAt: null, links: [{ kind: 'dispatch', ref: 'linked' }]
  }
  const runOrca = async (args: string[]) => {
    const line = args.join(' ')
    if (line === 'bot list') return { bots: [{ id: 'b1', name: '팀장' }], unreachable: [] }
    if (line.startsWith('agent list')) return { agents: [] }
    if (line.startsWith('bot item list')) return { items: line.includes('done') ? [] : [item] }
    if (line.startsWith('bot item show')) return { events: [] }
    if (line.startsWith('bot chats')) return { chats: [{ id: 'c1', title: 'Home' }] }
    if (line.startsWith('repo list')) return { repos: [] }
    if (line.startsWith('worktree ps')) return { worktrees: [] }
    if (line.startsWith('orchestration worker-list')) return { workers: Object.keys(ended).map((id) => ({ dispatchId: id, taskId: `t-${id}`, state: 'succeeded', liveness: 'exited', workspace: null })) }
    if (line.startsWith('orchestration dispatch-show')) return { dispatch: { id: args[3].slice(2), creator_orca_session_id: 'C1', origin_ref: ended[args[3].slice(2)].origin ?? null } }
    if (line.startsWith('orchestration worker-show')) {
      const { at } = ended[args[3]]
      return { dispatch: { id: args[3], runId: 'run1', taskId: `t-${args[3]}`, createdAt: iso(at - 12 * MIN), completedAt: iso(at) }, worker: { state: 'succeeded' }, settings: {} }
    }
    if (line.startsWith('orchestration task-list')) return { tasks: Object.keys(ended).map((id) => ({ id: `t-${id}`, task_title: `일 ${id}` })) }
    throw new Error(`모르는 명령: ${line}`)
  }
  const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
  const readBoard = createBoardReader(runOrca, known)
  const board = await readBoard(NOW)
  assert.deepEqual(board.doneWorkers, [{ id: 'worker:free', title: '일 free', labels, startedAt: NOW - 32 * MIN, closedAt: NOW - 20 * MIN }])
  assert.deepEqual([board.done, board.doneWorkersUnread], [[], []])

  const finder = createFinder(readBoard, known, () => NOW)
  await finder.check('worker:free')
  assert.equal((await finder.loose('worker:free')).chatId, 'c1')
  await assert.rejects(finder.loose('worker:none'), /찾지 못했습니다/)
})

test('요약과 조직 탭: 열린 항목이 있으면 항목으로만 세고, 하나도 없을 때만 항목 없는 일을 센다', () => {
  const working = (id: string, botId: string, state: string | null): WorkingChat => ({
    id, title: id, labels: { ...labels, bot: botId, botId }, answerAt: { kind: 'chat' }, ai,
    ...(state ? { worker: { id, startedAt: NOW, state, chatBusy: false }, replyBlocked: null } : {})
  }) as WorkingChat
  const workingChats = [working('worker:1', 'b1', 'working'), working('worker:2', 'b1', 'done'), working('chat:3', 'b2', null), working('worker:4', 'b3', 'working')]
  const empty: Board = { readAt: NOW, open: [], waitingChats: [], workingChats, chatsUnread: [], done: [], offline: [] }
  assert.deepEqual(summary(empty).busy, { workers: 2, bots: 3 })
  assert.equal(summary({ ...empty, workingChats: [] }).busy, null)
  // 옛 자료에는 doneWorkers가 없다
  assert.deepEqual(filterBoard(empty, parseView(null)).doneWorkers, [])

  const open = [{ id: 'u1', title: '항목', status: 'planned', labels: { ...labels, bot: 'b3', botId: 'b3' }, steps: [], workers: [], members: [], extras: [], eta: { kind: 'unknown' } }] as unknown as Board['open']
  const mixed = { ...empty, open }
  const bots = ['b1', 'b2', 'b3', 'b4'].map((id) => ({ id, computer: null }))
  assert.equal(summary(mixed).busy, null)
  assert.deepEqual(looseTasks(mixed).map(({ id }) => id), ['worker:1', 'worker:2', 'chat:3'])
  assert.deepEqual(Object.fromEntries(botLoads(mixed, bots)), { b1: 'busy', b2: 'normal', b3: 'idle', b4: 'idle' })
  assert.deepEqual(botWork(mixed, bots).get('b2'), [{ title: 'chat:3', percent: null, loose: true }])
  assert.deepEqual(botWork(mixed, bots).get('b3'), [{ title: '항목', percent: null }])
})

test('「대시보드」 단추: 카드의 종류를 가리지 않고 둔다', () => {
  const read = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8')
  const part = (source: string, name: string) => new RegExp(`\\nfunction ${name}\\([^]*?\\n}\\n`).exec(source)?.[0] ?? ''
  const panel = read('panel/panel.js')
  assert.match(part(panel, 'taskBox'), /\n\s+dashboardButton\(id, title\)\n/)
  for (const name of ['drawTask', 'drawAsking', 'drawWaitingChat', 'drawWorkingChat']) assert.match(part(panel, name), /return taskBox\(/, name)
  assert.match(part(read('timeline/flow.js'), 'drawActions'), /\n\s+button\('task'\),\n/)
})
