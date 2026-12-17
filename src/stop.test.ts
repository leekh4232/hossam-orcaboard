// 「완료로 종료」·「취소로 종료」(0.9.11). CLI는 가짜로 대신해 실제 워커나 항목을 건드리지 않는다
import { assert, test } from 'orca/testing'
import type { Replying } from './reply'
import type { Board, OpenTask } from './protocol'
import { applyStopAsked, closeCommand, STOP_REASON, stopTask, stopText } from './stop'

const BOT = '11111111-2222-3333-4444-555555555555'
const CHAT = '22222222-3333-4444-8555-666666666666'

const replying = (): Replying =>
  new Map([
    ['t1', { number: 100, botId: BOT, chatId: CHAT, computer: null, on: null, dispatches: ['c1', 'c0'] }],
    ['t2', { number: 2, botId: BOT, chatId: CHAT, computer: null, on: null, dispatches: [] }],
    ['r7', { number: 7, botId: BOT, chatId: CHAT, computer: '윈도우', on: 'windows', dispatches: ['c7'] }],
    ['done', { number: 9, botId: BOT, chatId: CHAT, computer: null, on: null }],
    ['chat:c1', { number: null, botId: BOT, chatId: CHAT, computer: null, on: null }],
    ['nobot', { number: 5, botId: null, chatId: null, computer: null, on: null, dispatches: ['c5'] }]
  ])

/** live: 살아 있는 워커. failStop: 멈추지 못할 워커. fail: 실패시킬 명령 앞 두 낱말 */
function fake({ live = ['c1', 'x9', 'c7'], failStop = [] as string[], fail = '' } = {}) {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    const head = args.slice(0, 2).join(' ')
    if (fail && head === fail) throw new Error('거절됨')
    if (head === 'orchestration worker-list') {
      // 두 쪽으로 나눠 이어 읽는지도 본다
      const workers = [...live.map((dispatchId) => ({ dispatchId, liveness: 'live' })), { dispatchId: 'c0', liveness: 'exited' }]
      return args.includes('--cursor') ? { workers: workers.slice(1), nextCursor: null } : { workers: workers.slice(0, 1), nextCursor: 'p2' }
    }
    if (head === 'orchestration worker-stop') {
      if (failStop.includes(args[3])) throw new Error('stop_unknown')
      return { state: 'stopped' }
    }
    if (head === 'agent list') return { agents: [{ orcaSessionId: CHAT }] }
    if (head === 'agent send') return { status: 'accepted', receipt: { delivery: 'admitted_submitted' } }
    return {}
  }
  return { run, calls }
}

const names = (calls: string[][]) => calls.map((call) => call.slice(0, 2).join(' '))

test('닫기 명령은 bot item done·cancel 도움말의 옵션 모양이다', () => {
  assert.equal(closeCommand('done', 12), `orca bot item done 12 --force --reason "${STOP_REASON}"`)
  assert.equal(closeCommand('canceled', 12), `orca bot item cancel 12 --reason "${STOP_REASON}" --force`)
  const text = stopText('canceled', 12, 2)
  assert.ok(text.includes('「취소」로 종료'))
  assert.ok(text.includes('워커 2개는 작업보드가 멈췄습니다'))
  assert.ok(text.includes('워커를 다시 시작하지 말고'))
  assert.ok(text.includes(closeCommand('canceled', 12)))
  assert.ok(text.includes('작업공간과 브랜치는 지우지 말고'))
  assert.ok(text.includes('한두 줄로만'))
  assert.ok(!stopText('done', 3, 0).includes('워커 0개'))
})

test('그 항목에 연결된 살아 있는 워커만 멈춘 뒤 봇에게 머리말을 붙여 종료 요청을 보낸다', async () => {
  const { run, calls } = fake()
  const result = await stopTask(run, replying(), 't1', 'done')
  assert.deepEqual(result, { stopped: 1, queued: false })
  // 다른 작업의 살아 있는 워커(x9)와 이미 끝난 연결 워커(c0)는 멈추지 않는다
  assert.deepEqual(calls.filter((call) => call[1] === 'worker-stop'), [['orchestration', 'worker-stop', '--dispatch', 'c1']])
  // 순서: 워커 목록 → 멈춤 → 보내기
  const order = names(calls)
  assert.ok(order.lastIndexOf('orchestration worker-stop') < order.indexOf('agent send'))
  const sent = calls.find((call) => call[1] === 'send')
  assert.equal(sent?.[2], `orca_session_id:${CHAT}`)
  assert.equal(sent?.[3], `[항목 #100에 이어서] ${stopText('done', 100, 1)}`)
  // 항목을 직접 닫는 명령은 부르지 않는다(Orca가 플러그인의 항목 쓰기를 거절함)
  assert.ok(!calls.some((call) => call[0] === 'bot' && call[1] === 'item'))
})

test('워커가 없는 항목은 워커 목록을 읽지 않고 봇에게 종료 요청만 보낸다', async () => {
  const { run, calls } = fake()
  assert.deepEqual(await stopTask(run, replying(), 't2', 'canceled'), { stopped: 0, queued: false })
  assert.deepEqual(names(calls), ['agent list', 'agent send'])
})

test('워커를 하나라도 멈추지 못하면 봇에게 보내지 않고 어디까지 했는지 알린다', async () => {
  const replies = replying()
  replies.set('t3', { number: 3, botId: BOT, chatId: CHAT, computer: null, on: null, dispatches: ['c1', 'x9'] })
  const { run, calls } = fake({ failStop: ['x9'] })
  await assert.rejects(stopTask(run, replies, 't3', 'done'), /워커 2개 가운데 1개를 멈췄고 1개는 멈추지 못했습니다\. 봇에게 종료 요청은 보내지 않았습니다/)
  assert.equal(calls.filter((call) => call[1] === 'worker-stop').length, 2)
  assert.ok(!calls.some((call) => call[0] === 'agent'))
})

test('워커 목록을 읽지 못하면 아무것도 하지 않는다', async () => {
  const { run, calls } = fake({ fail: 'orchestration worker-list' })
  await assert.rejects(stopTask(run, replying(), 't1', 'done'), /워커 목록을 읽지 못해 아무것도 하지 않았습니다/)
  assert.deepEqual(names(calls), ['orchestration worker-list'])
})

test('워커를 멈춘 뒤 보내기가 실패하면 멈춘 수와 함께 보내지 못했다고 알린다', async () => {
  const { run } = fake({ fail: 'agent send' })
  await assert.rejects(stopTask(run, replying(), 't1', 'canceled'), /워커 1개를 멈췄지만 봇에게 종료 요청을 보내지 못했습니다/)
})

test('다른 컴퓨터 봇의 작업은 모든 명령을 그 컴퓨터(--environment)에서 한다', async () => {
  const { run, calls } = fake()
  assert.deepEqual(await stopTask(run, replying(), 'r7', 'done'), { stopped: 1, queued: false })
  assert.ok(calls.length > 0)
  for (const call of calls) assert.deepEqual(call.slice(-2), ['--environment', 'windows'])
})

test('대화 카드, 끝낸 작업, 봇을 모르는 작업, 모르는 id나 방법은 아무것도 부르지 않고 거절한다', async () => {
  const { run, calls } = fake()
  await assert.rejects(stopTask(run, replying(), 'chat:c1', 'done'), /종료할 수 있는 작업이 아닙니다/)
  await assert.rejects(stopTask(run, replying(), 'done', 'done'), /종료할 수 있는 작업이 아닙니다/)
  await assert.rejects(stopTask(run, replying(), 'zz', 'done'), /종료할 수 있는 작업이 아닙니다/)
  await assert.rejects(stopTask(run, replying(), 'nobot', 'done'), /봇을 몰라/)
  await assert.rejects(stopTask(run, replying(), 't1', 'remove'), /종료 방법을 알 수 없습니다/)
  assert.equal(calls.length, 0)
})

test('「종료 요청함」은 아직 열린 카드(실행 항목 포함)에만 입히고 닫힌 작업의 기록은 지운다', () => {
  const task = (id: string, members: OpenTask['members'] = []) => ({ id, members }) as unknown as OpenTask
  const board = { open: [task('a', [{ task: task('m'), closedAt: null }]), task('b')], done: [] } as unknown as Board
  const asked = new Map([
    ['a', 'done' as const],
    ['m', 'canceled' as const],
    ['gone', 'done' as const]
  ])
  const out = applyStopAsked(board, asked)
  assert.equal(out.open[0].stopAsked, 'done')
  assert.equal(out.open[0].members[0].task.stopAsked, 'canceled')
  assert.equal(out.open[1].stopAsked, undefined)
  assert.deepEqual([...asked.keys()], ['a', 'm'])
  // 기록이 없으면 받은 보드를 그대로 돌려준다
  assert.equal(applyStopAsked(board, new Map()), board)
})
