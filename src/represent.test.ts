// 대표 카드: 실제 근거로만 잇고, 묶인 실행 항목을 두 번 세지 않는다. 자료는 모두 지어낸 것이다
import { assert, test } from 'orca/testing'
import { createBoardReader } from './board'
import type { OpenTask } from './protocol'
import { applyGroups, chatOfHandle, combineEta, createHandoffReader, mentionedMessages, planGroups, type Handoff, type LinkItem } from './represent'
import { summary } from '../panel/format.js'

const NOW = new Date(2026, 11, 16, 15, 0).getTime() // 수요일
const MIN = 60_000

// 대화 id는 Orca가 주는 모양(uuid)이어야 한다
const CHAT = {
  leadHome: '00000000-0000-4000-8000-000000000001',
  devHome: '00000000-0000-4000-8000-000000000002',
  devJob: '00000000-0000-4000-8000-000000000003',
  devOther: '00000000-0000-4000-8000-000000000004'
}
const handle = (chat: string) => `orca_session_id:${chat}`

function link(uid: string, chatId: string | null, mentions: string[] = [], home = false, createdAt = 0, dispatched = false): LinkItem {
  return { uid, chatId, home, mentions, createdAt, dispatched }
}
const plain = (plan: ReturnType<typeof planGroups>) => ({ groups: [...plan.groups], extras: [...plan.extras] })

test('메시지 id와 대화 핸들을 읽는다', () => {
  const events = [
    { id: 'e1', kind: 'commented', at: 0, data: { text: '전달 완료(msg_0123456789ab). 담당자가 관리' } },
    { id: 'e2', kind: 'commented', at: 0, data: { text: 'msg_0123456789ab 다시' } }
  ]
  assert.deepEqual(mentionedMessages(['설명 msg_ffffffffffff', null], events), ['msg_ffffffffffff', 'msg_0123456789ab'])
  assert.equal(chatOfHandle(handle(CHAT.devJob)), CHAT.devJob)
  assert.equal(chatOfHandle('run:run_1234'), null)
  assert.equal(chatOfHandle('orca_session_id:모양이 아님'), null)
})

test('받은 항목이 메시지 id를 적지 않은 대화는, Home이 아니고 항목이 하나뿐일 때만 잇는다', () => {
  const handoffs = new Map<string, Handoff>([
    ['msg_aaaaaaaaaaaa', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_bbbbbbbbbbbb', { from: CHAT.leadHome, to: CHAT.devHome }],
    ['msg_cccccccccccc', { from: CHAT.leadHome, to: null }]
  ])
  const items = [
    link('send1', CHAT.leadHome, ['msg_aaaaaaaaaaaa'], true, 1),
    link('send2', CHAT.leadHome, ['msg_bbbbbbbbbbbb'], true, 2),
    link('send3', CHAT.leadHome, ['msg_cccccccccccc'], true, 3),
    // 메시지 id를 적지 않은 전달 항목은 잇지 않는다
    link('send4', CHAT.leadHome, [], true, 4),
    link('job', CHAT.devJob, [], false, 10),
    // Home 대화로 받은 일은 어느 항목인지 근거가 없다
    link('direct', CHAT.devHome, [], true, 10)
  ]
  const plan = planGroups(items, handoffs, new Map([[CHAT.devJob, 1], [CHAT.devHome, 1]]))
  assert.deepEqual(plain(plan), { groups: [['send1', ['job']]], extras: [] })
})

test('보낸 대화가 그 항목의 대화가 아니면(남의 메시지 id를 적음) 잇지 않는다', () => {
  const handoffs = new Map<string, Handoff>([['msg_aaaaaaaaaaaa', { from: CHAT.devHome, to: CHAT.devJob }]])
  const items = [link('send', CHAT.leadHome, ['msg_aaaaaaaaaaaa'], true, 1), link('job', CHAT.devJob, [], false, 2)]
  assert.equal(planGroups(items, handoffs, new Map([[CHAT.devJob, 1]])).groups.size, 0)
})

test('받은 대화에 항목이 나중에 하나 더 생기면 이어 둔 것이 풀린다(추측으로 잇지 않음)', () => {
  const handoffs = new Map<string, Handoff>([['msg_aaaaaaaaaaaa', { from: CHAT.leadHome, to: CHAT.devJob }]])
  const before = [link('send', CHAT.leadHome, ['msg_aaaaaaaaaaaa'], true, 1), link('job', CHAT.devJob, [], false, 2)]
  assert.equal(planGroups(before, handoffs, new Map([[CHAT.devJob, 1]])).groups.size, 1)
  // 같은 대화에서 주인이 다른 일을 시켜 항목이 둘이 됨
  const after = [...before, link('other', CHAT.devJob, [], false, 3)]
  assert.equal(planGroups(after, handoffs, new Map([[CHAT.devJob, 2]])).groups.size, 0)
  // 보이는 항목은 하나지만 그 대화의 항목이 모두 몇 개인지 읽지 못했거나(이번 주 전에 닫힘, 취소) 둘 이상이면 잇지 않는다
  assert.equal(planGroups(before, handoffs, new Map()).groups.size, 0)
  assert.equal(planGroups(before, handoffs, new Map([[CHAT.devJob, 2]])).groups.size, 0)
})

test('받은 항목이 같은 메시지 id를 적었으면 대화에 항목이 여럿이어도 그 항목만 잇는다', () => {
  const handoffs = new Map<string, Handoff>([['msg_aaaaaaaaaaaa', { from: CHAT.leadHome, to: CHAT.devJob }]])
  const items = [
    link('send', CHAT.leadHome, ['msg_aaaaaaaaaaaa'], true, 1),
    link('job', CHAT.devJob, ['msg_aaaaaaaaaaaa'], false, 2),
    link('other', CHAT.devJob, [], false, 3)
  ]
  assert.deepEqual(plain(planGroups(items, handoffs, new Map([[CHAT.devJob, 2]]))).groups, [['send', ['job']]])
})

// 실제 사례를 일반화한 자료: 같은 봇이 Home 대화에서 같은 실행 대화로 세 번 넘기고, 실행 항목은 받은 메시지 id를 적어 둠
test('가장 먼저 넘긴 항목이 대표이고, 같은 대화에서 다시 넘긴 항목은 「추가 전달」이며 다른 곳에도 넘겼으면 자기 카드를 둔다', () => {
  const handoffs = new Map<string, Handoff>([
    ['msg_000000000001', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000002', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000003', { from: CHAT.leadHome, to: CHAT.devJob }],
    // 셋째 전달이 함께 보낸, 봇 대화가 아닌 곳(코디네이터 run)으로 간 메시지
    ['msg_000000000004', { from: CHAT.leadHome, to: null }],
    // 실행 봇의 Home 대화(다른 일, 자기 워커가 있음)가 이 실행 대화로 보낸 조율 메시지
    ['msg_000000000005', { from: CHAT.devHome, to: CHAT.devJob }]
  ])
  const items = [
    link('other-job', CHAT.devHome, ['msg_000000000005'], true, 0, true),
    link('first', CHAT.leadHome, ['msg_000000000001'], true, 1),
    link('again', CHAT.leadHome, ['msg_000000000002'], true, 2),
    link('both', CHAT.leadHome, ['msg_000000000003', 'msg_000000000004'], true, 3),
    // 메시지 id가 없는 전달
    link('plain', CHAT.leadHome, [], true, 4),
    link('job', CHAT.devJob, ['msg_000000000001', 'msg_000000000002', 'msg_000000000003'], false, 10, true)
  ]
  const plan = planGroups(items, handoffs, new Map([[CHAT.devJob, 1]]))
  assert.deepEqual(plain(plan), {
    groups: [['first', ['job']]],
    extras: [['first', [{ id: 'again', folded: true }, { id: 'both', folded: false }]]]
  })
})

test('이미 있던 실행 항목에 뒤에 온 전달은 그 카드를 접어 넣지 않는다', () => {
  const handoffs = new Map<string, Handoff>([['msg_aaaaaaaaaaaa', { from: CHAT.leadHome, to: CHAT.devJob }]])
  const items = [link('job', CHAT.devJob, ['msg_aaaaaaaaaaaa'], false, 1), link('later', CHAT.leadHome, ['msg_aaaaaaaaaaaa'], true, 5)]
  assert.deepEqual(plain(planGroups(items, handoffs, new Map([[CHAT.devJob, 1]]))), { groups: [], extras: [] })
})

test('후속 작업: 뒤에 넘긴 항목이 새 실행 항목의 대표이면 자기 카드를 두고 앞 카드에는 「추가 전달」 줄로만 나온다', () => {
  const handoffs = new Map<string, Handoff>([
    ['msg_000000000001', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000002', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000003', { from: CHAT.leadHome, to: CHAT.devOther }]
  ])
  const items = [
    link('first', CHAT.leadHome, ['msg_000000000001'], true, 1),
    link('job', CHAT.devJob, ['msg_000000000001', 'msg_000000000002'], false, 2),
    link('next', CHAT.leadHome, ['msg_000000000002', 'msg_000000000003'], true, 3),
    link('next-job', CHAT.devOther, ['msg_000000000003'], false, 4)
  ]
  assert.deepEqual(plain(planGroups(items, handoffs, new Map())), {
    groups: [['first', ['job']], ['next', ['next-job']]],
    extras: [['first', [{ id: 'next', folded: false }]]]
  })
})

test('워커가 연결된 추가 전달은 접지 않고, 다른 대화가 보낸 전달은 추가 전달로도 묶지 않는다', () => {
  const handoffs = new Map<string, Handoff>([
    ['msg_000000000001', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000002', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000003', { from: CHAT.devHome, to: CHAT.devJob }]
  ])
  const items = [
    link('first', CHAT.leadHome, ['msg_000000000001'], true, 1),
    link('worked', CHAT.leadHome, ['msg_000000000002'], true, 2, true),
    link('elsewhere', CHAT.devHome, ['msg_000000000003'], true, 3),
    link('job', CHAT.devJob, ['msg_000000000001', 'msg_000000000002', 'msg_000000000003'], false, 10)
  ]
  assert.deepEqual(plain(planGroups(items, handoffs, new Map())), {
    groups: [['first', ['job']]],
    extras: [['first', [{ id: 'worked', folded: false }]]]
  })
})

test('여러 단계로 넘긴 일은 맨 위 대표 아래에 모으고, 서로를 가리키는 고리는 잇지 않는다', () => {
  const handoffs = new Map<string, Handoff>([
    ['msg_000000000001', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000002', { from: CHAT.devJob, to: CHAT.devOther }]
  ])
  const items = [
    link('lead', CHAT.leadHome, ['msg_000000000001'], true, 1),
    link('hop', CHAT.devJob, ['msg_000000000001', 'msg_000000000002'], false, 2),
    link('deep', CHAT.devOther, ['msg_000000000002'], false, 3)
  ]
  assert.deepEqual(plain(planGroups(items, handoffs, new Map())).groups, [['lead', ['hop', 'deep']]])
  const loop = new Map<string, Handoff>([
    ['msg_000000000001', { from: CHAT.leadHome, to: CHAT.devJob }],
    ['msg_000000000002', { from: CHAT.devJob, to: CHAT.leadHome }]
  ])
  const looped = [
    link('a', CHAT.leadHome, ['msg_000000000001', 'msg_000000000002'], false, 1),
    link('b', CHAT.devJob, ['msg_000000000001', 'msg_000000000002'], false, 1)
  ]
  assert.equal(planGroups(looped, loop, new Map()).groups.size, 0)
})

test('예상 종료는 실행 항목 가운데 가장 늦은 것이다', () => {
  assert.deepEqual(
    combineEta([
      { kind: 'range', low: 10, high: 20 },
      { kind: 'range', low: 5, high: 40 },
      { kind: 'unknown' }
    ]),
    { kind: 'range', low: 10, high: 40 }
  )
  assert.deepEqual(combineEta([{ kind: 'finishing' }, { kind: 'finishing' }]), { kind: 'finishing' })
  assert.deepEqual(combineEta([{ kind: 'overdue', at: 3 }, { kind: 'finishing' }]), { kind: 'overdue', at: 3 })
  assert.deepEqual(combineEta([]), { kind: 'unknown' })
})

// ---------- 보드 전체: 가짜 CLI로 실제 읽기 흐름을 따른다 ----------

const LEAD = { id: '10000000-0000-4000-8000-000000000001', name: '전달 봇' }
const DEV = { id: '10000000-0000-4000-8000-000000000002', name: '실행 봇' }

type Fake = Record<string, unknown> & { uid: string; number: number }

function item(bot: typeof LEAD, number: number, status: string, chat: { id: string; kind: string }, more: Record<string, unknown> = {}): Fake {
  return {
    uid: `u${number}`,
    number,
    title: `작업 ${number}`,
    description: null,
    status,
    assignee: { kind: 'bot', botId: bot.id, name: bot.name },
    owner: { name: bot.name, botId: bot.id },
    question: null,
    wait: null,
    version: 1,
    lastEventId: 'e1',
    createdAt: NOW - 60 * MIN,
    updatedAt: NOW,
    closedAt: null,
    links: [],
    chat,
    ...more
  }
}

const steps = (done: number, total: number) =>
  ['## 단계', ...Array.from({ length: total }, (_, at) => (at < done ? `- [x] 단계 ${at + 1} (10분)` : `- [ ] 단계 ${at + 1} (10분${at === done ? ', 진행 중' : ''})`))].join('\n')

function fakeOrca(items: Fake[], inbox: { id: string; type: string; from: string; to: string }[], comments: Record<number, string> = {}) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    if (line === 'bot list') return { bots: [LEAD, DEV], unreachable: [] }
    if (line === 'agent list') return { agents: [] }
    if (line.startsWith('repo list')) return { repos: [] }
    if (line.startsWith('orchestration worker-list')) return { workers: [] }
    if (line.startsWith('worktree ps')) return { worktrees: [] }
    if (line.startsWith('orchestration inbox')) return { messages: inbox }
    if (line.startsWith('bot item list')) {
      const bot = args[args.indexOf('--bot') + 1]
      const chat = args.includes('--chat') ? args[args.indexOf('--chat') + 1] : null
      const mine = items.filter((one) => (one.owner as { botId: string }).botId === bot)
      if (chat) return { items: mine.filter((one) => (one.chat as { id: string }).id === chat) }
      const done = line.includes('--status done')
      return { items: mine.filter((one) => (one.status === 'done') === done) }
    }
    if (line.startsWith('bot item show')) {
      const number = Number(args[3])
      const found = items.find((one) => one.number === number)!
      const events: unknown[] = [{ id: 'e1', kind: 'made', at: found.createdAt, data: { status: 'in_progress' } }]
      if (comments[number]) events.push({ id: 'e2', kind: 'commented', at: found.createdAt, data: { text: comments[number] } })
      return { events }
    }
    throw new Error(`모르는 명령: ${line}`)
  }
  return { run, calls }
}

const LEAD_HOME = { id: CHAT.leadHome, kind: 'home' }
const DEV_JOB = { id: CHAT.devJob, kind: 'chat' }
const DEV_HOME = { id: CHAT.devHome, kind: 'home' }
const HANDOFF = [{ id: 'msg_aaaaaaaaaaaa', type: 'handoff', from: handle(CHAT.leadHome), to: handle(CHAT.devJob) }]

test('검증 1. 전달 항목이 닫힌 뒤에도 실행 항목이 남아 있으면 대표 카드가 진행 중으로 남고 실행 항목을 담는다', async () => {
  const { run, calls } = fakeOrca(
    [
      item(LEAD, 1, 'done', LEAD_HOME, { closedAt: NOW - 50 * MIN }),
      item(DEV, 2, 'in_progress', DEV_JOB, { description: steps(1, 4) })
    ],
    HANDOFF,
    { 1: '실행 봇에게 전달 완료(msg_aaaaaaaaaaaa)' }
  )
  const replying = new Map()
  const board = await createBoardReader(run, undefined, undefined, undefined, undefined, replying)(NOW)
  assert.deepEqual(board.open.map((task) => task.id), ['u1'])
  // 답글: 대표 카드는 전달 항목의 대화로, 펼친 실행 항목 카드는 그 실행 항목의 대화로 보낸다(카드마다 자기 항목)
  assert.deepEqual([replying.get('u1')?.chatId, replying.get('u1')?.number], [CHAT.leadHome, 1])
  assert.deepEqual([replying.get('u2')?.chatId, replying.get('u2')?.number, replying.get('u2')?.botId], [CHAT.devJob, 2, DEV.id])
  assert.deepEqual([board.open[0].replyBlocked, board.open[0].members[0].task.replyBlocked], [null, null])
  assert.equal(board.done.length, 0)
  const [card] = board.open
  assert.equal(card.status, 'in_progress')
  assert.equal(card.closed, true)
  assert.equal(card.ownStatus, null)
  assert.equal(card.labels.bot, '전달 봇')
  assert.equal(card.members.length, 1)
  const [member] = card.members
  assert.deepEqual([member.task.id, member.task.labels.bot, member.task.status, member.closedAt], ['u2', '실행 봇', 'in_progress', null])
  // 진행률은 실행 단계로만 센다
  assert.deepEqual(card.steps.map((step) => step.state), ['done', 'now', 'left', 'left'])
  assert.equal(card.eta.kind, 'range')
  // 받은 대화의 전체 항목 수는 그 대화만 물었다
  assert.equal(calls.filter((call) => call.includes('--chat')).length, 1)
})

test('검증 2. 넘겨받은 근거가 없는 직접 지시는 지금처럼 독립 카드다', async () => {
  const { run } = fakeOrca(
    [
      item(LEAD, 1, 'done', LEAD_HOME, { closedAt: NOW - 50 * MIN }),
      item(DEV, 2, 'in_progress', DEV_JOB),
      // 주인이 실행 봇의 Home 대화에서 직접 시킨 일
      item(DEV, 3, 'in_progress', DEV_HOME)
    ],
    HANDOFF,
    { 1: 'msg_aaaaaaaaaaaa' }
  )
  const board = await createBoardReader(run)(NOW)
  assert.deepEqual(board.open.map((task) => task.id).sort(), ['u1', 'u3'])
  const direct = board.open.find((task) => task.id === 'u3')!
  assert.deepEqual([direct.members.length, direct.closed, direct.labels.bot], [0, false, '실행 봇'])
})

test('검증 3. 건수·진행률·예상 종료·완료 이력에 같은 일을 두 번 넣지 않는다', async () => {
  const { run } = fakeOrca(
    [
      item(LEAD, 1, 'done', LEAD_HOME, { closedAt: NOW - 50 * MIN }),
      item(DEV, 2, 'needs_you', DEV_JOB, { description: steps(2, 4), question: { eventId: 'e1', text: '이대로 할까요?' } })
    ],
    HANDOFF,
    { 1: 'msg_aaaaaaaaaaaa' }
  )
  const board = await createBoardReader(run)(NOW)
  // 답을 기다리는 실행 항목은 지금 자리에 따로 나오고 대표 카드를 적는다
  const asking = board.open.find((task) => task.id === 'u2')!
  assert.deepEqual(asking.rep, { id: 'u1', number: 1, title: '작업 1', bot: '전달 봇' })
  const card = board.open.find((task) => task.id === 'u1')!
  assert.equal(card.status, 'waiting')
  const total = summary(board)
  // 단계는 대표 카드에서 한 번만, 남은 작업은 대표 카드 하나, 답 대기는 실행 항목 하나
  assert.equal(total.steps.length, 4)
  assert.equal(total.doneSteps, 2)
  assert.deepEqual([total.restCount, total.askingCount], [1, 1])
  assert.equal(board.done.length, 0)
  // 「답했음」으로 내리면 따로 나온 카드는 남은 작업에 다시 나오지 않는다
  const answered = { ...board, open: board.open.map((task) => (task.id === 'u2' ? { ...task, answered: true } : task)) }
  assert.deepEqual([summary(answered).restCount, summary(answered).askingCount], [1, 0])
})

test('검증 4. 실행 항목이 모두 끝나면 대표 카드가 완료로 넘어가고 이력에 한 번만 나온다', async () => {
  const { run } = fakeOrca(
    [
      item(LEAD, 1, 'done', LEAD_HOME, { closedAt: NOW - 50 * MIN, createdAt: NOW - 55 * MIN }),
      item(DEV, 2, 'done', DEV_JOB, { closedAt: NOW - 5 * MIN, createdAt: NOW - 50 * MIN, description: steps(4, 4) })
    ],
    HANDOFF,
    { 1: 'msg_aaaaaaaaaaaa' }
  )
  const board = await createBoardReader(run)(NOW)
  assert.equal(board.open.length, 0)
  assert.deepEqual(
    board.done.map(({ id, closedAt, memberCount, labels }) => [id, closedAt, memberCount, labels.bot]),
    [['u1', NOW - 5 * MIN, 1, '전달 봇']]
  )
})

test('전달 항목이 아직 열려 있으면 자기 상태를 지키고, 실행 항목의 선행은 대표 카드로 옮긴다', () => {
  const base = (id: string, status: OpenTask['status'], more: Partial<OpenTask> = {}): OpenTask => ({
    id,
    title: id,
    status,
    labels: { bot: id, botId: null, projects: [] },
    steps: [],
    eta: { kind: 'unknown' },
    lateMinutes: null,
    minutes: null,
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
  const open = new Map([
    ['lead', base('lead', 'planned')],
    ['job', base('job', 'waiting', { waitsOn: 'CI 결과', after: ['other'] })],
    ['other', base('other', 'in_progress', { after: ['job'] })]
  ])
  const { open: list } = applyGroups({ groups: new Map([['lead', ['job']]]), extras: new Map() }, open, new Map(), new Map())
  const card = list.find((task) => task.id === 'lead')!
  assert.deepEqual([card.status, card.ownStatus, card.waitsOn, card.after], ['waiting', 'planned', 'CI 결과', ['other']])
  assert.deepEqual(list.find((task) => task.id === 'other')!.after, ['lead'])
  assert.ok(!list.some((task) => task.id === 'job'))
})

test('접은 추가 전달은 따로 카드·완료 이력에 두지 않고, 답을 기다리면 대표 카드를 진행 중으로 두고 답 대기 자리에도 나온다', () => {
  const base = (id: string, status: OpenTask['status'], number: number): OpenTask => ({
    id, title: id, status, labels: { bot: id, botId: null, projects: [] }, steps: [], eta: { kind: 'unknown' }, lateMinutes: null,
    minutes: null, waitsOn: null, question: null, askedAt: null, answeredAt: null, answerAt: null, askKey: null, answered: false,
    number, replyBlocked: null, chatAt: { kind: 'item' }, ai: { computer: null, runners: [], unread: false }, workers: [], after: [],
    members: [], extras: [], ownStatus: null, closed: false, rep: null
  })
  const doneTask = (id: string, number: number, closedAt: number) => ({ id, number, replyBlocked: null, title: id, labels: { bot: id, botId: null, projects: [] }, closedAt, minutes: null })
  const plan = { groups: new Map([['first', ['job']]]), extras: new Map([['first', [{ id: 'again', folded: true }, { id: 'both', folded: false }]]]) }
  const closed = new Map([['first', base('first', 'in_progress', 1)], ['both', base('both', 'in_progress', 3)], ['job', base('job', 'in_progress', 9)]])
  // 실행 항목은 끝났지만 접은 추가 전달이 답을 기다림
  const asking = applyGroups(
    plan,
    new Map([['again', base('again', 'needs_you', 2)]]),
    new Map([['first', doneTask('first', 1, 10)], ['both', doneTask('both', 3, 20)], ['job', doneTask('job', 9, 30)]]),
    closed
  )
  const card = asking.open.find((task) => task.id === 'first')!
  assert.equal(card.status, 'waiting')
  assert.deepEqual(card.extras.map(({ id, status, folded }) => [id, status, folded]), [['again', 'needs_you', true], ['both', 'done', false]])
  assert.deepEqual(asking.open.find((task) => task.id === 'again')!.rep, { id: 'first', number: 1, title: 'first', bot: 'first' })
  // 접지 않은 추가 전달은 자기 이력에 남는다
  assert.deepEqual(asking.done.map((task) => task.id), ['both'])
  // 모두 끝나면 이력에는 대표와 접지 않은 추가 전달만 있다
  const ended = applyGroups(
    plan,
    new Map(),
    new Map([['first', doneTask('first', 1, 10)], ['again', doneTask('again', 2, 40)], ['both', doneTask('both', 3, 20)], ['job', doneTask('job', 9, 30)]]),
    new Map([...closed, ['again', base('again', 'in_progress', 2)]])
  )
  assert.equal(ended.open.length, 0)
  assert.deepEqual(ended.done.map(({ id, closedAt, memberCount }) => [id, closedAt, memberCount ?? null]), [['first', 40, 1], ['both', 20, null]])
})

test('메시지 기록이 너무 커서 받지 못하면 최근 것만 읽고, 다른 오류는 다시 묻지 않음', async () => {
  const asked: string[] = []
  const read = createHandoffReader(async (args: string[]) => {
    asked.push(args[3])
    if (args[3] !== '1000') throw new Error('stdout maxBuffer length exceeded')
    return { messages: [{ id: 'msg_1', type: 'handoff', from: null, to: null }] }
  })
  assert.equal((await read(['msg_1'])).size, 1)
  assert.deepEqual(asked, ['100000', '10000', '1000'])
  let calls = 0
  const broken = createHandoffReader(async () => {
    calls++
    throw new Error('연결 안 됨')
  })
  await assert.rejects(broken(['msg_1']), /연결 안 됨/)
  assert.equal(calls, 1)
})
