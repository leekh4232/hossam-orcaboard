import { assert, test } from 'orca/testing'
import { createBoardReader, openChat, weekStart, writtenProjects, type AskingChat } from './board'

const NOW = new Date(2026, 11, 16, 15, 0).getTime() // 수요일
const MIN = 60_000
const DAY = 24 * 60 * MIN

function item(number: number, status: string, more: Record<string, unknown> = {}) {
  return {
    uid: `u${number}`,
    number,
    title: `작업 ${number}`,
    description: null,
    status,
    assignee: { kind: 'bot', name: '팀장' },
    owner: { name: '팀장' },
    question: null,
    wait: null,
    version: 1,
    lastEventId: 'e1',
    createdAt: NOW - 60 * MIN,
    updatedAt: NOW,
    closedAt: null,
    links: [],
    ...more
  }
}
const local = { id: 'b1', name: '팀장' }
const remote = { id: 'b2', name: '비서', server: { name: 'windows', on: 'windows' } }

function fakeOrca(options: { roster?: unknown; open?: unknown[]; done?: unknown[]; remote?: () => unknown; workers?: unknown }) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    if (line === 'bot list') return options.roster ?? { bots: [local], unreachable: [] }
    if (line.includes('--environment windows')) return (options.remote ?? (() => ({ items: [] })))()
    if (line.startsWith('repo list')) return { repos: [{ id: 'r1', displayName: 'soriamp' }] }
    if (line.startsWith('orchestration worker-list')) {
      if (options.workers instanceof Error) throw options.workers
      return options.workers ?? { workers: [] }
    }
    if (line.startsWith('bot item list')) {
      return { items: line.includes('--status done') ? (options.done ?? []) : (options.open ?? []) }
    }
    const events = [
      { id: 'e1', kind: 'made', at: NOW - 60 * MIN, data: { status: 'in_progress' } },
      {
        id: 'e2',
        kind: 'commented',
        at: NOW - 9 * MIN,
        data: { ask: { questions: [{ prompt: '이대로 할까요?' }, { prompt: '언제 할까요?' }] } }
      },
      { id: 'e3', kind: 'status', at: NOW - 9 * MIN, data: { to: 'needs_you' } },
      { id: 'e4', kind: 'status', at: NOW - 4 * MIN, data: { to: 'needs_you' } }
    ]
    const asking = line.startsWith('bot item show 2')
    return { events: asking ? events : events.slice(0, 1) }
  }
  return { run, calls }
}

test('질문과 기다린 시각, 기다리는 까닭을 정리한다', async () => {
  const { run } = fakeOrca({
    open: [
      item(1, 'waiting', { wait: { text: 'CI 결과', at: NOW } }),
      item(2, 'needs_you', { question: { eventId: 'e2', text: '긴 설명' } })
    ]
  })
  const { open } = await createBoardReader(run)(NOW)
  const [waiting, asking] = open
  assert.equal(waiting.waitsOn, 'CI 결과')
  assert.deepEqual(waiting.labels, { bot: '팀장', projects: [] })
  assert.equal(waiting.minutes, 60)
  assert.equal(asking.question, '이대로 할까요? / 언제 할까요?')
  assert.equal(asking.askedAt, NOW - 9 * MIN)
  assert.equal(asking.minutes, 51)
})

test('이번 주에 끝낸 작업만 최근 순으로 보낸다', async () => {
  const { run } = fakeOrca({
    done: [
      item(3, 'done', { closedAt: NOW - 2 * DAY }),
      item(4, 'done', { closedAt: NOW - 30 * MIN }),
      item(5, 'done', { closedAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY })
    ]
  })
  const { done } = await createBoardReader(run)(NOW)
  assert.deepEqual(
    done.map(({ id, minutes }) => [id, minutes]),
    [
      ['u4', 30],
      ['u3', null]
    ]
  )
  assert.equal(new Date(weekStart(NOW)).getDay(), 1)
  assert.equal(new Date(weekStart(new Date(2026, 11, 20, 9).getTime())).getDate(), 14) // 일요일
})

test('윈도우가 꺼져 있거나 읽다가 끊겨도 나머지는 보인다', async () => {
  const off = fakeOrca({
    roster: { bots: [local], unreachable: [{ name: 'windows' }] },
    open: [item(1, 'in_progress')]
  })
  const dropped = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [item(1, 'in_progress')],
    remote: () => {
      throw new Error('timeout')
    }
  })
  for (const { run } of [off, dropped]) {
    const board = await createBoardReader(run)(NOW)
    assert.deepEqual(board.offline, [{ name: '윈도우', doneReadAt: null }])
    assert.equal(board.open.length, 1)
  }
})

test('이 컴퓨터를 읽지 못하면 빈 화면으로 숨기지 않고 실패를 알린다', async () => {
  const reader = createBoardReader(async () => {
    throw new Error('Orca가 응답하지 않음')
  })
  await assert.rejects(reader(NOW), /응답하지 않음/)
})

test('바뀌지 않은 항목의 기록은 다시 읽지 않고, 읽기 명령만 쓴다', async () => {
  const { run, calls } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [item(1, 'in_progress')]
  })
  const read = createBoardReader(run)
  await read(NOW)
  await read(NOW + 30_000)
  assert.equal(calls.filter((call) => call.startsWith('bot item show')).length, 1)
  assert.ok(calls.every((call) => /^(bot (list|item list|item show)|repo list|orchestration worker-list)\b/.test(call)))
})

const worker = (ref: string) => ({ kind: 'dispatch', ref })

test('워커가 일한 프로젝트를 찾고, 한 번 찾으면 다시 묻지 않는다', async () => {
  const { run, calls } = fakeOrca({
    open: [
      item(1, 'in_progress', { links: [worker('c1'), worker('c2'), { kind: 'url', ref: 'c9' }] }),
      item(3, 'in_progress', { links: [worker('c3')] })
    ],
    done: [item(4, 'done', { closedAt: NOW - MIN, links: [worker('c2')] })],
    workers: {
      workers: [
        { dispatchId: 'c1', workspace: 'r1::/work/copy-1' },
        { dispatchId: 'c2', workspace: 'gone::C:\\work\\old-app' }
      ]
    }
  })
  const read = createBoardReader(run)
  for (const now of [NOW, NOW + 30_000]) {
    const { open, done } = await read(now)
    assert.deepEqual(open[0].labels.projects, ['soriamp', 'old-app'])
    assert.deepEqual(open[1].labels.projects, [])
    assert.deepEqual(done[0].labels, { bot: '팀장', projects: ['old-app'] })
  }
  assert.equal(calls.filter((call) => call.startsWith('orchestration')).length, 1)
})

test('설명에 적은 프로젝트를 먼저 쓴다', async () => {
  assert.deepEqual(writtenProjects('배경\n- 프로젝트: `soriamp`, hossam-blog\n\n## 단계'), [
    'soriamp',
    'hossam-blog'
  ])
  assert.deepEqual(writtenProjects('프로젝트:\n다음 줄'), [])
  assert.deepEqual(writtenProjects('이 프로젝트: 는 아님'), [])
  const { run } = fakeOrca({
    open: [item(1, 'in_progress', { description: '프로젝트: 블로그', links: [worker('c1')] })],
    workers: { workers: [{ dispatchId: 'c1', workspace: 'r1::/work/soriamp' }] }
  })
  assert.deepEqual((await createBoardReader(run)(NOW)).open[0].labels.projects, ['블로그'])
})

test('프로젝트를 찾지 못해도 작업은 보이고, 다음에 다시 묻는다', async () => {
  const { run, calls } = fakeOrca({
    open: [item(1, 'in_progress', { links: [worker('c1')] })],
    workers: new Error('모르는 명령')
  })
  const read = createBoardReader(run)
  assert.equal((await read(NOW)).open.length, 1)
  await read(NOW + 30_000)
  assert.equal(calls.filter((call) => call.startsWith('orchestration')).length, 2)
})

test('다른 컴퓨터의 봇에는 컴퓨터 이름을 붙인다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [remote], unreachable: [] },
    remote: () => ({
      items: [item(1, 'in_progress', { assignee: { kind: 'bot', name: '비서' } })],
      events: []
    })
  })
  assert.equal((await createBoardReader(run)(NOW)).open[0].labels.bot, '비서(윈도우)')
})

test('봇 이름과 컴퓨터 이름이 같으면 한 번만 쓴다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [remote], unreachable: [] },
    remote: () => ({
      items: [item(1, 'in_progress', { assignee: { kind: 'bot', name: '윈도우' } })],
      events: []
    })
  })
  assert.equal((await createBoardReader(run)(NOW)).open[0].labels.bot, '윈도우')
})

/** 끝낸 작업 하나와 남은 작업 하나가 있는 윈도우. state.off로 끊는 방법을 고른다 */
function windows() {
  const state = { off: '' as '' | 'unreachable' | 'dropped' }
  const answer = (args: string[]) => {
    const line = args.join(' ')
    if (line === 'bot list') {
      return state.off === 'unreachable'
        ? { bots: [local], unreachable: [{ name: 'windows' }] }
        : { bots: [local, remote], unreachable: [] }
    }
    if (!line.includes('--environment windows')) return { items: [] }
    if (state.off === 'dropped') throw new Error('timeout')
    if (line.startsWith('bot item show')) return { events: [] }
    return {
      items: line.includes('--status done')
        ? [item(7, 'done', { closedAt: NOW - 30 * MIN })]
        : [item(8, 'in_progress', { description: '## 단계\n- [x] 가 (5분)\n- [ ] 나 (5분)' })]
    }
  }
  return { state, read: createBoardReader(async (args) => answer(args)) }
}

test('꺼진 컴퓨터의 끝낸 작업은 마지막으로 읽은 것을 보이고, 남은 작업은 보이지 않는다', async () => {
  for (const off of ['unreachable', 'dropped'] as const) {
    const { state, read } = windows()
    const before = await read(NOW)
    assert.deepEqual([before.open.length, before.done.length], [1, 1])
    assert.deepEqual(before.offline, [])

    state.off = off
    for (const now of [NOW + 5 * MIN, NOW + 10 * MIN]) {
      const board = await read(now)
      assert.deepEqual(board.done, before.done)
      assert.deepEqual(board.open, [])
      assert.deepEqual(board.offline, [{ name: '윈도우', doneReadAt: NOW }]) // 실패한 때로 바뀌지 않음
    }
    // 주가 바뀌면 지난주에 끝낸 작업은 빠진다
    assert.deepEqual((await read(NOW + 7 * DAY)).done, [])

    state.off = ''
    const back = await read(NOW + 15 * MIN)
    assert.deepEqual([back.open.length, back.done.length, back.offline.length], [1, 1, 0])
  }
})

test('꺼진 컴퓨터에서 일부만 읽었으면 새로 읽은 것을 먼저 쓴다', async () => {
  const other = { ...remote, id: 'b3' }
  let dropped = false
  const read = createBoardReader(async (args) => {
    const line = args.join(' ')
    if (line === 'bot list') return { bots: [remote, other], unreachable: [] }
    if (line.startsWith('bot item show')) return { events: [] }
    const done = line.includes('--status done')
    if (line.includes('--bot b3')) {
      if (dropped) throw new Error('timeout')
      return { items: done ? [item(6, 'done', { closedAt: NOW - 2 * MIN })] : [] }
    }
    // 끝냈던 작업 7을 다시 열었다
    if (dropped) return { items: done ? [] : [item(7, 'in_progress')] }
    return { items: done ? [item(7, 'done', { closedAt: NOW - MIN })] : [] }
  })
  await read(NOW)
  dropped = true
  const board = await read(NOW + MIN)
  assert.deepEqual(board.open.map(({ id }) => id), ['u7'])
  assert.deepEqual(board.done.map(({ id }) => id), ['u6'])
})

const asked = (number: number, more: Record<string, unknown> = {}) =>
  item(number, 'needs_you', {
    owner: { name: '팀장', botId: 'b1' },
    chat: { id: `chat-${number}`, kind: 'home' },
    ...more
  })

test('답을 기다리는 일마다 어디에서 답할지 알린다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [
      asked(1),
      asked(2, { chat: { id: 'chat-2', kind: 'chat', gone: true } }),
      asked(3, { chat: undefined }),
      item(4, 'in_progress', { chat: { id: 'chat-4', kind: 'home' } })
    ],
    remote: () => ({ items: [asked(5)], events: [] })
  })
  const { open } = await createBoardReader(run)(NOW)
  assert.deepEqual(Object.fromEntries(open.map(({ id, answerAt }) => [id, answerAt])), {
    u1: { kind: 'chat' },
    u2: { kind: 'none' },
    u3: { kind: 'none' },
    u4: null,
    u5: { kind: 'computer', name: '윈도우' }
  })
})

test('마지막으로 읽은, 답을 기다리는 일의 대화만 연다', async () => {
  let open = [asked(1), item(4, 'in_progress', { chat: { id: 'chat-4', kind: 'home' } })]
  let focused = true
  const calls: string[][] = []
  const run = async (args: string[]) => {
    if (args[1] === 'chats') {
      calls.push(args)
      return { focused }
    }
    if (args[1] === 'list') return { bots: [local, remote], unreachable: [] }
    if (args[2] === 'show') return { events: [] }
    if (args.includes('--environment')) return { items: args.includes('done') ? [] : [asked(5)] }
    return { items: args.includes('done') ? [] : open }
  }
  const asking: AskingChat = new Map()
  const read = createBoardReader(run, asking)
  await assert.rejects(openChat(run, asking, 'u1'), /새로고침/) // 아직 읽지 않음
  await read(NOW)

  await openChat(run, asking, 'u1')
  assert.deepEqual(calls, [['bot', 'chats', 'open', 'chat-1', '--bot', 'b1', '--focus']])
  // 진행 중인 일, 다른 컴퓨터의 일, 대화 id, 엉뚱한 값
  for (const id of ['u4', 'u5', 'chat-1', '--help', null, { id: 'u1' }]) {
    await assert.rejects(openChat(run, asking, id), /새로고침/)
  }
  assert.equal(calls.length, 1)

  focused = false
  await assert.rejects(openChat(run, asking, 'u1'), /앞으로 가져오지 못했습니다/)

  open = [item(1, 'in_progress', { chat: { id: 'chat-1', kind: 'home' } })] // 이미 답함
  await read(NOW + MIN)
  await assert.rejects(openChat(run, asking, 'u1'), /새로고침/)
  assert.equal(calls.length, 2)
})
