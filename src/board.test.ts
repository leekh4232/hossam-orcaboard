import { assert, test } from 'orca/testing'
import { createBoardReader, weekStart, writtenProjects } from './board'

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
    assert.deepEqual(board.offline, ['윈도우'])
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
