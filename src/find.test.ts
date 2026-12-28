import { assert, test } from 'orca/testing'
import { createBoardReader, type Known } from './board'
import { buildDetail } from './detail'
import { createFinder } from './find'

const NOW = new Date(2026, 11, 16, 15, 0).getTime() // 수요일
const MIN = 60_000
const DAY = 24 * 60 * MIN

/** 이 컴퓨터와 windows에 끝낸 작업이 있는 Orca */
function setup() {
  const state = { now: NOW, off: false, boards: 0 }
  const item = (number: number, closedAt: number, name: string) => ({
    uid: `u${number}`, number, title: `작업 ${number}`, description: null, status: 'done',
    assignee: null, owner: { name }, question: null, wait: null, version: 1, lastEventId: 'e1',
    createdAt: closedAt - 30 * MIN, updatedAt: closedAt, closedAt, links: []
  })
  const run = async (args: string[]) => {
    const line = args.join(' ')
    const away = line.includes('--environment windows')
    if (line === 'bot list') {
      state.boards++
      const far = { id: 'b2', name: '비서', server: { name: 'windows', on: 'windows' } }
      const near = { id: 'b1', name: '팀장' }
      return state.off ? { bots: [near], unreachable: [{ name: 'windows' }] } : { bots: [near, far] }
    }
    if (line.startsWith('agent list')) return { agents: [] }
    if (line.startsWith('bot item list')) {
      if (!line.includes('--status done')) return { items: [] }
      return { items: away ? [item(3, NOW - 40 * MIN, '비서')] : [item(1, NOW - 20 * MIN, '팀장'), item(2, NOW - 2 * DAY, '팀장')] }
    }
    const number = Number(args[3])
    const closedAt = number === 2 ? NOW - 2 * DAY : number === 3 ? NOW - 40 * MIN : NOW - 20 * MIN
    return {
      events: [
        { id: 'e1', kind: 'made', at: closedAt - 30 * MIN, data: { status: 'in_progress', title: '제목' } },
        { id: 'e2', kind: 'status', at: closedAt, data: { from: 'in_progress', to: 'done' } }
      ]
    }
  }
  // Orca를 다시 켜면 worker가 기억하던 것이 모두 사라진다.
  const start = () => {
    const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
    const readBoard = createBoardReader(run, known)
    return { readBoard, ...createFinder(readBoard, known, () => state.now) }
  }
  return { state, start }
}

test('단계 기록이 없는 작업, 이번 주의 오래된 작업, 다른 컴퓨터의 작업도 끝난 때로 계산한다', async () => {
  const { start } = setup()
  const { readBoard, check, find } = start()
  const { done } = await readBoard(NOW)
  assert.deepEqual(done.map(({ id }) => id), ['u1', 'u3', 'u2'])
  for (const row of done) {
    await check(row.id)
    const { task, item, events, on } = await find(row.id)
    const detail = buildDetail(task, null, events, [], row.closedAt, item.closedAt)
    assert.equal(detail.closedAt, row.closedAt)
    assert.equal(detail.readAt, row.closedAt)
    assert.equal(detail.task.minutes, 30) // 지금이 아니라 끝난 때까지
    assert.equal(detail.task.minutes, row.minutes)
    assert.deepEqual(detail.task.steps, [])
    assert.deepEqual(on, row.id === 'u3' ? ['--environment', 'windows'] : [])
  }
})

test('Orca를 다시 켠 뒤에는 현황을 한 번 읽고 연다', async () => {
  const { state, start } = setup()
  const { check, find } = start()
  await check('u2')
  assert.equal((await find('u2')).task.title, '작업 2')
  assert.equal(state.boards, 1)
  // 다시 켜지며 되살아난 탭은 누르지 않고 바로 읽는다.
  assert.equal((await start().find('u3')).task.title, '작업 3')
})

test('열 수 없는 작업은 까닭을 알린다', async () => {
  const { state, start } = setup()
  const { readBoard, check, find } = start()
  await readBoard(NOW)
  state.off = true
  state.now += MIN
  const board = await readBoard(state.now)
  assert.ok(board.done.some(({ id }) => id === 'u3'))
  await assert.rejects(check('u3'), /windows 연결이 끊겨/)
  await assert.rejects(find('u3'), /windows 연결이 끊겨/)
  await assert.rejects(check('u9'), /찾지 못했습니다/)
  state.off = false
  await readBoard(state.now)
  await check('u3')
})
