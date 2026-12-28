// 「완료로 종료」·「취소로 종료」(0.9.11). CLI는 가짜로 대신해 실제 워커나 항목을 건드리지 않는다
import { assert, test } from 'orca/testing'
import { OrcaTimeout } from './cli'
import { replyText, type Replying } from './reply'
import type { Board, OpenTask } from './protocol'
import { applyStopAsked, closeCommand, STOP_REASON, stopTask, stopText } from './stop'

const BOT = '11111111-2222-3333-4444-555555555555'
const CHAT = '22222222-3333-4444-8555-666666666666'
const OTHER = '33333333-4444-5555-8666-777777777777'

const replying = (): Replying =>
  new Map([
    ['t1', { number: 100, botId: BOT, chatId: CHAT, computer: null, on: null, dispatches: ['c1', 'c0'] }],
    ['t2', { number: 2, botId: BOT, chatId: CHAT, computer: null, on: null, dispatches: [] }],
    ['r7', { number: 7, botId: BOT, chatId: CHAT, computer: '윈도우', on: 'windows', dispatches: ['c7'] }],
    ['done', { number: 9, botId: BOT, chatId: CHAT, computer: null, on: null }],
    ['chat:c1', { number: null, botId: BOT, chatId: CHAT, computer: null, on: null }],
    ['chat:w', { number: null, botId: BOT, chatId: CHAT, computer: null, on: null, chatWork: true }],
    ['chat:r', { number: null, botId: BOT, chatId: CHAT, computer: '윈도우', on: 'windows', chatWork: true }],
    ['worker:a1', { number: null, botId: BOT, chatId: CHAT, computer: null, on: null, chatWork: true, worker: { id: 'a1', title: '일' } }],
    ['nobot', { number: 5, botId: null, chatId: null, computer: null, on: null, dispatches: ['c5'] }]
  ])

/**
 * 대화 작업(0.9.12)용 dispatch-show 답. 열쇠는 task id. a1·a2는 이 대화가 맡긴 워커, b1은 다른 대화, i1은 이 대화가 항목에 이어 맡긴 워커,
 * s1은 task의 지금 dispatch가 살아 있는 워커와 다름
 */
const SHOWN: Record<string, { id: string; creator_orca_session_id: string | null; origin_ref: string | null }> = {
  ta1: { id: 'a1', creator_orca_session_id: CHAT.toUpperCase(), origin_ref: null },
  ta2: { id: 'a2', creator_orca_session_id: CHAT, origin_ref: null },
  tb1: { id: 'b1', creator_orca_session_id: OTHER, origin_ref: null },
  ti1: { id: 'i1', creator_orca_session_id: CHAT, origin_ref: 'bot-item:44444444-5555-6666-8777-888888888888' },
  ts1: { id: 's0', creator_orca_session_id: CHAT, origin_ref: null }
}

/** live: 살아 있는 워커(dispatch id, 대화 작업이면 task id도). failStop: 멈추지 못할 워커. fail: 실패시킬 명령 앞 두 낱말 */
function fake({ live = ['c1', 'x9', 'c7'] as (string | [string, string | null])[], failStop = [] as string[], fail = '' } = {}) {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    const head = args.slice(0, 2).join(' ')
    if (fail && head === fail) throw new Error('거절됨')
    if (head === 'orchestration worker-list') {
      // 두 쪽으로 나눠 이어 읽는지도 본다
      const rows = live.map((row) => (typeof row === 'string' ? { dispatchId: row, taskId: null } : { dispatchId: row[0], taskId: row[1] }))
      const workers = [...rows.map((row) => ({ ...row, liveness: 'live' })), { dispatchId: 'c0', taskId: 'ta1', liveness: 'exited' }]
      return args.includes('--cursor') ? { workers: workers.slice(1), nextCursor: null } : { workers: workers.slice(0, 1), nextCursor: 'p2' }
    }
    if (head === 'orchestration dispatch-show') return { dispatch: SHOWN[args[3]] ?? null }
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
  assert.ok(text.includes('「취소」로 종료') && text.includes('사용자가 직접 내린 지시로 처리하세요'))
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
  assert.equal(sent?.[3], replyText(100, stopText('done', 100, 1)))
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

test('답을 기다리는 대화 카드, 끝낸 작업, 봇을 모르는 작업, 모르는 id나 방법은 아무것도 부르지 않고 거절한다', async () => {
  const { run, calls } = fake()
  await assert.rejects(stopTask(run, replying(), 'chat:c1', 'done'), /종료할 수 있는 작업이 아닙니다/)
  await assert.rejects(stopTask(run, replying(), 'done', 'done'), /종료할 수 있는 작업이 아닙니다/)
  await assert.rejects(stopTask(run, replying(), 'zz', 'done'), /종료할 수 있는 작업이 아닙니다/)
  await assert.rejects(stopTask(run, replying(), 'nobot', 'done'), /봇을 몰라/)
  await assert.rejects(stopTask(run, replying(), 't1', 'remove'), /종료 방법을 알 수 없습니다/)
  assert.equal(calls.length, 0)
})

// 0.9.12 대화 작업 카드
const CHAT_LIVE: [string, string | null][] = [
  ['a1', 'ta1'],
  ['a2', 'ta2'],
  ['b1', 'tb1'],
  ['i1', 'ti1'],
  ['s1', 'ts1'],
  ['n1', null],
  ['u1', 'tu1']
]

test('대화 작업의 글은 항목 닫기 명령 없이 종료와 남길 것만 알린다', () => {
  const text = stopText('done', null, 2)
  assert.ok(text.includes('이 대화 작업을 「완료」로 종료'))
  assert.ok(text.includes('이 대화가 맡긴 워커 2개는 작업보드가 멈췄습니다'))
  assert.ok(text.includes('워커를 다시 시작하지 말고, 시험·검증·남은 단계도 더 진행하지 마세요'))
  assert.ok(text.includes('작업공간과 브랜치는 지우지 말고'))
  assert.ok(text.includes('커밋하지 않은 변경도 그대로'))
  assert.ok(text.includes('사용자에게는 한두 줄로만'))
  assert.ok(!text.includes('bot item'))
  assert.ok(!text.includes('닫으세요'))
  assert.ok(stopText('canceled', null, 0).includes('「취소」로 종료'))
  assert.ok(!stopText('canceled', null, 0).includes('워커 0개'))
})

test('대화 작업은 그 대화가 맡긴 살아 있는 워커만 멈춘 뒤 머리말 없이 그 대화에 보낸다', async () => {
  const { run, calls } = fake({ live: CHAT_LIVE })
  assert.deepEqual(await stopTask(run, replying(), 'chat:w', 'canceled'), { stopped: 2, queued: false })
  // 다른 대화(b1), 항목에 이어진 워커(i1), 지금 dispatch가 다른 워커(s1), task를 모르는 워커(n1), 맡긴 곳을 모르는 워커(u1)는 멈추지 않는다
  const stopped = calls.filter((call) => call[1] === 'worker-stop').map((call) => call[3])
  assert.deepEqual(stopped.sort(), ['a1', 'a2'])
  // task를 모르는 워커는 묻지도 않는다
  assert.deepEqual(calls.filter((call) => call[1] === 'dispatch-show').map((call) => call[3]).sort(), ['ta1', 'ta2', 'tb1', 'ti1', 'ts1', 'tu1'])
  const order = names(calls)
  assert.ok(order.lastIndexOf('orchestration worker-stop') < order.indexOf('agent send'))
  const sent = calls.find((call) => call[1] === 'send')
  assert.equal(sent?.[2], `orca_session_id:${CHAT}`)
  assert.equal(sent?.[3], stopText('canceled', null, 2))
  assert.ok(!calls.some((call) => call[0] === 'bot' && call[1] === 'item'))
})

test('대화 작업에 맡긴 워커가 없으면 아무것도 멈추지 않고 글만 보낸다', async () => {
  const { run, calls } = fake({ live: [['b1', 'tb1']] })
  assert.deepEqual(await stopTask(run, replying(), 'chat:w', 'done'), { stopped: 0, queued: false })
  assert.ok(!calls.some((call) => call[1] === 'worker-stop'))
  assert.equal(calls.find((call) => call[1] === 'send')?.[3], stopText('done', null, 0))
})

test('대화 작업의 워커 연결을 하나라도 읽지 못하면 아무것도 하지 않는다', async () => {
  const { run, calls } = fake({ live: CHAT_LIVE, fail: 'orchestration dispatch-show' })
  await assert.rejects(stopTask(run, replying(), 'chat:w', 'done'), /워커 목록을 읽지 못해 아무것도 하지 않았습니다/)
  assert.ok(!calls.some((call) => call[1] === 'worker-stop' || call[0] === 'agent'))
})

test('대화 작업도 워커를 하나라도 멈추지 못하면 보내지 않는다', async () => {
  const { run, calls } = fake({ live: CHAT_LIVE, failStop: ['a2'] })
  await assert.rejects(stopTask(run, replying(), 'chat:w', 'done'), /워커 2개 가운데 1개를 멈췄고 1개는 멈추지 못했습니다\. 봇에게 종료 요청은 보내지 않았습니다/)
  assert.ok(!calls.some((call) => call[0] === 'agent'))
})

test('다른 컴퓨터 봇의 대화 작업은 모든 명령을 그 컴퓨터(--environment)에서 한다', async () => {
  const { run, calls } = fake({ live: CHAT_LIVE })
  assert.deepEqual(await stopTask(run, replying(), 'chat:r', 'done'), { stopped: 2, queued: false })
  for (const call of calls) assert.deepEqual(call.slice(-2), ['--environment', 'windows'])
})

test('「종료 요청함」은 아직 열린 카드(실행 항목 포함)에만 입히고 닫힌 작업의 기록은 지운다', () => {
  const task = (id: string, members: OpenTask['members'] = []) => ({ id, members }) as unknown as OpenTask
  const board = { open: [task('a', [{ task: task('m'), closedAt: null }]), task('b')], workingChats: [], done: [], offline: [], chatsUnread: [] } as unknown as Board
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

test('「종료 요청함」은 아직 일하는 대화 작업 카드에도 입히고, 남은 작업에서 빠진 대화의 기록은 지운다', () => {
  const chat = (id: string) => ({ id }) as unknown as Board['workingChats'][number]
  const board = { open: [], workingChats: [chat('chat:a'), chat('chat:b')], done: [], offline: [], chatsUnread: [] } as unknown as Board
  const asked = new Map([
    ['chat:a', 'canceled' as const],
    ['chat:gone', 'done' as const]
  ])
  const out = applyStopAsked(board, asked)
  assert.equal(out.workingChats[0].stopAsked, 'canceled')
  assert.equal(out.workingChats[1].stopAsked, undefined)
  // 워커를 묶는 부모로만 보이는 대화도 일하는 동안 표시가 남는다
  const kept = new Map([['chat:p', 'done' as const], ['chat:q', 'done' as const]])
  const parents = [{ id: 'chat:p', chatWork: true }, { id: 'chat:q', chatWork: false }] as unknown as Board['parentChats']
  assert.deepEqual(applyStopAsked({ ...board, workingChats: [], parentChats: parents }, kept).parentChats?.map((one) => one.stopAsked), ['done', undefined])
  assert.deepEqual([...kept.keys()], ['chat:p'])
  assert.deepEqual([...asked.keys()], ['chat:a'])
})

test('읽지 못한 컴퓨터가 있으면 「종료 요청함」을 지우지 않고, 다시 읽었을 때 정리한다', () => {
  const board = (offline: Board['offline'], chatsUnread: string[] = []) => ({ open: [], workingChats: [], done: [], offline, chatsUnread }) as unknown as Board
  const asked = new Map([['r7', 'done' as const]])
  applyStopAsked(board([{ name: '윈도우', doneReadAt: null }]), asked)
  applyStopAsked(board([], ['윈도우']), asked)
  assert.deepEqual([...asked.keys()], ['r7'])
  applyStopAsked(board([]), asked)
  assert.equal(asked.size, 0)
})

test('종료 요청이 시간을 넘기면 보내지 못했다고 단정하지 않는다', async () => {
  const slow = (head: string) => {
    const { run } = fake()
    return (args: string[]) => (args.slice(0, 2).join(' ') === head ? Promise.reject(new OrcaTimeout()) : run(args))
  }
  await assert.rejects(() => stopTask(slow('agent send'), replying(), 't1', 'done'), /워커 1개를 멈췄습니다\. 봇에게 종료 요청을 보냈는지 확인하지 못했습니다/)
  await assert.rejects(() => stopTask(slow('orchestration worker-stop'), replying(), 't1', 'done'), /1개는 멈췄는지 확인하지 못했습니다/)
})

test('워커 카드는 그 워커 하나만 멈추고, 맡긴 대화에 어느 워커인지와 다른 일은 이어서 할 것을 알린다(0.9.52)', async () => {
  const { run, calls } = fake({ live: CHAT_LIVE })
  assert.deepEqual(await stopTask(run, replying(), 'worker:a1', 'done'), { stopped: 1, queued: false })
  assert.deepEqual(calls.filter((call) => call[1] === 'worker-stop').map((call) => call[3]), ['a1'])
  const sent = calls.find((call) => call[1] === 'send')
  assert.equal(sent?.[2], `orca_session_id:${CHAT}`)
  assert.equal(sent?.[3], `[워커 「일」(a1)에 이어서] ${stopText('done', null, 1, true)}`)
  assert.ok(sent?.[3].includes('다른 워커는 멈추지 말고'))
  // 그사이 끝난 워커면 다른 워커를 멈추거나 글을 보내지 않는다
  const ended = fake({ live: [['a2', 'ta2']] })
  await assert.rejects(stopTask(ended.run, replying(), 'worker:a1', 'done'), /이미 끝났거나 멈춰/)
  assert.deepEqual(names(ended.calls), ['orchestration worker-list', 'orchestration worker-list'])
})
