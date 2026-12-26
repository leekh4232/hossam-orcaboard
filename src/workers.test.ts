import { assert, test } from 'orca/testing'
import { workerPages } from './workers'

type Answer = Record<string, unknown> | Error

/** 명령 한 줄마다 정해 둔 답을 준다. 답이 없는 명령이면 던진다 */
function fake(answers: Record<string, Answer>) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    const line = args.slice(1).join(' ')
    calls.push(line)
    const answer = answers[line] ?? new Error(`답이 없는 명령: ${line}`)
    if (answer instanceof Error) throw answer
    return answer
  }
  return { run, calls }
}

async function idsOf(run: (args: string[]) => Promise<unknown>, on?: string[]) {
  const ids: string[] = []
  for await (const workers of workerPages<{ dispatchId: string }>(run, on)) ids.push(...workers.map((w) => w.dispatchId))
  return ids
}

const workers = (...ids: string[]) => ids.map((dispatchId) => ({ dispatchId }))
const bound = { run: 'r1', source: 'bound' }

test('범위를 알리지 않는 옛 Orca와 범위가 전체인 Orca에서는 한 목록만 끝까지 읽는다', async () => {
  for (const scope of [undefined, { source: 'all' }]) {
    const { run, calls } = fake({
      'worker-list': { workers: workers('a'), nextCursor: 'p2', scope },
      'worker-list --cursor p2': { workers: workers('b'), nextCursor: null, scope }
    })
    assert.deepEqual(await idsOf(run), ['a', 'b'])
    assert.equal(calls.length, 2)
  }
})

test('한 Run으로 좁혀진 목록이면 그 컴퓨터의 모든 Run을 끝까지 읽어 모은다', async () => {
  const on = '--environment windows'
  const { run } = fake({
    [`worker-list ${on}`]: { workers: workers('a'), scope: bound },
    [`run-list --limit 100 ${on}`]: { runs: [{ id: 'r1' }, { id: 'r2' }], nextCursor: 'n' },
    [`run-list --limit 100 --cursor n ${on}`]: { runs: [{ id: 'run_legacy_local' }], nextCursor: null },
    [`worker-list --run r1 ${on}`]: { workers: workers('a') },
    [`worker-list --run r2 ${on}`]: { workers: workers('b'), nextCursor: 'p2' },
    [`worker-list --run r2 --cursor p2 ${on}`]: { workers: workers('c') },
    [`worker-list --run run_legacy_local ${on}`]: { workers: workers('d') }
  })
  assert.deepEqual(await idsOf(run, on.split(' ')), ['a', 'b', 'c', 'd'])
})

test('전체를 읽다가 중간에 좁혀지면 이미 준 워커를 다시 주지 않는다', async () => {
  const { run } = fake({
    'worker-list': { workers: workers('a'), nextCursor: 'p2', scope: { source: 'all' } },
    'worker-list --cursor p2': { workers: [], scope: bound },
    'run-list --limit 100': { runs: [{ id: 'r1' }] },
    'worker-list --run r1': { workers: workers('a', 'b') }
  })
  assert.deepEqual(await idsOf(run), ['a', 'b'])
})

test('끝까지 읽지 못하면 일부를 전체로 주지 않고 던진다', async () => {
  const narrowed = { 'worker-list': { workers: [], scope: bound } }
  await assert.rejects(idsOf(fake({ ...narrowed, 'run-list --limit 100': new Error('거절됨') }).run), /거절됨/)
  const runs = { 'run-list --limit 100': { runs: [{ id: 'r1' }, { id: 'r2' }] }, 'worker-list --run r1': { workers: workers('a') } }
  await assert.rejects(idsOf(fake({ ...narrowed, ...runs, 'worker-list --run r2': new Error('거절됨') }).run), /거절됨/)
  const stuck = { workers: workers('a'), nextCursor: 'p' }
  await assert.rejects(idsOf(fake({ 'worker-list': stuck, 'worker-list --cursor p': stuck }).run), /끝까지 읽지 못했습니다/)
})
