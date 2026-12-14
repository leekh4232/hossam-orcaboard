import { assert, test } from 'orca/testing'
import { createComeback } from './comeback'

const START = 1_000_000
const FOLDER = '/Users/me/.orca/hossam-work-board'
const CARD = { botId: 'b1', item: 7 }
const CHAT = { botId: 'b1', chatId: 'c1' }
type World = { status: string; events: unknown[]; chat: string | null; at: string; broken: boolean; lost: boolean; stuck: boolean }

const answer = (at: number, kind = 'owner') => ({
  id: `e${at}`,
  kind: 'commented',
  at,
  actor: { kind },
  data: { text: '네', answers: 'e1' }
})

/** 기다리는 대신 시계를 돌린다. script는 지난 초를 받아 세상을 바꾼다 */
function setup(script: (seconds: number, world: World, comeback: ReturnType<typeof createComeback>) => void) {
  const world: World = { status: 'needs_you', events: [], chat: 'blocked', at: 'b1', broken: false, lost: false, stuck: false }
  const calls: string[] = []
  const opened: number[] = []
  let now = START
  let awake = 0
  const comeback = createComeback({
    run: async (args) => {
      calls.push(args.join(' '))
      if (world.broken) throw new Error('timeout')
      if (args[0] === 'agent') {
        return { agents: world.chat ? [{ orcaSessionId: 'c1', state: world.chat }] : [] }
      }
      if (args[0] === 'worktree') {
        if (world.lost) throw new Error('timeout')
        return { worktrees: [{ worktreeId: 'r::/b', path: '/b', isActive: true, botHome: true, bot: world.at }] }
      }
      if (args[1] === 'list') return { bots: [{ id: 'b1', name: 'b1' }, { id: 'b2', name: 'b2' }] }
      return { item: { status: world.status }, events: world.events }
    },
    tabFolder: FOLDER,
    openBoard: async () => {
      if (world.stuck) throw new Error('열지 못함')
      opened.push((now - START) / 1000)
    },
    stayAwake: async () => void awake++,
    now: () => now,
    wait: async (ms) => {
      now += ms
      script((now - START) / 1000, world, comeback)
    }
  })
  return { comeback, calls, opened, awake: () => awake, jump: (ms: number) => (now += ms) }
}

test('카드에 답하면 몇 초 안에 한 번만 작업 현황으로 돌아온다', async () => {
  const { comeback, opened, calls } = setup((seconds, world) => {
    if (seconds < 30 || world.events.length) return
    world.events = [answer(START + 29_000)]
    world.status = 'in_progress'
  })
  await comeback.watch(CARD, 'p1')
  assert.deepEqual(opened, [30])
  assert.ok(calls.every((call) => /^(bot item show 7|worktree ps|bot list)$/.test(call)))
})

test('물은 것이 남아 있으면 마지막 답까지 기다린다', async () => {
  const { comeback, opened } = setup((seconds, world) => {
    if (seconds === 30) world.events = [answer(START + 29_000)]
    if (seconds === 60) {
      world.events = [...world.events, answer(START + 59_000)]
      world.status = 'in_progress'
    }
  })
  await comeback.watch(CARD, 'p1')
  assert.deepEqual(opened, [60])
})

test('카드에 답한 것이 아니면 돌아오지 않고 그만둔다', async () => {
  for (const events of [[], [answer(START - 1)], [answer(START + 8_000, 'bot')]]) {
    const { comeback, opened, calls } = setup((seconds, world) => {
      if (seconds !== 9) return
      world.events = events
      world.status = 'in_progress'
    })
    await comeback.watch(CARD, 'p1')
    assert.deepEqual(opened, [])
    assert.equal(calls.filter((call) => call.startsWith('bot item')).length, 3)
  }
})

test('다른 곳으로 갔으면 나중에 답해도 화면을 바꾸지 않는다', async () => {
  const left = setup((seconds, world) => {
    if (seconds === 6) world.at = 'b2'
    if (seconds === 60) Object.assign(world, { at: 'b1', status: 'in_progress', events: [answer(START + 59_000)] })
  })
  await left.comeback.watch(CARD, 'p1')
  assert.deepEqual(left.opened, [])
  // 답하자마자 옮겨 간 때도 같다.
  const answered = setup((seconds, world) => {
    if (seconds === 6) Object.assign(world, { at: 'b2', status: 'in_progress', events: [answer(START + 5_000)] })
  })
  await answered.comeback.watch(CARD, 'p1')
  assert.deepEqual(answered.opened, [])
})

const replied = (world: World, at: number) =>
  Object.assign(world, { status: 'in_progress', events: [answer(at)] })

test('그 봇 화면에 머무는 동안에는 몇 시간 뒤에 답해도 돌아온다', async () => {
  const answered = 5 * 3600 + 1
  const { comeback, opened, awake, calls } = setup((seconds, world) => {
    if (seconds >= answered) replied(world, START + answered * 1000)
  })
  await comeback.watch(CARD, 'p1')
  assert.equal(opened.length, 1)
  assert.ok(opened[0] - answered <= 6)
  // Orca는 5분 동안 요청이 없으면 worker를 멈춘다.
  assert.ok(answered / awake() < 60)
  // 10분이 지나면 읽는 간격을 늘린다.
  const reads = calls.filter((call) => call.startsWith('bot item')).length
  assert.ok(reads < answered / 5.5)
  const left = setup((seconds, world) => {
    if (seconds > 7200) world.at = 'b2'
    if (seconds > 7300) throw new Error('그만두지 않음')
  })
  await left.comeback.watch(CARD, 'p1')
  assert.deepEqual(left.opened, [])
})

test('잠들었다 깨어난 뒤에 답하면 돌아오고, 잠들기 전의 답에는 뒤늦게 돌아오지 않는다', async () => {
  const HOUR = 3_600_000
  const sleeper = (target: typeof CARD | typeof CHAT, after: (seconds: number, world: World) => void) => {
    const made = setup((seconds, world) => {
      if (seconds === 3) made.jump(HOUR)
      else if (seconds > 3600) after(seconds - 3600, world)
    })
    return made.comeback.watch(target, 'p1').then(() => made.opened.length)
  }
  assert.equal(
    await sleeper(CARD, (seconds, world) => {
      if (seconds >= 60) replied(world, START + HOUR + 59_000)
    }),
    1
  )
  assert.equal(await sleeper(CARD, (_seconds, world) => replied(world, START + 3_500)), 0)
  assert.equal(
    await sleeper(CHAT, (seconds, world) => {
      if (seconds >= 60) world.chat = 'working'
    }),
    1
  )
  // 첫 읽기도 깨어난 뒤라 언제 풀렸는지 알 수 없다.
  const before = setup((seconds, world) => {
    if (seconds === 6) before.jump(HOUR)
    if (seconds >= 6) world.chat = 'working'
  })
  await before.comeback.watch(CHAT, 'p1')
  assert.deepEqual(before.opened, [])
})

test('읽기나 화면 바꾸기가 잠깐 실패해도 이어서 돌아온다', async () => {
  const reading = setup((seconds, world) => {
    world.broken = seconds < 900
    if (seconds >= 900) replied(world, START + 890_000)
  })
  await reading.comeback.watch(CARD, 'p1')
  assert.equal(reading.opened.length, 1)
  // 답한 직후 보던 곳을 읽지 못한 때
  const place = setup((seconds, world) => {
    world.lost = seconds < 15
    if (seconds >= 9) replied(world, START + 8_000)
  })
  await place.comeback.watch(CARD, 'p1')
  assert.deepEqual(place.opened, [15])
  const opening = setup((seconds, world) => {
    world.stuck = seconds < 15
    if (seconds >= 9) replied(world, START + 8_000)
  })
  await opening.comeback.watch(CARD, 'p1')
  assert.deepEqual(opening.opened, [15])
})

test('답한 지 30초가 넘도록 돌아오지 못하면 그만둔다', async () => {
  const late = setup((seconds, world) => {
    world.broken = seconds < 60
    if (seconds === 60) replied(world, START + 29_000)
  })
  await late.comeback.watch(CARD, 'p1')
  assert.deepEqual(late.opened, [])
  const stuck = setup((seconds, world) => {
    world.stuck = true
    if (seconds >= 9) replied(world, START + 8_000)
  })
  await assert.rejects(stuck.comeback.watch(CARD, 'p1'), /열지 못함/)
  assert.deepEqual(stuck.opened, [])
})

test('작업 현황으로 이미 돌아왔거나 다른 카드를 열면 앞의 것은 그만둔다', async () => {
  const done = (world: World, seconds: number) =>
    Object.assign(world, { status: 'in_progress', events: [answer(START + seconds * 1000)] })
  const returned = setup((seconds, world, comeback) => {
    if (seconds === 9) comeback.boardSeen('p2')
    if (seconds === 12) done(world, 11)
  })
  await returned.comeback.watch(CARD, 'p1')
  assert.deepEqual(returned.opened, [])
  // 카드를 열 때 닫히는 패널이나 화면을 옮기며 잠깐 열린 패널이 읽은 것은 돌아온 것이 아니다.
  const passing = setup((seconds, world, comeback) => {
    if (seconds === 3) comeback.boardSeen('p2')
    if (seconds === 9) comeback.boardSeen('p1')
    if (seconds === 12) done(world, 11)
  })
  await passing.comeback.watch(CARD, 'p1')
  assert.deepEqual(passing.opened, [12])
  let second: Promise<void> | null = null
  const other = setup((seconds, world, comeback) => {
    if (seconds === 6) second ??= comeback.watch({ botId: 'b1', item: 8 }, 'p2')
    if (seconds >= 12) done(world, 12)
  })
  await other.comeback.watch(CARD, 'p1')
  await second
  assert.equal(other.opened.length, 1)
  assert.ok(other.calls.includes('bot item show 8'))
})

test('대화는 기다림이 두 번 이어 풀린 것을 보고 돌아온다', async () => {
  const { comeback, opened } = setup((seconds, world) => {
    // 12초의 working은 이어진 다음 승인 앞의 짧은 틈이다.
    world.chat = seconds === 12 || seconds >= 30 ? 'working' : seconds < 20 ? 'blocked' : 'waiting'
  })
  await comeback.watch(CHAT, 'p1')
  assert.deepEqual(opened, [33])
  const closed = setup((_seconds, world) => {
    world.chat = null
  })
  await closed.comeback.watch(CHAT, 'p1')
  assert.deepEqual(closed.opened, [])
})
