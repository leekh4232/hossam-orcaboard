import { assert, test } from 'orca/testing'
import { createBoardReader, weekStart } from './board'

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
    ...more
  }
}
const local = { id: 'b1', name: '팀장' }
const remote = { id: 'b2', name: '비서', server: { name: 'windows', on: 'windows' } }

function fakeOrca(options: { roster?: unknown; open?: unknown[]; done?: unknown[]; remote?: () => unknown }) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    const line = args.join(' ')
    calls.push(line)
    if (line === 'bot list') return options.roster ?? { bots: [local], unreachable: [] }
    if (line.includes('--environment windows')) return (options.remote ?? (() => ({ items: [] })))()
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
  const { open } = await createBoardReader(run, 'darwin')(NOW)
  const [waiting, asking] = open
  assert.equal(waiting.waitsOn, 'CI 결과')
  assert.equal(waiting.who, '팀장(맥)')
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
  const { done } = await createBoardReader(run, 'darwin')(NOW)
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
    const board = await createBoardReader(run, 'darwin')(NOW)
    assert.deepEqual(board.offline, ['윈도우'])
    assert.equal(board.open.length, 1)
  }
})

test('이 컴퓨터를 읽지 못하면 빈 화면으로 숨기지 않고 실패를 알린다', async () => {
  const reader = createBoardReader(async () => {
    throw new Error('Orca가 응답하지 않음')
  }, 'darwin')
  await assert.rejects(reader(NOW), /응답하지 않음/)
})

test('바뀌지 않은 항목의 기록은 다시 읽지 않고, 읽기 명령만 쓴다', async () => {
  const { run, calls } = fakeOrca({
    roster: { bots: [local, remote], unreachable: [] },
    open: [item(1, 'in_progress')]
  })
  const read = createBoardReader(run, 'darwin')
  await read(NOW)
  await read(NOW + 30_000)
  assert.equal(calls.filter((call) => call.startsWith('bot item show')).length, 1)
  assert.ok(calls.every((call) => /^bot (list|item list|item show)\b/.test(call)))
})
