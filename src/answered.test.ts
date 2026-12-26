// 「답했음」 표시(0.9.6). 저장소는 메모리의 가짜로 대신한다
import { assert, test } from 'orca/testing'
import { ANSWERED_KEY, applyMarks, createAnswered, parseMarks } from './answered'
import type { Board, OpenTask } from './protocol'

function task(id: string, status: OpenTask['status'], askKey: string | null): OpenTask {
  return {
    id,
    title: id,
    status,
    labels: { bot: '팀장', botId: 'b1', projects: [] },
    steps: [],
    eta: { kind: 'unknown' },
    lateMinutes: null,
    minutes: null,
    waitsOn: null,
    question: null,
    askedAt: null,
    answeredAt: null,
    answerAt: null,
    askKey,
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
    rep: null
  } as OpenTask
}

function board(open: OpenTask[], done: string[] = []): Board {
  return {
    readAt: 0,
    open,
    waitingChats: [],
    workingChats: [],
    chatsUnread: [],
    done: done.map((id) => ({ id, number: 1, replyBlocked: null, title: id, labels: { bot: '팀장', botId: 'b1', projects: [] }, closedAt: 0, minutes: null })),
    offline: []
  } as Board
}

function memory(initial: unknown = null) {
  const saved = new Map<string, unknown>([[ANSWERED_KEY, initial]])
  return { saved, get: async (key: string) => saved.get(key) ?? null, set: async (key: string, value: unknown) => void saved.set(key, value) }
}

test('열쇠가 같은 답 대기 작업만 내리고, 바뀌거나 풀린 작업의 기록은 지운다', () => {
  const marks = { same: 's1 c1', again: 's1 c1', freed: 's1 c1', closed: 's1 c1', unseen: 's1 c1' }
  const result = applyMarks(
    board([task('same', 'needs_you', 's1 c1'), task('again', 'needs_you', 's2 c1'), task('freed', 'in_progress', null), task('other', 'needs_you', 's9 ')], ['closed']),
    marks
  )
  const answered = Object.fromEntries(result.board.open.map((t) => [t.id, t.answered]))
  assert.deepEqual(answered, { same: true, again: false, freed: false, other: false })
  // 이번에 읽지 못한 작업(unseen)의 기록은 남긴다
  assert.deepEqual(result.marks, { same: 's1 c1', unseen: 's1 c1' })
  assert.equal(result.changed, true)
  assert.equal(applyMarks(board([task('same', 'needs_you', 's1 c1')]), { same: 's1 c1' }).changed, false)
})

test('저장한 값은 모양이 맞는 것만 읽는다', () => {
  assert.deepEqual(parseMarks(null), {})
  assert.deepEqual(parseMarks(['x']), {})
  assert.deepEqual(parseMarks({ a: 's1 ', b: 3, c: '' }), { a: 's1 ' })
})

test('단추로 내리고, 새 질문이 오면 다시 올리고, 표시를 풀 수 있다', async () => {
  const storage = memory()
  const answered = createAnswered(storage)
  await answered.set('u1', true, 's1 c1')
  let shown = await answered.apply(board([task('u1', 'needs_you', 's1 c1')]))
  assert.equal(shown.open[0].answered, true)

  // 표시 풀기
  await answered.set('u1', false, 's1 c1')
  shown = await answered.apply(board([task('u1', 'needs_you', 's1 c1')]))
  assert.equal(shown.open[0].answered, false)

  // 다시 내린 뒤 봇이 새 질문을 걸면 다시 올라오고 기록은 지워진다
  await answered.set('u1', true, 's1 c1')
  shown = await answered.apply(board([task('u1', 'needs_you', 's2 c2')]))
  assert.equal(shown.open[0].answered, false)
  assert.deepEqual(storage.saved.get(ANSWERED_KEY), {})

  // 답을 기다리는 일이 아니면 달지 않는다
  await assert.rejects(answered.set('u2', true, null), /답을 기다리는 일이 아닙니다/)
})

test('항목이 needs_you를 벗어나면 기록을 지운다', async () => {
  const storage = memory({ u1: 's1 c1' })
  const shown = await createAnswered(storage).apply(board([task('u1', 'in_progress', null)]))
  assert.equal(shown.open[0].answered, false)
  assert.deepEqual(storage.saved.get(ANSWERED_KEY), {})
})

test('저장소를 읽지 못하면 표시를 덮어쓰지 않고, 마지막으로 읽은 표시를 화면에 그대로 입힌다', async () => {
  const storage = memory({ a: 's1 c1', b: 's2 c2' })
  let broken = false
  const answered = createAnswered({
    get: async (key) => {
      if (broken) throw new Error('읽기 실패')
      return storage.get(key)
    },
    set: storage.set
  })
  await answered.apply(board([task('a', 'needs_you', 's1 c1')]))
  broken = true
  await assert.rejects(() => answered.set('c', true, 's3 c3'), /읽지 못해 바꾸지 않았습니다/)
  // b가 풀렸어도 읽지 못한 동안에는 저장하지 않는다
  const shown = await answered.apply(board([task('a', 'needs_you', 's1 c1'), task('b', 'in_progress', null)]))
  assert.equal(shown.open[0].answered, true)
  assert.deepEqual(storage.saved.get(ANSWERED_KEY), { a: 's1 c1', b: 's2 c2' })
})
