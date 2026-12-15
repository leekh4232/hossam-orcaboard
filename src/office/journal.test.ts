import { assert, test } from 'orca/testing'
import { createRun } from './cli'
import { addEntry, emptyJournal, JOURNAL_LIMIT, journalFileName, markUndone, perform, undoActionOf, undoTarget, type Target } from './journal'
import type { JournalEntry } from './protocol'

const TARGET: Target = { repoId: 'r1', name: 'a', path: '/home/me/workspace/a', home: '~/workspace/a', kind: 'git', hidden: true }

function fakeRun() {
  const calls: string[][] = []
  const run = createRun(async (args) => {
    calls.push(args)
    if (args[0] === 'project' && args[1] === 'setups') return { setups: [{ id: 'r1', repoId: 'r1', hostId: 'local' }] }
    if (args[0] === 'repo' && args[1] === 'add') return { repo: { id: 'r2' } }
    return {}
  })
  return { run, calls }
}

const opts = { verified: true, source: 'panel' as const, now: 1000, id: 'j1' }

test('숨김 기록과 되돌리기(숨김 ↔ 해제)', async () => {
  const { run, calls } = fakeRun()
  const entry = await perform(run, 'hide', { ...TARGET, hidden: false }, opts)
  assert.equal(entry.ok, true)
  assert.deepEqual(calls, [['repo', 'hide', '--repo', 'id:r1']])
  assert.deepEqual([entry.before.hidden, entry.after.hidden], [false, true])
  assert.equal(undoActionOf(entry), 'unhide')
})

test('등록 해제는 setup을 찾아 --force로, 검증 표시가 없으면 실패 기록', async () => {
  const { run, calls } = fakeRun()
  const entry = await perform(run, 'unregister', TARGET, opts)
  assert.equal(entry.ok, true)
  assert.deepEqual(calls.at(-1), ['project', 'setup-delete', '--setup', 'r1', '--force'])
  assert.deepEqual(entry.after, { hidden: false, registered: false })

  const refused = await perform(fakeRun().run, 'unregister', TARGET, { ...opts, verified: false })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /0단계 검증/)
})

test('등록 해제 되돌리기: 같은 경로·종류로 다시 등록하고 숨김도 되돌림', async () => {
  const { run } = fakeRun()
  const unregistered = await perform(run, 'unregister', TARGET, opts)
  assert.equal(undoActionOf(unregistered), 'reregister')
  const { run: run2, calls } = fakeRun()
  const back = await perform(run2, 'reregister', undoTarget(unregistered), { ...opts, id: 'j2', source: 'undo', undoOf: 'j1' })
  assert.equal(back.ok, true)
  assert.deepEqual(calls, [
    ['repo', 'add', '--path', '/home/me/workspace/a', '--kind', 'git'],
    ['repo', 'hide', '--repo', 'id:r2']
  ])
  assert.equal(back.target.repoId, 'r2')
  assert.match(back.message, /새 id/)
  assert.ok(typeof undoActionOf(back) !== 'string')
})

test('되돌릴 수 없는 기록과 이미 되돌린 기록', () => {
  const base = { ok: true, undoneBy: null, action: 'hide' } as unknown as JournalEntry
  assert.deepEqual(undoActionOf({ ...base, ok: false }), { refused: '실패한 기록이라 되돌릴 것이 없습니다.' })
  assert.deepEqual(undoActionOf({ ...base, undoneBy: 'x' }), { refused: '이미 되돌린 기록입니다.' })
})

test('기록 저장소는 최근 것이 앞, 500개까지, 되돌림 표시', () => {
  let store = emptyJournal()
  for (let i = 0; i < JOURNAL_LIMIT + 3; i++) store = addEntry(store, { id: `e${i}` } as JournalEntry)
  assert.equal(store.entries.length, JOURNAL_LIMIT)
  assert.equal(store.entries[0].id, `e${JOURNAL_LIMIT + 2}`)
  assert.equal(markUndone(store, 'e502', 'u1').entries[0].undoneBy, 'u1')
  assert.match(journalFileName(Date.UTC(2026, 11, 15, 3)), /^2026-12-15\.jsonl$/)
})
