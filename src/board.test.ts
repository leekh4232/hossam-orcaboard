import { assert, test } from 'orca/testing'
import { applyMarks } from './answered'
import { askKeyOf, chatWorkTitle, createBoardReader, readAllEvents, openChat, openRemoteItem, openWorker, runnerOf, weekStart, writtenAfter, writtenProjects, type Opening, type Remote, type Talking } from './board'
import { openCommand } from './cli'
import type { Replying } from './reply'
import type { ItemEvent } from './steps'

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
    assignee: { kind: 'bot', botId: 'b1', name: '팀장' },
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

function fakeOrca(options: {
  roster?: unknown
  open?: unknown[]
  done?: unknown[]
  remote?: () => unknown
  workers?: unknown
  shows?: Record<string, unknown>
  /** 항목 번호마다 bot item show가 돌려줄 기록 */
  events?: Record<number, unknown[]>
}) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    if (line === 'bot list') return options.roster ?? { bots: [local], unreachable: [] }
    if (line.includes('--environment windows')) return (options.remote ?? (() => ({ items: [] })))()
    if (line === 'agent list') return { agents: [] }
    if (line.startsWith('repo list')) return { repos: [{ id: 'r1', displayName: 'soriamp' }] }
    if (line.startsWith('orchestration worker-list')) {
      if (options.workers instanceof Error) throw options.workers
      return options.workers ?? { workers: [] }
    }
    if (line.startsWith('orchestration worker-show')) {
      const shown = options.shows?.[args[3]]
      if (!shown || shown instanceof Error) throw shown ?? new Error('없음')
      return shown
    }
    if (line.startsWith('bot item list')) {
      return { items: line.includes('--status done') ? (options.done ?? []) : (options.open ?? []) }
    }
    const number = Number(args[3])
    if (line.startsWith('bot item show') && options.events?.[number]) return { events: options.events[number] }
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
  assert.deepEqual(waiting.labels, { bot: '팀장', botId: 'b1', projects: [], listed: [] })
  assert.equal(waiting.minutes, 60)
  assert.equal(asking.question, '이대로 할까요? / 언제 할까요?')
  assert.equal(asking.askedAt, NOW - 9 * MIN)
  assert.equal(asking.minutes, 51)
})

test('주인이 답한 뒤 다시 물은 항목에는 앞 답의 시각을 붙인다', async () => {
  const status = (id: string, at: number, to: string, cause?: string) => ({
    id,
    kind: 'status',
    at,
    data: cause ? { to, cause } : { to }
  })
  const made = { id: 'e1', kind: 'made', at: NOW - 60 * MIN, data: { status: 'in_progress' } }
  const { run } = fakeOrca({
    open: [item(2, 'needs_you'), item(3, 'needs_you'), item(4, 'needs_you'), item(5, 'in_progress')],
    events: {
      // 답 → 곧바로 다시 물음
      2: [made, status('e2', NOW - 20 * MIN, 'needs_you'), status('e3', NOW - 3 * MIN, 'in_progress', 'answer'), status('e4', NOW - 2 * MIN, 'needs_you')],
      // 주인이 답하지 않고 봇이 스스로 풀었다가 다시 물음
      3: [made, status('e2', NOW - 20 * MIN, 'needs_you'), status('e3', NOW - 3 * MIN, 'in_progress'), status('e4', NOW - 2 * MIN, 'needs_you')],
      // 처음 물음
      4: [made, status('e2', NOW - 5 * MIN, 'needs_you')],
      // 답한 뒤 아직 다시 묻지 않음
      5: [made, status('e2', NOW - 20 * MIN, 'needs_you'), status('e3', NOW - 3 * MIN, 'in_progress', 'answer')]
    }
  })
  const { open } = await createBoardReader(run)(NOW)
  const [again, freed, first, working] = ['u2', 'u3', 'u4', 'u5'].map((id) => open.find((task) => task.id === id)!)
  assert.deepEqual([again.askedAt, again.answeredAt], [NOW - 2 * MIN, NOW - 3 * MIN])
  assert.deepEqual([freed.askedAt, freed.answeredAt], [NOW - 2 * MIN, null])
  assert.deepEqual([first.askedAt, first.answeredAt], [NOW - 5 * MIN, null])
  assert.deepEqual([working.askedAt, working.answeredAt], [null, null])
})

// 0.9.6: 기다리는 동안 새 질문을 걸면 새 질문을 올린 때부터 센다. 질문은 그대로 두고 상태만 다시 걸면 처음부터 센다(위 시험)
test('기다리는 동안 새 질문을 걸면 물은 시각을 새 질문부터 세고, 질문 열쇠도 바뀐다', async () => {
  const status = (id: string, at: number, to: string) => ({ id, kind: 'status', at, data: { to } })
  const comment = (id: string, at: number) => ({ id, kind: 'commented', at, data: { text: id } })
  const made = { id: 'e1', kind: 'made', at: NOW - 60 * MIN, data: { status: 'in_progress' } }
  const first = [made, comment('c1', NOW - 20 * MIN), status('s1', NOW - 20 * MIN, 'needs_you')]
  const { run } = fakeOrca({
    open: [
      item(2, 'needs_you', { question: { eventId: 'c1', text: '첫 질문' } }),
      // 채팅으로 첫 질문에 답을 받고 상태를 되돌리지 않은 채 새 질문을 검(항목 100과 같은 순서)
      item(3, 'needs_you', { question: { eventId: 'c2', text: '새 질문' } }),
      // 질문 없이 다시 needs_you만 검
      item(4, 'needs_you')
    ],
    events: {
      2: first,
      3: [...first, comment('c2', NOW - 5 * MIN), status('s2', NOW - 5 * MIN, 'needs_you')],
      4: [made, status('s1', NOW - 20 * MIN, 'needs_you'), status('s2', NOW - 7 * MIN, 'needs_you')]
    }
  })
  const { open } = await createBoardReader(run)(NOW)
  const [same, renewed, bare] = ['u2', 'u3', 'u4'].map((id) => open.find((task) => task.id === id)!)
  assert.deepEqual([same.askedAt, same.answeredAt], [NOW - 20 * MIN, null])
  assert.deepEqual([renewed.askedAt, renewed.answeredAt], [NOW - 5 * MIN, null])
  assert.equal(bare.askedAt, NOW - 7 * MIN)
  assert.equal(same.askKey, 's1 c1')
  assert.equal(renewed.askKey, 's2 c2')
  assert.equal(bare.askKey, 's2 ')
  assert.ok(open.every((task) => task.answered === false))
})

test('답을 기다리지 않는 작업에는 질문 열쇠가 없다', async () => {
  const { run } = fakeOrca({ open: [item(1, 'in_progress')] })
  const { open } = await createBoardReader(run)(NOW)
  assert.deepEqual([open[0].askKey, open[0].answered], [null, false])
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
  assert.equal(new Date(weekStart(new Date(2026, 11, 20, 9).getTime(), 'sun')).getDate(), 20)
  assert.equal(new Date(weekStart(new Date(2026, 11, 19, 9).getTime(), 'sun')).getDate(), 13)
})

test('windows가 꺼져 있거나 읽다가 끊겨도 나머지는 보인다', async () => {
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
    assert.deepEqual(board.offline, [{ name: 'windows', doneReadAt: null }])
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
  assert.ok(calls.every((call) => /^(bot (list|item list|item show)|agent list|repo list|worktree ps|orchestration (worker-(list|show)|task-list))\b/.test(call)))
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
    // 0.9.10 Orca에서 지운 저장소(old-app)는 목록에 올리지 않는다
    assert.deepEqual(done[0].labels, { bot: '팀장', botId: 'b1', projects: ['old-app'], listed: [] })
    assert.deepEqual(open[0].labels.listed, ['soriamp'])
  }
  // 프로젝트는 다시 묻지 않는다. 워커 목록은 지금 일하는 워커를 알려고 새로 읽을 때마다 한 번씩 읽는다.
  // 등록된 프로젝트(repo list)는 0.9.10부터 읽을 때마다 한 번씩 읽는다
  assert.equal(calls.filter((call) => call.startsWith('repo list')).length, 2)
  assert.equal(calls.filter((call) => call.startsWith('orchestration worker-list')).length, 3)
})

test('작업마다 지금 일하는 워커의 AI를 실제 실행값으로 알리고, 없거나 읽지 못하면 비워 둔다', async () => {
  const live = (dispatchId: string, agent: string) => ({ dispatchId, workspace: null, liveness: 'live', agent })
  const options = {
    open: [
      item(1, 'in_progress', { links: [worker('c1'), worker('c0')] }),
      item(2, 'in_progress', { links: [worker('c2')] }),
      item(3, 'planned'),
      item(4, 'in_progress', { links: [worker('c4')] })
    ],
    workers: {
      workers: [
        live('c1', 'claude/claude-opus-5-5'),
        { dispatchId: 'c0', workspace: null, liveness: 'exited' },
        live('c2', 'codex/gpt-5'),
        live('c4', 'claude/claude-opus-5-5')
      ]
    },
    shows: {
      // 설정과 실제가 다르면 실제 실행값을 쓴다.
      c1: { settings: { configured: { model: 'claude-sonnet-5-5' }, runtime: { model: 'claude-opus-5-5', effort: 'high' } } },
      c2: { settings: { configured: { model: 'gpt-5' } } },
      c4: new Error('읽지 못함')
    } as Record<string, unknown>
  }
  const { run, calls } = fakeOrca(options)
  const read = createBoardReader(run)
  const { open } = await read(NOW)
  assert.deepEqual(open.map(({ ai }) => ai), [
    { computer: null, runners: [{ agent: 'claude', model: 'claude-opus-5-5', effort: 'high', configured: false }], unread: false },
    { computer: null, runners: [{ agent: 'codex', model: 'gpt-5', effort: null, configured: true }], unread: false },
    { computer: null, runners: [], unread: false },
    { computer: null, runners: [], unread: true }
  ])
  // 실제 실행값은 다시 묻지 않는다.
  await read(NOW + 30_000)
  // --full은 카드의 워커 줄을 읽는 것이라 따로 센다.
  const shown = (id: string) => calls.filter((call) => call.includes(`worker-show --dispatch ${id}`) && !call.includes('--full')).length
  assert.equal(shown('c1'), 1)
  assert.equal(shown('c2'), 2)
  // 워커 목록을 읽지 못하면 일하는 AI를 짐작하지 않는다.
  const broken = fakeOrca({ ...options, workers: new Error('끊김') })
  const { open: unread } = await createBoardReader(broken.run)(NOW)
  assert.deepEqual(unread[0].ai, { computer: null, runners: [], unread: true })
  assert.deepEqual(unread[2].ai, { computer: null, runners: [], unread: false })
})

test('처음 맡긴 일이 끝나도 같은 워커에게 이어서 맡긴 일이 일하면 그 AI를 알린다', async () => {
  const { run } = fakeOrca({
    open: [item(1, 'in_progress', { links: [{ kind: 'dispatch', ref: 'c0', latest: 'c1' }] })],
    workers: {
      workers: [
        { dispatchId: 'c0', workspace: null, liveness: 'exited' },
        { dispatchId: 'c1', workspace: null, liveness: 'live', agent: 'claude/claude-opus-5-5' }
      ]
    },
    shows: { c1: { settings: { runtime: { model: 'claude-opus-5-5', effort: 'medium' } } } }
  })
  const { open } = await createBoardReader(run)(NOW)
  assert.deepEqual(open[0].ai, {
    computer: null,
    runners: [{ agent: 'claude', model: 'claude-opus-5-5', effort: 'medium', configured: false }],
    unread: false
  })
})

test('워커 목록의 AI 이름과 실행값을 나누어 읽는다', () => {
  assert.deepEqual(runnerOf('claude/claude-opus-5-5', null), {
    agent: 'claude', model: 'claude-opus-5-5', effort: null, configured: true
  })
  assert.deepEqual(runnerOf(null, { runtime: { model: 'm', effort: 'low' } }), {
    agent: null, model: 'm', effort: 'low', configured: false
  })
})

test('설명에 적은 프로젝트를 먼저 쓴다', async () => {
  assert.deepEqual(writtenProjects('배경\n- 프로젝트: `soriamp`, hossam-blog\n\n## 단계'), [
    'soriamp',
    'hossam-blog'
  ])
  assert.deepEqual(writtenProjects('프로젝트:\n다음 줄'), [])
  assert.deepEqual(writtenProjects('Project: my-app'), ['my-app'])
  assert.deepEqual(writtenProjects('이 프로젝트: 는 아님'), [])
  const { run } = fakeOrca({
    open: [item(1, 'in_progress', { description: '프로젝트: 블로그', links: [worker('c1')] })],
    workers: { workers: [{ dispatchId: 'c1', workspace: 'r1::/work/soriamp' }] }
  })
  assert.deepEqual((await createBoardReader(run)(NOW)).open[0].labels.projects, ['블로그'])
})

test('설명의 선행 줄을 번호로 읽는다', () => {
  assert.deepEqual(writtenAfter('선행: 49'), [49])
  assert.deepEqual(writtenAfter('배경\n프로젝트: a\n- 선행 :  42 ,#49, `7`\n## 단계'), [42, 49, 7])
  assert.deepEqual(writtenAfter('선행: 42, 42, 없음, 4a'), [42])
  assert.deepEqual(writtenAfter('선행:\n49'), [])
  assert.deepEqual(writtenAfter('After: #42, 7'), [42, 7])
  assert.deepEqual(writtenAfter('이 일의 선행: 49'), [])
  assert.deepEqual(writtenAfter(null), [])
})

test('선행 번호를 보드의 작업으로 잇고, 없는 번호와 자기 번호는 뺀다', async () => {
  const { run } = fakeOrca({
    open: [
      item(42, 'in_progress', { description: '프로젝트: a\n선행: 99, 49' }),
      item(43, 'planned', { description: '선행: 42, 43' }),
      item(49, 'needs_you', { description: '선행: 41' }),
      item(50, 'planned')
    ],
    done: [item(41, 'done', { closedAt: NOW - MIN })]
  })
  const { open } = await createBoardReader(run)(NOW)
  assert.deepEqual(Object.fromEntries(open.map(({ id, after }) => [id, after])), {
    u42: ['u49'],
    u43: ['u42'],
    u49: ['u41'],
    u50: []
  })
})

test('단계마다 적힌 예상 시간을 함께 보낸다', async () => {
  const { run } = fakeOrca({
    open: [item(1, 'in_progress', { description: '## 단계\n- [x] 읽기 (5분)\n- [ ] 고치기 (40분, 진행 중)\n- [ ] 확인' })]
  })
  const { open } = await createBoardReader(run)(NOW)
  assert.deepEqual(open[0].steps, [
    { name: '읽기', state: 'done', estimate: 5 },
    { name: '고치기', state: 'now', estimate: 40 },
    { name: '확인', state: 'left', estimate: null }
  ])
})

test('목록 이름은 그 컴퓨터에 등록된 프로젝트만 남기고, 등록 목록을 못 읽은 컴퓨터는 적힌 이름 그대로 둔다', async () => {
  const description = '프로젝트: soriamp, 옛이름'
  const { run, calls } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [item(1, 'in_progress', { description }), item(2, 'in_progress', { description: '프로젝트: 옛이름' })],
    // 다른 컴퓨터는 repo list도 bot item list와 같은 답을 받아 repos가 없다: 읽지 못한 것으로 본다
    remote: () => ({ items: [item(3, 'in_progress', { description: '프로젝트: 원격앱' })], events: [] })
  })
  const { open } = await createBoardReader(run)(NOW)
  const listed = Object.fromEntries(open.map(({ id, labels }) => [id, labels.listed]))
  const projects = Object.fromEntries(open.map(({ id, labels }) => [id, labels.projects]))
  assert.deepEqual(listed, { u1: ['soriamp'], u2: [], u3: ['원격앱'] })
  // 카드에 보이는 이름은 그대로다
  assert.deepEqual(projects, { u1: ['soriamp', '옛이름'], u2: ['옛이름'], u3: ['원격앱'] })
  assert.ok(calls.includes('repo list --environment windows'))
})

test('프로젝트를 찾지 못해도 작업은 보이고, 다음에 다시 묻는다', async () => {
  const { run, calls } = fakeOrca({
    open: [item(1, 'in_progress', { links: [worker('c1')] })],
    workers: new Error('모르는 명령')
  })
  const read = createBoardReader(run)
  assert.equal((await read(NOW)).open.length, 1)
  await read(NOW + 30_000)
  assert.equal(calls.filter((call) => call.startsWith('repo list')).length, 2)
})

test('다른 컴퓨터의 봇에는 컴퓨터 이름을 붙인다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [remote], unreachable: [] },
    remote: () => ({
      items: [item(1, 'in_progress', { assignee: { kind: 'bot', name: '비서' } })],
      events: []
    })
  })
  assert.equal((await createBoardReader(run)(NOW)).open[0].labels.bot, '비서(windows)')
})

test('봇 이름과 컴퓨터 이름이 같으면 한 번만 쓴다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [remote], unreachable: [] },
    remote: () => ({
      items: [item(1, 'in_progress', { assignee: { kind: 'bot', name: 'windows' } })],
      events: []
    })
  })
  assert.equal((await createBoardReader(run)(NOW)).open[0].labels.bot, 'windows')
})

/** 끝낸 작업 하나와 남은 작업 하나가 있는 windows. state.off로 끊는 방법을 고른다 */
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
      assert.deepEqual(board.offline, [{ name: 'windows', doneReadAt: NOW }]) // 실패한 때로 바뀌지 않음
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

const BOT = 'a14305ea-1d56-40ae-a396-4ee7b99fa9b3'
const asked = (number: number, more: Record<string, unknown> = {}) =>
  item(number, 'needs_you', {
    owner: { name: '팀장', botId: BOT },
    chat: { id: `chat-${number}`, kind: 'home' },
    ...more
  })

test('답을 기다리는 일마다 어디에서 답할지 알린다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [
      asked(1),
      asked(2, { owner: { name: '팀장', botId: '../x?a=1' } }),
      asked(3, { number: '3&b=1' }),
      item(4, 'in_progress', { chat: { id: 'chat-4', kind: 'home' } })
    ],
    remote: () => ({
      items: [asked(5), asked(6, { owner: { name: '비서', botId: '../x?a=1' } }), item(7, 'in_progress', { owner: { name: '비서', botId: BOT } })],
      events: []
    })
  })
  const askable: Remote = new Map()
  const { open } = await createBoardReader(run, undefined, undefined, undefined, askable)(NOW)
  assert.deepEqual(Object.fromEntries(open.map(({ id, answerAt }) => [id, answerAt])), {
    u1: { kind: 'item' },
    u2: { kind: 'none' },
    u3: { kind: 'none' },
    u4: null,
    // 0.9.2: 다른 컴퓨터 봇의 답 대기 항목은 이 컴퓨터의 Orca에 연다. 주소에 넣을 수 없는 값이면 그 컴퓨터에서 본다
    u5: { kind: 'remote', name: 'windows' },
    u6: { kind: 'computer', name: 'windows' },
    u7: null
  })
  // 대화는 여전히 그 컴퓨터에서 본다
  assert.deepEqual(open.find(({ id }) => id === 'u5')?.chatAt, { kind: 'computer', name: 'windows' })
  assert.deepEqual([...askable], [['u5', { botId: BOT, number: 5 }]])
})

test('다른 컴퓨터 봇의 항목은 봇 id와 번호만 넣은 주소로 열고, 답은 보내지 않는다', async () => {
  const items: Remote = new Map([['u5', { botId: BOT, number: 5 }]])
  const urls: string[] = []
  const openUrl = async (url: string) => void urls.push(url)
  await openRemoteItem(openUrl, items, 'u5', '없음')
  assert.deepEqual(urls, [`orca://bot/${BOT}?botItem=5`])
  // 마지막으로 읽은 답 대기 항목이 아니면 열지 않는다
  await assert.rejects(openRemoteItem(openUrl, items, 'u1', '없음'), /없음/)
  await assert.rejects(openRemoteItem(openUrl, items, 7, '없음'), /없음/)
  // 지도에 이상한 값이 들어와도 주소를 만들지 않는다
  const bad: Remote = new Map([
    ['a', { botId: '../x?a=1', number: 5 }],
    ['b', { botId: BOT, number: 0 }],
    ['c', { botId: BOT, number: 1.5 }]
  ])
  for (const id of bad.keys()) await assert.rejects(openRemoteItem(openUrl, bad, id, '없음'), /주소를 만들 수 없습니다/)
  assert.equal(urls.length, 1)
  // 여는 데 실패하면 그 까닭을 넘긴다. 화면은 「<컴퓨터>에서 확인하세요」를 그대로 둔다
  await assert.rejects(openRemoteItem(async () => { throw new Error('열기 실패') }, items, 'u5', '없음'), /열기 실패/)
})

test('주소 열기는 셸 없이 운영체제의 열기 명령에 주소를 인자 하나로 넘긴다', () => {
  const url = `orca://bot/${BOT}?botItem=5`
  assert.deepEqual(openCommand(url, 'darwin'), ['/usr/bin/open', [url]])
  const [file, args] = openCommand(url, 'win32')
  assert.match(file, /System32\\rundll32\.exe$/)
  assert.deepEqual(args, ['url.dll,FileProtocolHandler', url])
  assert.deepEqual(openCommand(url, 'linux'), ['xdg-open', [url]])
})

test('마지막으로 읽은 이 컴퓨터의 작업만 맡은 봇의 대화를 연다', async () => {
  let open = [asked(1), item(4, 'in_progress', { owner: { name: '팀장', botId: BOT } })]
  const commands: string[] = []
  const run = async (args: string[]) => {
    commands.push(args.join(' '))
    if (args[1] === 'list') return { bots: [local, remote], unreachable: [] }
    if (args[0] === 'agent') return { agents: [] }
    if (args[2] === 'show') return { events: [] }
    if (args[1] === 'chats') return args[2] === 'open' ? { focused: true } : { chats: [{ id: 'h1', title: 'Home', home: true }] }
    if (args.includes('--environment')) return { items: args.includes('done') ? [] : [asked(5)] }
    return { items: args.includes('done') ? [] : open }
  }
  const talking: Talking = new Map()
  const read = createBoardReader(run, undefined, talking)
  const press = (id: unknown) => openChat(run, talking, id, '새로고침해 주세요')
  const opened = () => commands.filter((command) => command.startsWith('bot chats open'))
  await assert.rejects(press('u1'), /새로고침/) // 아직 읽지 않음
  await read(NOW)

  // 답을 기다리는 항목도 항목 카드가 아니라 그 항목을 만든 대화를 연다.
  await press('u1')
  await press('u4')
  assert.deepEqual(opened(), [`bot chats open chat-1 --bot ${BOT} --focus`, `bot chats open h1 --bot ${BOT} --focus`])
  // 다른 컴퓨터의 일, 엉뚱한 값
  for (const id of ['u5', 'orca://bot/x', '--help', null, { id: 'u1' }]) {
    await assert.rejects(press(id), /새로고침/)
  }
  open = [] // 끝남
  await read(NOW + MIN)
  await assert.rejects(press('u1'), /새로고침/)
  assert.equal(opened().length, 2)
})

const agent = (id: string | null, state: string, kind = 'chat') => ({
  orcaSessionId: id,
  kind,
  state,
  agent: 'claude',
  workspace: '팀장',
  title: '팀장'
})

/** 카드가 뜬 대화가 있는 두 컴퓨터. 답은 컴퓨터마다 바꿀 수 있다 */
function cards(answers: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = {
    'bot list': { bots: [local, remote], unreachable: [] },
    'agent list': {
      agents: [
        agent('c1', 'blocked'),
        agent('c2', 'waiting'),
        agent('c3', 'working'),
        agent('c4', 'done'),
        agent('c5', 'blocked', 'terminal'),
        agent('c6', 'blocked'), // 이름은 같지만 봇의 대화가 아님
        agent(null, 'blocked')
      ]
    },
    'agent list --environment windows': { agents: [agent('w1', 'blocked')] },
    'bot chats --bot b1': {
      chats: ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => ({ id, title: id === 'c2' ? null : 'Home' }))
    },
    'bot chats --bot b2 --environment windows': { chats: [{ id: 'w1', title: '설치' }] },
    ...answers
  }
  const calls: string[] = []
  const state = { focused: true }
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    if (line.startsWith('bot chats open')) return { focused: state.focused }
    if (line.startsWith('bot item list')) {
      return { items: line.includes('b1') && !line.includes('done') ? [asked(1)] : [] }
    }
    if (line.startsWith('bot item show')) return { events: [] }
    if (data[line] instanceof Error) throw data[line]
    return data[line]
  }
  const talking: Talking = new Map()
  const replying: Replying = new Map()
  return { run, calls, state, talking, replying, read: createBoardReader(run, undefined, talking, undefined, undefined, replying) }
}

test('항목이 아닌 답 대기도 봇의 대화면 id로 찾아 보인다', async () => {
  const board = await cards().read(NOW)
  assert.deepEqual(board.waitingChats, [
    { id: 'chat:c1', title: 'Home', labels: { bot: '팀장', botId: 'b1', projects: [] }, answerAt: { kind: 'chat' } },
    { id: 'chat:c2', title: null, labels: { bot: '팀장', botId: 'b1', projects: [] }, answerAt: { kind: 'chat' } },
    {
      id: 'chat:w1',
      title: '설치',
      labels: { bot: '비서(windows)', botId: 'b2', projects: [] },
      answerAt: { kind: 'computer', name: 'windows' }
    }
  ])
  assert.deepEqual(board.chatsUnread, [])
  assert.equal(board.open.length, 1) // 같은 봇의 답 대기 항목도 그대로
})

test('기다리거나 일하는 대화가 없으면 봇의 대화 목록을 묻지 않는다', async () => {
  const { read, calls } = cards({
    'agent list': { agents: [agent('c4', 'done')] },
    'agent list --environment windows': { agents: [] }
  })
  assert.deepEqual((await read(NOW)).waitingChats, [])
  assert.ok(!calls.some((call) => call.startsWith('bot chats')))
})

test('대기 대화를 읽지 못해도 나머지는 보이고, 읽지 못한 것을 알린다', async () => {
  const fail = new Error('모르는 명령')
  const here = await cards({ 'agent list': fail }).read(NOW)
  assert.deepEqual(here.chatsUnread, ['이 컴퓨터'])
  assert.deepEqual([here.open.length, here.waitingChats.length], [1, 1])
  assert.deepEqual(here.offline, [])

  const away = await cards({ 'bot chats --bot b2 --environment windows': fail }).read(NOW)
  assert.deepEqual(away.chatsUnread, ['windows'])
  assert.deepEqual([away.waitingChats.length, away.offline.length], [2, 0])

  // 목록이 잘렸으면 빠진 대화가 있을 수 있다
  const cut = await cards({ 'agent list': { agents: [agent('c1', 'blocked')], truncated: true } }).read(NOW)
  assert.deepEqual([cut.waitingChats.length, cut.chatsUnread], [2, ['이 컴퓨터']])
})

test('마지막으로 읽은 대기 대화만 연다', async () => {
  const { run, calls, state, talking, read } = cards()
  await read(NOW)
  const press = (id: string) => openChat(run, talking, id, '새로고침해 주세요')
  const opened = () => calls.filter((call) => call.startsWith('bot chats open'))
  await press('chat:c2')
  assert.deepEqual(opened(), ['bot chats open c2 --bot b1 --focus'])
  for (const id of ['c1', 'chat:c6', 'chat:w1']) {
    await assert.rejects(press(id), /새로고침/)
  }
  assert.equal(opened().length, 1)
  state.focused = false
  await assert.rejects(press('chat:c2'), /앞으로 가져오지 못했습니다/)
})

test('항목 없이 일하는 봇의 대화는 대화 작업으로 넣고, 마지막 요청을 제목으로 쓴다', async () => {
  const { run, calls, talking, replying, read } = cards({
    'agent list --environment windows': { agents: [agent('w1', 'working')] },
    'bot chats --bot b1': {
      chats: [
        { id: 'c1', title: 'Home' },
        { id: 'c3', title: 'Home', lastAsked: '\n**남은 작업**에 비서실장도 보이게 해 줘\n자세한 내용' }
      ]
    },
    'bot chats --bot b2 --environment windows': { chats: [{ id: 'w1', title: '설치', lastAsked: null }] }
  })
  const board = await read(NOW)
  assert.deepEqual(board.workingChats, [
    {
      id: 'chat:c3',
      title: '남은 작업에 비서실장도 보이게 해 줘',
      labels: { bot: '팀장', botId: 'b1', projects: [] },
      answerAt: { kind: 'chat' },
      ai: { computer: null, runners: [{ agent: 'claude', model: null, effort: null, configured: false }], unread: false }
    },
    {
      id: 'chat:w1',
      title: '설치',
      labels: { bot: '비서(windows)', botId: 'b2', projects: [] },
      answerAt: { kind: 'computer', name: 'windows' },
      ai: { computer: 'windows', runners: [{ agent: 'claude', model: null, effort: null, configured: false }], unread: false }
    }
  ])
  assert.deepEqual(board.waitingChats.map(({ id }) => id), ['chat:c1'])
  assert.equal(board.open.length, 1) // 답 대기 항목은 진행 중이 아니므로 대화를 가리지 않는다
  // 이 컴퓨터의 대화는 열 수 있다
  assert.deepEqual(talking.get('chat:c3'), { botId: 'b1', chatId: 'c3' })
  assert.deepEqual(talking.get('chat:c1'), { botId: 'b1', chatId: 'c1' })
  await openChat(run, talking, 'chat:c3', '새로고침해 주세요')
  assert.ok(calls.includes('bot chats open c3 --bot b1 --focus'))
  // 0.9.12 일하는 대화 작업만 종료 단추(chatWork)를 받는다. 답을 기다리는 대화는 받지 않는다
  assert.deepEqual(replying.get('chat:c3'), { number: null, botId: 'b1', chatId: 'c3', computer: null, on: null, chatWork: true })
  assert.deepEqual(replying.get('chat:w1'), { number: null, botId: 'b2', chatId: 'w1', computer: 'windows', on: 'windows', chatWork: true })
  assert.equal(replying.get('chat:c1')?.chatWork, undefined)
})

test('진행 중 항목과 이어진 대화는 대화 작업으로 한 번 더 넣지 않는다', async () => {
  const both = { 'agent list': { agents: [agent('c1', 'working'), agent('c3', 'working')] } }
  const shown = async (items: unknown[]) => {
    const { run } = fakeOrca({ open: items })
    const fake = async (args: string[]) => {
      const line = args.join(' ')
      if (line in both) return both[line as keyof typeof both]
      if (line === 'bot chats --bot b1') return { chats: [{ id: 'c1', title: 'Home' }, { id: 'c3', title: '다른 일' }] }
      return run(args)
    }
    return (await createBoardReader(fake)(NOW)).workingChats.map(({ id }) => id)
  }
  // 항목을 만든 대화만 뺀다
  assert.deepEqual(await shown([item(1, 'in_progress', { chat: { id: 'c1', kind: 'home' } })]), ['chat:c3'])
  // 대화를 모르는 진행 중 항목이 있으면 그 봇의 일하는 대화를 모두 뺀다
  assert.deepEqual(await shown([item(1, 'in_progress')]), [])
  // 시작 전 항목은 일하는 대화를 가리지 않는다
  assert.deepEqual(await shown([item(1, 'planned', { chat: { id: 'c1', kind: 'home' } })]), ['chat:c1', 'chat:c3'])
})

test('그림을 찾을 봇은 이름이 아니라 id로 알리고, 주인은 빼며 다른 컴퓨터의 봇도 id를 넘긴다(0.9.2)', async () => {
  const owner = { name: '팀장', botId: 'b1' }
  const botIds = async (assignee: unknown, options = {}) => {
    const { run } = fakeOrca({ open: [item(1, 'in_progress', { owner, assignee })], ...options })
    return (await createBoardReader(run)(NOW)).open.map(({ labels }) => labels.botId)
  }
  assert.deepEqual(await botIds({ kind: 'bot', botId: 'b9', name: '팀장' }), ['b9'])
  assert.deepEqual(await botIds(null), ['b1'])
  assert.deepEqual(await botIds({ kind: 'owner' }), [null])
  const away = {
    roster: { bots: [remote], unreachable: [] },
    // 다른 컴퓨터 봇이 맡은 항목. 그 봇의 id(b2)를 그대로 넘긴다
    remote: () => ({ items: [item(5, 'in_progress', { assignee: { kind: 'bot', botId: 'b2', name: '비서' } })], events: [] })
  }
  assert.deepEqual(await botIds(null, away), ['b2'])
})

test('남은 항목마다 맡은 봇의 대화를 알리고, 이 컴퓨터의 것만 열 수 있게 둔다', async () => {
  const { run } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [
      item(1, 'in_progress', { owner: { name: '팀장', botId: BOT }, chat: { id: 'c9' } }),
      item(2, 'planned', { owner: { name: '팀장', botId: '../x' } }),
      item(4, 'waiting', { owner: { name: '팀장', botId: BOT } })
    ],
    done: [item(3, 'done', { owner: { name: '팀장', botId: BOT }, closedAt: NOW })],
    remote: () => ({ items: [item(5, 'waiting', { owner: { name: '비서', botId: BOT } })], events: [] })
  })
  const talking: Talking = new Map()
  const { open } = await createBoardReader(run, undefined, talking)(NOW)
  assert.deepEqual(Object.fromEntries(open.map(({ id, chatAt }) => [id, chatAt])), {
    u1: { kind: 'item' },
    u2: { kind: 'none' },
    u4: { kind: 'item' },
    u5: { kind: 'computer', name: 'windows' }
  })
  // 항목을 만든 대화를 모르면 null로 두고, 열 때 그 봇의 홈 대화를 찾는다.
  assert.deepEqual([...talking], [
    ['u1', { botId: BOT, chatId: 'c9' }],
    ['u4', { botId: BOT, chatId: null }]
  ])
})

test('항목을 만든 대화를, 모르면 봇의 홈 대화를 앞으로 가져와 연다', async () => {
  const calls: string[] = []
  let chats: unknown = { chats: [{ id: 'c1', title: '다른 일' }, { id: 'h1', title: 'Home', home: true }] }
  let focused = true
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    if (line.startsWith('bot chats open')) return { focused }
    if (line.startsWith('bot chats')) return chats
    throw new Error(line)
  }
  const talking: Talking = new Map([
    ['u1', { botId: BOT, chatId: 'c9' }],
    ['u4', { botId: BOT, chatId: null }],
    ['chat:c3', { botId: 'b1', chatId: 'c3' }]
  ])
  await openChat(run, talking, 'u1', '없음')
  await openChat(run, talking, 'u4', '없음')
  await openChat(run, talking, 'chat:c3', '없음')
  assert.deepEqual(calls, [
    `bot chats open c9 --bot ${BOT} --focus`,
    `bot chats --bot ${BOT}`,
    `bot chats open h1 --bot ${BOT} --focus`,
    'bot chats open c3 --bot b1 --focus'
  ])
  await assert.rejects(openChat(run, talking, 'u3', '없음'), /없음/)
  chats = { chats: [{ id: 'c1', title: '다른 일' }] }
  await assert.rejects(openChat(run, talking, 'u4', '없음'), /홈 대화를 찾지 못했습니다/)
  focused = false
  await assert.rejects(openChat(run, talking, 'u1', '없음'), /화면 앞으로 가져오지 못했습니다/)
})

test('이 컴퓨터의 기다리거나 일하는 대화만 열 대화로 둔다', async () => {
  const { read, talking } = cards({ 'agent list --environment windows': { agents: [agent('w1', 'working')] } })
  await read(NOW)
  assert.deepEqual([...talking].filter(([id]) => id.startsWith('chat:')), [
    ['chat:c1', { botId: 'b1', chatId: 'c1' }],
    ['chat:c2', { botId: 'b1', chatId: 'c2' }],
    ['chat:c3', { botId: 'b1', chatId: 'c3' }]
  ])
})

test('메일로 깨어난 대화는 머리글 대신 Subject나 본문 첫 줄을 제목으로 쓴다', () => {
  const title = (lastAsked: string) => chatWorkTitle({ id: 'c', title: 'Home', lastAsked })
  const head = '──── From: ORCA_SESSION_ID:CEFACE56-3AFC-4E50-8073-C1E70C9E838E (orca_session_id:ceface56-3afc-4e50-8073-c1e70c9e838e) (handoff) ────'
  assert.equal(
    title(`${head}\nSubject: 신규 워커 Claude 우선 배정\n주인 결정입니다.\n[Payload: {"a":[1]}]`),
    '신규 워커 Claude 우선 배정'
  )
  // Orca가 한 줄로 이어 붙인 실제 글. Subject 뒤 본문까지 이어지므로 60자로 줄인다
  assert.equal(
    title(`${head} Subject: 신규 워커 Claude 우선 배정 주인 결정입니다. Claude 구독이 Codex보다 상위 요금제이므로`),
    '신규 워커 Claude 우선 배정 주인 결정입니다. Claude 구독이 Codex보다 상위 요금제이므로'
  )
  assert.equal(
    title(`[Orca: you have no live work now.]\n[Orca: Item 79 is In progress but nothing is running.]\n${head}\nSubject: 블로그 계획 재개`),
    '블로그 계획 재개'
  )
  assert.equal(title(`${head}\n[Reply: msg_1]\n────────\n\n본문 첫 줄\n둘째 줄`), '본문 첫 줄')
  assert.equal(title('[Orca: you have no live work now.] 남은 작업 정리해 줘'), '남은 작업 정리해 줘')
  assert.equal(title(head), head.slice(0, 59) + '…')
  assert.equal(title('그냥 요청 "──── From: X" 이런 글'), '그냥 요청 "──── From: X" 이런 글')
})

test('카드마다 맡긴 워커를 상태·시간·AI·작업 공간과 함께 보내고, 이 컴퓨터에서 열 수 있는 것만 연다', async () => {
  const full = (id: string, more: { state: string; completedAt?: string | null; worktreeId?: string | null; handle?: string; released?: string }) => ({
    dispatch: { id, runId: 'run1', taskId: `t_${id}`, followUpOf: null, processIncarnation: null, hostScope: { kind: 'local' }, createdAt: '2026-12-16 05:30:00', completedAt: more.completedAt ?? null },
    worker: {
      state: more.state,
      worktreeId: more.worktreeId ?? null,
      agentTerminalHandle: more.handle ?? `structworker_${id}`,
      startOptions: { launch: { effective: { agent: 'claude' } }, runtime: { model: 'claude-opus-5-5' } }
    },
    terminalResource: { releaseState: more.released ?? 'not_requested' }
  })
  const shows: Record<string, unknown> = {
    c1: full('c1', { state: 'ready', worktreeId: 'r1::/work/app-copy' }),
    c2: full('c2', { state: 'succeeded', completedAt: '2026-12-16 05:39:00', worktreeId: 'folder:f1', released: 'completed' }),
    c3: full('c3', { state: 'failed', completedAt: '2026-12-16 05:36:00', worktreeId: null }),
    c4: full('c4', { state: 'ready', worktreeId: 'r1::/work/app-copy', handle: 'term_4' })
  }
  const base = fakeOrca({ open: [item(1, 'in_progress', { links: ['c1', 'c2', 'c3', 'c4'].map(worker) }), item(2, 'in_progress')] })
  const run = async (args: string[]) => {
    const line = args.join(' ')
    if (line.startsWith('orchestration worker-show') && line.includes('--full')) {
      base.calls.push(line)
      return shows[args[3]]
    }
    if (line.startsWith('orchestration task-list')) {
      return { tasks: ['c1', 'c2', 'c3', 'c4'].map((id) => ({ id: `t_${id}`, task_title: `일 ${id}`, result: null })) }
    }
    if (line.startsWith('worktree ps')) return { worktrees: [{ worktreeId: 'folder:f1', displayName: '팀장 홈' }] }
    return base.run(args)
  }
  const opening: Opening = new Map()
  const { open } = await createBoardReader(run, undefined, undefined, opening)(NOW)
  const [first, second] = open
  assert.deepEqual(second.workers, [])
  assert.deepEqual(
    first.workers.map(({ id, title, outcome, agent, model, workspace, openable }) => ({ id, title, outcome, agent, model, workspace, openable })),
    [
      { id: 'c1', title: '일 c1', outcome: 'running', agent: 'claude', model: 'claude-opus-5-5', workspace: 'app-copy', openable: true },
      { id: 'c2', title: '일 c2', outcome: 'succeeded', agent: 'claude', model: 'claude-opus-5-5', workspace: '팀장 홈', openable: true },
      // 작업 공간을 모르면 열지 않는다.
      { id: 'c3', title: '일 c3', outcome: 'failed', agent: 'claude', model: 'claude-opus-5-5', workspace: null, openable: false },
      { id: 'c4', title: '일 c4', outcome: 'running', agent: 'claude', model: 'claude-opus-5-5', workspace: 'app-copy', openable: true }
    ]
  )
  assert.equal(first.workers[1].endedAt! - first.workers[1].startedAt!, 9 * MIN)
  // 대화형 워커는 작업 공간을, 살아 있는 터미널 워커는 그 터미널을 연다.
  assert.deepEqual(opening.get('u1 c1'), { workspace: 'r1::/work/app-copy', terminal: null })
  assert.deepEqual(opening.get('u1 c4'), { workspace: 'r1::/work/app-copy', terminal: 'term_4' })
  assert.equal(opening.has('u1 c3'), false)

  const called: [string, unknown][] = []
  const host = (focused: boolean) => ({
    call: async (method: string, params: Record<string, unknown>) => {
      called.push([method, params])
      return method === 'terminal.focus' ? { focused } : { opened: true }
    }
  })
  await openWorker(host(true), opening, 'u1', 'c4')
  await openWorker(host(false), opening, 'u1', 'c4')
  await openWorker(host(true), opening, 'u1', 'c2')
  assert.deepEqual(called, [
    ['terminal.focus', { terminalId: 'term_4' }],
    // 터미널을 앞으로 가져오지 못하면 작업 공간이라도 연다.
    ['terminal.focus', { terminalId: 'term_4' }],
    ['workspace.open', { workspaceId: 'r1::/work/app-copy' }],
    ['workspace.open', { workspaceId: 'folder:f1' }]
  ])
  // 화면이 보낸 값으로 명령을 만들지 않는다.
  await assert.rejects(openWorker(host(true), opening, 'u1', 'c3'), /열 수 있는 워커가 아닙니다/)
  await assert.rejects(openWorker(host(true), opening, 'u9', 'c1'), /열 수 있는 워커가 아닙니다/)
})

test('다른 컴퓨터 작업의 워커는 보이기만 하고 열지 않는다', async () => {
  const shown = {
    dispatch: { id: 'c1', runId: 'run1', taskId: 't1', followUpOf: null, processIncarnation: null, hostScope: { kind: 'local' }, createdAt: '2026-12-16 05:30:00', completedAt: null },
    worker: { state: 'ready', worktreeId: 'r1::/work/a', agentTerminalHandle: 'structworker_1', startOptions: null }
  }
  const run = async (args: string[]) => {
    const line = args.join(' ')
    if (line === 'bot list') return { bots: [remote], unreachable: [] }
    if (line.startsWith('bot item list')) return { items: line.includes('--status done') ? [] : [item(1, 'in_progress', { links: [worker('c1')] })] }
    if (line.startsWith('bot item show')) return { events: [] }
    if (line.startsWith('orchestration worker-show')) return shown
    if (line.startsWith('orchestration task-list')) return { tasks: [{ id: 't1', task_title: '원격 일', result: null }] }
    if (line.startsWith('orchestration worker-list')) return { workers: [] }
    if (line.startsWith('repo list')) return { repos: [] }
    if (line.startsWith('worktree ps')) return { worktrees: [] }
    if (line.startsWith('agent list')) return { agents: [] }
    return {}
  }
  const opening: Opening = new Map()
  const { open } = await createBoardReader(run, undefined, undefined, opening)(NOW)
  assert.equal(open[0].workers[0].title, '원격 일')
  assert.equal(open[0].workers[0].openable, false)
  assert.equal(opening.size, 0)
})

test('답글 아이콘은 모든 상태의 항목 카드와 끝낸 작업, 다른 컴퓨터 항목에 대상이 있고 제목 번호는 Orca 번호다', async () => {
  const BOT = '11111111-2222-3333-4444-555555555555'
  const CHAT = '0568f206-83b5-443f-86fc-723f5d436c71'
  const mine = { owner: { name: '팀장', botId: BOT }, chat: { id: CHAT } }
  const { run } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [
      item(1, 'in_progress', mine),
      item(2, 'planned', mine),
      item(3, 'needs_you', { ...mine, question: { eventId: 'e2', text: '물음' } }),
      item(4, 'waiting', { ...mine, wait: { text: 'CI', at: NOW } }),
      item(5, 'in_progress', { owner: { name: '팀장', botId: BOT } }),
      item(6, 'in_progress', { ...mine, chat: { id: 'chat:이상한 값' } })
    ],
    done: [item(7, 'done', { ...mine, closedAt: NOW - MIN })],
    remote: () => ({ items: [{ ...item(9, 'planned', { ...mine, assignee: { kind: 'bot', botId: 'b2', name: '비서' } }), uid: 'r9' }], events: [] })
  })
  const replying: Replying = new Map()
  const { open, done } = await createBoardReader(run, undefined, undefined, undefined, undefined, replying)(NOW)
  assert.deepEqual(open.map(({ id, number }) => [id, number]).sort(), [['r9', 9], ['u1', 1], ['u2', 2], ['u3', 3], ['u4', 4], ['u5', 5], ['u6', 6]])
  assert.deepEqual(done.map(({ id, number }) => [id, number]), [['u7', 7]])
  // 남은 항목에는 종료 단추가 멈출 dispatch 목록(0.9.11)이 붙고, 끝낸 작업에는 없다
  for (const id of ['u1', 'u2', 'u3', 'u4']) {
    assert.deepEqual(replying.get(id), { number: Number(id.slice(1)), botId: BOT, chatId: CHAT, computer: null, on: null, dispatches: [] })
  }
  assert.deepEqual(replying.get('u7'), { number: 7, botId: BOT, chatId: CHAT, computer: null, on: null })
  // 대화 id를 모르거나 모양이 다르면 null로 두고 봇의 홈 대화로 보낸다
  assert.deepEqual(replying.get('u5'), { number: 5, botId: BOT, chatId: null, computer: null, on: null, dispatches: [] })
  assert.deepEqual(replying.get('u6'), { number: 6, botId: BOT, chatId: null, computer: null, on: null, dispatches: [] })
  // 다른 컴퓨터 항목은 그 컴퓨터의 --environment 값으로 보낸다
  const far = replying.get('r9')
  assert.equal(far?.number, 9)
  assert.equal(far?.chatId, CHAT)
  assert.equal(far?.on, 'windows')
  assert.ok(far?.computer)
  assert.ok(open.every((task) => task.replyBlocked === null))
})

test('종료 단추의 대상 워커는 그 항목의 dispatch 링크(처음 맡긴 일과 이어서 맡긴 일)뿐이다', async () => {
  const BOT = '11111111-2222-3333-4444-555555555555'
  const mine = { owner: { name: '팀장', botId: BOT } }
  const { run } = fakeOrca({
    open: [
      item(1, 'in_progress', { ...mine, links: [{ kind: 'dispatch', ref: 'c0', latest: 'c1' }, { kind: 'url', ref: 'c9' }] }),
      item(2, 'needs_you', { ...mine, links: [{ kind: 'dispatch', ref: 'c2' }], question: { eventId: 'e2', text: '물음' } })
    ],
    done: [item(3, 'done', { ...mine, closedAt: NOW - MIN, links: [{ kind: 'dispatch', ref: 'c3' }] })]
  })
  const replying: Replying = new Map()
  await createBoardReader(run, undefined, undefined, undefined, undefined, replying)(NOW)
  assert.deepEqual(replying.get('u1')?.dispatches, ['c1', 'c0'])
  assert.deepEqual(replying.get('u2')?.dispatches, ['c2'])
  assert.equal(replying.get('u3')?.dispatches, undefined)
})

test('사건이 한 쪽(50건)을 넘는 항목은 --after로 끝까지 읽어 마지막 needs_you의 질문 열쇠를 잃지 않는다', async () => {
  const status = (id: string, to: string): ItemEvent => ({ id, kind: 'status', at: 1, data: { from: 'x', to } })
  const pages: Record<string, { events: ItemEvent[]; nextCursor?: string | null }> = {
    first: { events: [status('e1', 'needs_you'), status('e2', 'in_progress')], nextCursor: 'e2' },
    e2: { events: [status('e3', 'needs_you')], nextCursor: null }
  }
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    const at = args.indexOf('--after')
    return pages[at === -1 ? 'first' : args[at + 1]]
  }
  const events = await readAllEvents(run, 121, ['--environment', 'windows'])
  assert.deepEqual(calls, [
    ['bot', 'item', 'show', '121', '--environment', 'windows'],
    ['bot', 'item', 'show', '121', '--after', 'e2', '--environment', 'windows']
  ])
  assert.equal(askKeyOf(events, 'q1'), 'e3 q1')
  // 첫 쪽만 읽으면 열쇠가 비어 「답했음」 단추가 그려지지 않던 경우
  assert.equal(askKeyOf(pages.first.events, 'q1'), null)
  // 같은 자리를 다시 주면 멈춘다
  let loops = 0
  await readAllEvents(async () => (loops++, { events: [status('e9', 'done')], nextCursor: 'e9' }), 1, [])
  assert.equal(loops, 2)
})

test('기록 읽기 시간이 다하면 남은 항목은 빈 기록으로 그리고 다음 읽기가 이어 읽는다', async () => {
  const { run, calls } = fakeOrca({ open: [item(1, 'in_progress'), item(2, 'needs_you', { question: { eventId: 'e2', text: '긴 설명' } })] })
  const shows = () => calls.filter((call) => call.startsWith('bot item show')).length
  const first = await createBoardReader(run, undefined, undefined, undefined, undefined, undefined, 0)(NOW)
  assert.equal(shows(), 0)
  assert.equal(first.open.length, 2)
  const read = createBoardReader(run)
  await read(NOW)
  assert.equal(shows(), 2)
  assert.ok((await read(NOW)).open.some((task) => task.askKey))
  assert.equal(shows(), 2)
})

test('읽기가 도중에 끊겨도 이미 읽은 항목의 기록은 다음 읽기에서 다시 읽지 않는다', async () => {
  const base = fakeOrca({ open: [item(1, 'in_progress'), item(2, 'in_progress'), item(3, 'in_progress')] })
  let stop = true
  const shown: string[] = []
  const run = async (args: string[]) => {
    const line = args.join(' ')
    if (line.startsWith('bot item show')) {
      // 첫 읽기는 둘째 기록을 읽은 뒤 끊긴다(패널 요청의 30초 시간 초과와 같음)
      if (stop && shown.length === 2) throw new Error('cancelled')
      shown.push(line)
    }
    return base.run(args)
  }
  const read = createBoardReader(run)
  await assert.rejects(read(NOW), /cancelled/)
  stop = false
  await read(NOW)
  assert.equal(shown.length, 3)
  assert.equal(new Set(shown).size, 3)
})

test('기록 읽기 시간이 다해 질문 열쇠를 모르는 작업은 「답했음」 표시를 지우지 않는다', async () => {
  const { run } = fakeOrca({ open: [item(2, 'needs_you', { question: { eventId: 'e2', text: '긴 설명' } })] })
  const known = (await createBoardReader(run)(NOW)).open[0]
  assert.ok(known.askKey)
  const board = await createBoardReader(run, undefined, undefined, undefined, undefined, undefined, 0)(NOW)
  assert.equal(board.open[0].askKey, null)
  const marked = applyMarks(board, { [known.id]: known.askKey })
  assert.equal(marked.changed, false)
  assert.equal(marked.board.open[0].answered, true)
})

/** 항목 없는 워커(0.9.52). live의 열쇠는 dispatch id. chat은 맡긴 대화, session은 워커 자신의 대화 */
type Loose = { chat: string | null; session: string; origin?: string; done?: boolean }
function looseOrca(here: Record<string, Loose>, there: Record<string, Loose> = {}, agents: unknown[] = [], items: unknown[] = []) {
  const run = async (args: string[]) => {
    const line = args.join(' ')
    const far = line.endsWith('--environment windows')
    const live = far ? there : here
    if (line === 'bot list') return { bots: [local, remote], unreachable: [] }
    if (line.startsWith('agent list')) return { agents: far ? [] : agents }
    if (line.startsWith('bot item list')) return { items: line.includes('b1') && !line.includes('done') ? items : [] }
    if (line.startsWith('bot item show')) return { events: [] }
    if (line.startsWith('bot chats --bot b1')) return { chats: [{ id: 'c1', title: 'Home' }] }
    if (line.startsWith('bot chats --bot b2')) return { chats: [{ id: 'w1', title: 'Home' }] }
    if (line.startsWith('repo list')) return { repos: [{ id: 'r1', displayName: 'soriamp' }] }
    if (line.startsWith('worktree ps')) return { worktrees: [] }
    if (line.startsWith('orchestration worker-list')) {
      return { workers: Object.keys(live).map((id) => ({ dispatchId: id, taskId: `t-${id}`, liveness: 'live', agent: 'claude/m', workspace: 'r1::/w/x' })) }
    }
    if (line.startsWith('orchestration dispatch-show')) {
      const id = args[3].slice(2)
      return { dispatch: { id, creator_orca_session_id: live[id].chat, origin_ref: live[id].origin ?? null } }
    }
    if (line.startsWith('orchestration worker-show')) {
      const one = live[args[3]]
      const completedAt = one.done ? '2026-12-16 05:59:00' : null
      return {
        dispatch: { id: args[3], runId: 'run1', taskId: `t-${args[3]}`, processIncarnation: `structured:${one.session}`, createdAt: new Date(NOW - 12 * MIN).toISOString(), completedAt },
        worker: { state: one.done ? 'succeeded' : 'ready' },
        settings: { runtime: { model: 'm', effort: 'high' } }
      }
    }
    if (line.startsWith('orchestration task-list')) return { tasks: Object.keys(live).map((id) => ({ id: `t-${id}`, task_title: `일 ${id}` })) }
    throw new Error(`모르는 명령: ${line}`)
  }
  const talking: Talking = new Map()
  const replying: Replying = new Map()
  return { talking, replying, read: createBoardReader(run, undefined, talking, undefined, undefined, replying) }
}

test('봇이 차례를 마쳐도 항목 없는 워커는 워커마다 보이고, 항목에 이어진 워커와 끝난 워커는 빠진다(0.9.52)', async () => {
  const { read, talking, replying } = looseOrca(
    {
      k1: { chat: 'C1', session: 's1' },
      k2: { chat: 'c1', session: 's2' },
      linked: { chat: 'c1', session: 's3' },
      origin: { chat: 'c1', session: 's4', origin: 'bot-item:gone' },
      ended: { chat: 'c1', session: 's5', done: true },
      lost: { chat: null, session: 's6' }
    },
    { far: { chat: 'w1', session: 's7' }, k1: { chat: null, session: 's1' } },
    [agent('c1', 'done'), agent('s1', 'working'), agent('s2', 'done')],
    [item(1, 'waiting', { links: [worker('linked')] })]
  )
  const board = await read(NOW)
  assert.deepEqual(board.workingChats.map(({ id }) => id), ['worker:k1', 'worker:k2', 'worker:lost', 'worker:far'])
  assert.deepEqual(board.workersUnread, [])
  assert.deepEqual(board.workingChats[0], {
    id: 'worker:k1',
    title: '일 k1',
    labels: { bot: '팀장', botId: 'b1', projects: ['soriamp'], listed: ['soriamp'] },
    answerAt: { kind: 'chat' },
    ai: { computer: null, runners: [{ agent: 'claude', model: 'm', effort: 'high', configured: false }], unread: false },
    worker: { id: 'k1', startedAt: NOW - 12 * MIN, state: 'working', chatBusy: false },
    replyBlocked: null,
    parent: 'chat:c1'
  })
  const [, idle, lost, far] = board.workingChats
  assert.equal(idle.worker?.state, 'done')
  // 맡긴 봇을 모르면 대화·답글·종료의 대상을 두지 않는다
  assert.deepEqual([lost.labels.bot, lost.answerAt.kind, !!lost.replyBlocked], ['봇 모름', 'none', true])
  assert.deepEqual([...talking.keys()].filter((id) => id.startsWith('worker:')), ['worker:k1', 'worker:k2'])
  assert.deepEqual([...replying.keys()].filter((id) => id.startsWith('worker:')), ['worker:k1', 'worker:k2', 'worker:far'])
  assert.deepEqual([far.labels.bot, far.answerAt], ['비서(windows)', { kind: 'computer', name: 'windows' }])
  assert.deepEqual(replying.get('worker:far'), { number: null, botId: 'b2', chatId: 'w1', computer: 'windows', on: 'windows', chatWork: true, worker: { id: 'far', title: '일 far' } })
})

test('워커 카드가 있는 대화는 일하는 중이어도 대화 작업으로 한 번 더 넣지 않고 워커 카드에 적는다(0.9.52)', async () => {
  const busy = [agent('c1', 'working'), agent('s1', 'working')]
  const { workingChats } = await looseOrca({ k1: { chat: 'c1', session: 's1' } }, {}, busy).read(NOW)
  assert.deepEqual(workingChats.map(({ id, worker }) => [id, worker?.chatBusy]), [['worker:k1', true]])
  const without = await looseOrca({}, {}, busy).read(NOW)
  assert.deepEqual(without.workingChats.map(({ id }) => id), ['chat:c1'])
})

test('항목 없는 워커는 맡긴 봇 대화 아래로 묶고, 모르는 대화와 봇이 아닌 대화는 묶지 않는다', async () => {
  const here = {
    k1: { chat: 'C1', session: 's1' },
    k2: { chat: 'c1', session: 's2' },
    lost: { chat: null, session: 's3' },
    other: { chat: 'not-a-bot', session: 's4' }
  }
  const idle = looseOrca(here, { far: { chat: 'w1', session: 's5' } }, [agent('c1', 'done'), agent('s1', 'working')])
  const board = await idle.read(NOW)
  assert.deepEqual(board.workingChats.map(({ id, parent }) => [id, parent]), [
    ['worker:k1', 'chat:c1'],
    ['worker:k2', 'chat:c1'],
    ['worker:lost', undefined],
    ['worker:other', undefined],
    ['worker:far', 'chat:w1']
  ])
  // 쉬는 대화도 부모로 한 번만 나오고, 열려 있지 않은 대화는 그렇게 적는다
  assert.deepEqual(board.parentChats?.map(({ id, state, chatWork }) => [id, state, chatWork]), [
    ['chat:c1', 'idle', false],
    ['chat:w1', 'closed', false]
  ])
  // 대화 열기와 답글은 되고, 쉬는 대화에는 종료를 두지 않는다
  assert.deepEqual(idle.talking.get('chat:c1'), { botId: 'b1', chatId: 'c1' })
  assert.deepEqual(idle.replying.get('chat:c1'), { number: null, botId: 'b1', chatId: 'c1', computer: null, on: null })
})

test('부모 대화의 종료 단추는 대화도 일할 때만 두고, 진행 중 항목이 있는 대화에는 두지 않는다', async () => {
  const busy = [agent('c1', 'working'), agent('s1', 'working')]
  const parent = async (items: unknown[]) => (await looseOrca({ k1: { chat: 'c1', session: 's1' } }, {}, busy, items).read(NOW)).parentChats?.[0]
  assert.deepEqual([(await parent([]))?.state, (await parent([]))?.chatWork], ['working', true])
  const itemed = await parent([item(1, 'in_progress', { chat: { id: 'c1', kind: 'home' } })])
  assert.deepEqual([itemed?.state, itemed?.chatWork], ['working', false])
})

test('확인이 필요한 부모 대화는 답 대기에도 그대로 있다', async () => {
  const board = await looseOrca({ k1: { chat: 'c1', session: 's1' } }, {}, [agent('c1', 'blocked')]).read(NOW)
  assert.deepEqual(board.waitingChats.map(({ id }) => id), ['chat:c1'])
  assert.deepEqual(board.parentChats?.map(({ id, state }) => [id, state]), [['chat:c1', 'check']])
})
