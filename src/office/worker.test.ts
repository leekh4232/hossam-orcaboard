// 워커를 가짜 Orca 응답으로 돌린다. 실제 orca CLI는 부르지 않는다(타이머도 끔).
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { FolderCandidate, JournalEntry } from './protocol'
import type { OfficeProfile } from './profile'
import type { DataDir } from './datadir'
import { CLI_ANSWERS, fakeOrca, memoryFs, NOW, TEST_PROFILE } from './testdata'
import { activateWith } from './worker'
import { makeBundle, writeBundle } from './backupfs'
import { makeZip, unzip } from './zip'

const SOUL_PATH = '/home/me/.orca/bots/bot-1/SOUL.md'
const SOUL_TEXT = '# 개발팀장\n\n주인 글\n'
const DATA = { dir: '/home/me/.orca/hossam-orcaboard', oldDir: '/home/me/.orca/hossam-office-manager', newDir: '/home/me/.orca/hossam-orcaboard', outcome: 'new' as const, message: '' }

type State = { launches: () => Promise<Map<string, { model: string | null; effort: string | null }> | null>; openItems: () => Promise<Map<string, number> | null> }
const NO_STATE: State = { launches: async () => null, openItems: async () => null }

async function start(candidates: FolderCandidate[] = [], answers: Record<string, unknown> = CLI_ANSWERS, state: State = NO_STATE, profile: OfficeProfile | null = TEST_PROFILE, data: DataDir = DATA, soulText = SOUL_TEXT) {
  const orca = fakeOrca(answers)
  const written: JournalEntry[] = []
  const copied: string[] = []
  const files = new Map<string, string>([
    [SOUL_PATH, soulText],
    ['/home/me/.orca/bots/bot-1/bot.json', '{"id":"b2"}'],
    ['/home/me/.orca/bots/bot-1/MEMORY.md', '# Memory\n- 첫 사실\n']
  ])
  const orgFiles: string[] = []
  const writes: string[] = []
  const backups: string[] = []
  const fs = memoryFs(files)
  const activate = activateWith({
    run: orca.run,
    now: () => NOW,
    home: '/home/me',
    writeJournal: async (entry) => void written.push(entry),
    copy: async (text) => void copied.push(text),
    workspaceRoot: '/home/me/workspace',
    scan: async ({ repos, dismissed }) => candidates.filter((c) => !repos.some((r) => r.path === c.path) && !dismissed.includes(c.path)),
    soul: {
      home: async (botId) => (botId === 'b2' ? '/home/me/.orca/bots/bot-1' : null),
      read: async (path) => files.get(path) ?? '',
      write: async (path, text, botIds) => {
        assert.ok(botIds.has('b2'))
        writes.push(path)
        files.set(path, text)
      },
      backup: async (_bot, _at, text) => void backups.push(text)
    },
    backup: {
      fs,
      botsDir: '/home/me/.orca/bots',
      hostname: 'test-mac',
      platform: 'darwin',
      browse: { list: async (dir) => (dir === '/home/me' ? [{ name: 'Dropbox', dir: true }] : []), drives: async () => [] }
    },
    state,
    assetsDir: null,
    writeOrgFile: async (text) => void orgFiles.push(text),
    data: async () => data,
    timers: false,
    profile: async () => profile
  })
  const host = mockHost({ capabilities: ['storage:own', 'settings:own', 'notifications:show'] })
  const worker = await mountWorker({ default: activate }, { host })
  // 켤 때 하는 일(자료 폴더 알림·구간 표시 바꾸기)이 끝난 뒤 시험을 시작함
  await worker.request('data.info')
  return { worker, host, calls: orca.calls, written, copied, files, writes, backups, orgFiles, fs }
}

type Worker = Awaited<ReturnType<typeof start>>['worker']

/** 0.9.0: 백업의 봇마다 처리 방법을 확인함. 추천 대상이 있으면 mode, 없으면 복구하지 않음 */
async function confirmBots(worker: Worker, restore: { id: string; bots: { source: string; recommended: string | null }[] }, mode: 'append' | 'overwrite' = 'overwrite') {
  const choices = restore.bots.map((b) => ({ source: b.source, mode: b.recommended ? mode : ('skip' as const), target: b.recommended, newName: null }))
  return worker.request('backup.bots', { planId: restore.id, choices })
}

test('프로젝트: 40시간 안 쓴 old-notes만 후보, 워커가 일하는 busy-app은 보호', async () => {
  const { worker } = await start()
  const projects = await worker.request('projects.read')
  const old = projects.rows.find((r) => r.id === 'r-old')!
  const busy = projects.rows.find((r) => r.id === 'r-busy')!
  assert.equal(old.candidate, true)
  assert.equal(busy.candidate, false)
  assert.match(busy.protections.join(), /일하는 워커 1개/)
  assert.match(busy.unregisterBlocks.join(), /열린 터미널 1개/)
  assert.equal(projects.unregisterEnabled, true)
  assert.deepEqual(worker.refusals, [])
})

test('미리보기 → 적용 → 기록 → 되돌리기', async () => {
  const { worker, host, calls, written } = await start()
  const plan = await worker.request('projects.preview', { action: 'hide', ids: ['r-old', 'r-busy'] })
  assert.deepEqual(plan.rows.map((r) => r.ok), [true, false])
  // 미리보기만으로는 아무것도 바꾸지 않음
  assert.equal(calls.some((c) => c[1] === 'hide'), false)

  const outcomes = await worker.request('projects.apply', { planId: plan.id })
  assert.deepEqual(outcomes.map((o) => [o.name, o.ok]), [['old-notes', true]])
  assert.deepEqual(calls.filter((c) => c[1] === 'hide'), [['repo', 'hide', '--repo', 'id:r-old']])
  assert.equal(written.length, 1)
  assert.deepEqual(worker.posts.map((p) => p.event), ['office.changed'])

  const journal = await worker.request('journal.read')
  assert.equal(journal[0].action, 'hide')
  const undo = await worker.request('journal.undo', { id: journal[0].id })
  assert.equal(undo.ok, true)
  assert.deepEqual(calls.at(-1), ['repo', 'unhide', '--repo', 'id:r-old'])
  const after = await worker.request('journal.read')
  assert.equal(after[0].undoOf, journal[0].id)
  assert.equal(after[1].undoneBy, after[0].id)
  // 같은 기록은 두 번 되돌리지 않음
  assert.equal((await worker.request('journal.undo', { id: journal[0].id })).ok, false)
  assert.equal((host.data().storage.journal as { version: number }).version, 1)

  // 한 번 쓴 미리보기는 다시 적용할 수 없음
  await assert.rejects(worker.request('projects.apply', { planId: plan.id }), /미리보기/)
})

test('등록 해제: setup-delete --force만 부르고 파일을 지우는 명령은 없음', async () => {
  const { worker, calls } = await start()
  const plan = await worker.request('projects.preview', { action: 'unregister', ids: ['r-old'] })
  assert.equal(plan.rows[0].ok, true)
  assert.ok(plan.notes.length > 0)
  const [outcome] = await worker.request('projects.apply', { planId: plan.id })
  assert.equal(outcome.ok, true, outcome.message)
  assert.deepEqual(calls.at(-1), ['project', 'setup-delete', '--setup', 'r-old', '--force'])
  assert.equal(calls.some((c) => c.includes('rm') || c.includes('delete')), false)

  const [entry] = await worker.request('journal.read')
  const undo = await worker.request('journal.undo', { id: entry.id })
  assert.equal(undo.ok, true)
  assert.deepEqual(calls.at(-1), ['repo', 'add', '--path', '/home/me/workspace/old-notes', '--kind', 'git'])
})

test('조직·사용량·지침 복사', async () => {
  const { worker, copied } = await start()
  const org = await worker.request('org.read')
  assert.deepEqual(org.bots.map((b) => b.role), ['비서실장', '팀장'])
  const usage = await worker.request('office.usage.read')
  assert.equal(usage.workers, 1)
  // 워커 기준을 고르지 않았으면 기본 0(제한 없음)이다(0.8.6)
  assert.equal(usage.workerLimit, 0)
  assert.deepEqual(usage.warnings, ['Codex 5시간 84% (기준 80%)'])
  const guides = await worker.request('guides.read')
  assert.deepEqual(guides.map((g) => g.id), ['chief', 'lead'])
  await worker.request('guides.copy', { id: 'chief' })
  assert.match(copied[0], /전달을 마치면 주인에게 알림/)
  assert.match(guides[1].text, /5시간 80% 이상이거나 주간 90% 이상/)
  assert.deepEqual(worker.refusals, [])
})

test('모델 목록은 한 번 받아 저장하고, 새로 받기 전에는 다시 부르지 않음', async () => {
  const { worker, calls } = await start()
  const first = await worker.request('models.read', {})
  assert.deepEqual(Object.keys(first.agents), ['claude', 'codex'])
  assert.equal(calls.filter((c) => c[1] === 'models').length, 2)
  await worker.request('models.read', {})
  await worker.request('bots.preview', { bot: '개발팀장', model: 'claude-opus-5-5', effort: 'high' })
  assert.equal(calls.filter((c) => c[1] === 'models').length, 2)
  await worker.request('models.read', { refresh: true })
  assert.equal(calls.filter((c) => c[1] === 'models').length, 4)
})

test('봇 모델·강도: 처음엔 되돌릴 값 없음, 두 번째부터 이전 기록값으로 되돌림', async () => {
  const { worker, calls } = await start()
  const bad = await worker.request('bots.preview', { bot: '개발팀장', model: 'claude-sonnet-5-5', effort: 'medium' })
  assert.equal(bad.rows[0].ok, false)
  assert.match(bad.rows[0].reason, /받지 않는 강도/)

  const plan = await worker.request('bots.preview', { bot: '개발팀장', model: 'claude-opus-5-5', effort: 'high' })
  assert.deepEqual([plan.rows[0].ok, plan.rows[0].undo], [true, '되돌릴 값 없음'])
  assert.equal(calls.some((c) => c[1] === 'set'), false)
  const [first] = await worker.request('changes.apply', { planId: plan.id })
  assert.equal(first.ok, true, first.message)
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--model', 'claude-opus-5-5', '--effort', 'high'])
  const [j1] = await worker.request('journal.read')
  assert.equal((await worker.request('journal.undo', { id: j1.id })).ok, false)

  const plan2 = await worker.request('bots.preview', { bot: '개발팀장', model: null, effort: 'low' })
  assert.deepEqual([plan2.rows[0].before, plan2.rows[0].after], ['claude-opus-5-5 / high', 'claude-opus-5-5 / low'])
  await worker.request('changes.apply', { planId: plan2.id })
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--effort', 'low'])
  const [j2] = await worker.request('journal.read')
  const undo = await worker.request('journal.undo', { id: j2.id })
  assert.equal(undo.ok, true, undo.message)
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--model', 'claude-opus-5-5', '--effort', 'high'])
  const org = await worker.request('org.read')
  assert.equal(org.bots[1].effort, 'high')
})

test('자동화: AI 바꾸기 미리보기 → 적용(사본 남김) → 사본대로 되돌리기', async () => {
  const { worker, calls } = await start()
  // 먼저 Claude Sonnet으로 바꾼 뒤 다시 다른 AI로 바꾼다
  await worker.request('automations.preview', { ids: ['a1'], agent: 'claude', model: 'claude-sonnet-5-5', effort: null }).then((p) =>
    worker.request('changes.apply', { planId: p.id })
  )
  const plan = await worker.request('automations.preview', { ids: ['a1'], agent: 'codex', model: null, effort: null })
  assert.deepEqual(plan.rows.map((r) => [r.name, r.ok, r.after]), [['작업일지 검토', true, 'codex / 기본값 / 기본값']])
  const [done] = await worker.request('changes.apply', { planId: plan.id })
  assert.equal(done.ok, true, done.message)
  assert.deepEqual(calls.at(-1), ['automations', 'edit', 'a1', '--agent', 'codex'])
  const [entry] = await worker.request('journal.read')
  assert.equal(entry.change?.kind, 'automation')
  assert.match(entry.change?.kind === 'automation' ? entry.change.snapshot : '', /claude-sonnet-5-5/)
  const undo = await worker.request('journal.undo', { id: entry.id })
  assert.equal(undo.ok, true, undo.message)
  assert.deepEqual(calls.at(-1), ['automations', 'edit', 'a1', '--agent', 'claude', '--model', 'claude-sonnet-5-5'])
  assert.equal(calls.some((c) => c.includes('remove') || c.includes('--disabled')), false)
})

test('자동화 되돌리기: 적용 뒤 또 바뀌었으면 덮어쓰지 않음', async () => {
  const { worker } = await start()
  const plan = await worker.request('automations.preview', { ids: ['a1'], agent: 'claude', model: null, effort: null })
  await worker.request('changes.apply', { planId: plan.id })
  const other = await worker.request('automations.preview', { ids: ['a1'], agent: 'codex', model: null, effort: 'high' })
  await worker.request('changes.apply', { planId: other.id })
  const entries = await worker.request('journal.read')
  const undo = await worker.request('journal.undo', { id: entries[1].id })
  assert.equal(undo.ok, false)
  assert.match(undo.message, /또 바뀌어/)
})

test('SOUL.md: 차이 미리보기 → 반영(구간 밖 그대로, 백업) → 되돌리기', async () => {
  const { worker, files, writes, backups } = await start()
  const plan = await worker.request('soul.preview', { bot: '개발팀장', role: '팀장' })
  assert.equal(plan.mode, 'insert')
  assert.ok(plan.diff.some((d) => d.op === '+' && d.text.includes('<!-- 사무실 지침 시작 -->')))
  assert.deepEqual(writes, [])

  const result = await worker.request('soul.apply', { planId: plan.id })
  assert.equal(result.ok, true, result.message)
  const after = files.get(SOUL_PATH)!
  assert.ok(after.startsWith(SOUL_TEXT))
  assert.match(after, /새 워커는 Claude를 먼저 씀/)
  assert.deepEqual(backups, [SOUL_TEXT])

  // 같은 지침이면 바꿀 것이 없음
  assert.equal((await worker.request('soul.preview', { bot: '개발팀장', role: '팀장' })).mode, 'same')
  // 역할을 바꾸면 구간만 바뀜
  const chief = await worker.request('soul.preview', { bot: '개발팀장', role: '비서실장' })
  assert.equal(chief.mode, 'replace')

  const [entry] = await worker.request('journal.read')
  assert.equal(entry.action, 'soul-apply')
  const undo = await worker.request('journal.undo', { id: entry.id })
  assert.equal(undo.ok, true, undo.message)
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
})

test('SOUL.md: 미리보기 뒤 파일이 바뀌면 반영하지 않고, 반영 뒤 바뀌면 되돌리지 않음', async () => {
  const { worker, files } = await start()
  const plan = await worker.request('soul.preview', { bot: '개발팀장', role: '팀장' })
  files.set(SOUL_PATH, SOUL_TEXT + '주인이 더한 줄\n')
  const refused = await worker.request('soul.apply', { planId: plan.id })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /미리보기 뒤 SOUL.md가 바뀌었/)

  const again = await worker.request('soul.preview', { bot: '개발팀장', role: '팀장' })
  assert.equal((await worker.request('soul.apply', { planId: again.id })).ok, true)
  files.set(SOUL_PATH, files.get(SOUL_PATH) + '또 고침\n')
  const [entry] = await worker.request('journal.read')
  const undo = await worker.request('journal.undo', { id: entry.id })
  assert.equal(undo.ok, false)
  assert.match(undo.message, /또 바뀌어/)
  await assert.rejects(worker.request('soul.preview', { bot: '없는 봇', role: '팀장' }), /봇을 찾지 못했습니다/)
})

// ── 0.3.0 ─────────────────────────────────────────────────────

const HOME1 = '/home/me/.orca/bots/bot-1'
const MEMORY_PATH = `${HOME1}/MEMORY.md`

test('프로젝트 바로 적용: 고른 줄만, 보호된 줄은 까닭으로 돌려줌', async () => {
  const { worker, calls } = await start()
  const out = await worker.request('projects.act', { action: 'hide', ids: ['r-old', 'r-busy'] })
  assert.deepEqual(out.map((o) => [o.name, o.ok]), [['old-notes', true], ['busy-app', false]])
  assert.match(out[1].message, /일하는 워커/)
  assert.deepEqual(calls.filter((c) => c[1] === 'hide'), [['repo', 'hide', '--repo', 'id:r-old']])
  const [entry] = await worker.request('journal.read')
  assert.equal(entry.action, 'hide')
})

test('봇 설정: 하는 일·지침·모델을 저장 한 번에, 각각 기록', async () => {
  const { worker, calls, files } = await start()
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual([d.purpose, d.guide, d.agent], ['주인 글', null, 'claude'])
  const { outcomes: out } = await worker.request('bot.save', { bot: '개발팀장', model: 'claude-opus-5-5', effort: 'high', purpose: '플러그인을 만듭니다.', guide: '팀장' })
  assert.ok(out.every((o) => o.ok), JSON.stringify(out))
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--model', 'claude-opus-5-5', '--effort', 'high'])
  const soul = files.get(SOUL_PATH)!
  assert.match(soul, /^# 개발팀장\n\n플러그인을 만듭니다\.\n/)
  assert.match(soul, /<!-- 사무실 지침 시작 -->/)
  const again = await worker.request('bot.read', { bot: '개발팀장' })
  assert.equal(again.guide, '팀장')
  // 같은 값이면 바꿀 것 없음
  const { outcomes: same } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: '플러그인을 만듭니다.', guide: 'keep' })
  assert.deepEqual(same.map((o) => o.message), ['바꿀 것이 없습니다.'])
  // SOUL.md 기록을 되돌리면 원래 글
  const soulEntry = (await worker.request('journal.read')).find((e) => e.action === 'soul-apply')!
  assert.equal((await worker.request('journal.undo', { id: soulEntry.id })).ok, true)
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
})

test('봇 추가: 대상 봇이 없으면 만드는 법을 알리고 아무것도 쓰지 않음', async () => {
  const { worker, files } = await start()
  const form = await worker.request('bot.template', { source: '개발팀장' })
  const before = new Map(files)
  await assert.rejects(worker.request('bot.copy', { ...form, name: '디자인팀장' }), /Orca에서 이 이름으로 봇을 먼저 만든/)
  assert.deepEqual([...files.keys()], [...before.keys()])
})

test('백업: 내보내기(비밀값 줄 뺌) → 비교 → 고른 것 적용(복구 지점) → 되돌리기', async () => {
  const { worker, files, calls, fs } = await start()
  files.set(MEMORY_PATH, '# Memory\n- 첫 사실\n- token: abcdef1234567890\n')
  files.set(`${HOME1}/skills/review/SKILL.md`, '# review\n')
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  assert.equal(plan.bots, 2)
  assert.equal(plan.removed, 1)
  assert.deepEqual(plan.removedByFile, { 'bots/개발팀장/MEMORY.md': 1 })
  const [done, saved] = await worker.request('backup.export', { planId: plan.id })
  assert.equal(done.ok, true, done.message)
  assert.deepEqual([saved?.name, saved?.message], ['백업 폴더', '이 폴더를 백업 폴더로 저장했습니다.'])
  // 0.8.8: 머리말 orcaboard-backup, 날짜·시각 꼬리는 그대로, zip 파일 하나. 결과 줄 이름은 만든 파일 이름
  assert.match(plan.folder, /^orcaboard-backup-test-mac-\d{8}-\d{4}\.zip$/)
  assert.equal(done.name, plan.folder)
  const dir = `/home/me/Dropbox/hom/${plan.folder}`
  assert.equal(done.message, `내보냈습니다: ${dir} (비밀값처럼 보인 1줄 뺌)`)
  assert.equal([...files.keys()].filter((k) => k.startsWith('/home/me/Dropbox/hom/')).length, 0)
  const inside = await unzip((await fs.read(dir))!)
  const exported = [...inside.keys()]
  assert.ok(exported.includes('manifest.json'))
  assert.ok(exported.includes('bots/개발팀장/skills/review/SKILL.md'))
  assert.ok(!exported.some((k) => k.endsWith('bot.json')))
  assert.ok([...inside.values()].every((v) => !new TextDecoder().decode(v).includes('abcdef1234567890')))
  // 처음 내보낸 폴더가 설정으로 남음
  assert.equal((await worker.request('backup.read')).backups.length, 1)

  // 이 컴퓨터에서 바뀐 상태: SOUL.md 고침, 메모리 줄 사라짐
  files.set(SOUL_PATH, SOUL_TEXT + '다른 컴퓨터에서 고친 줄\n')
  files.set(MEMORY_PATH, '# Memory\n')
  const restore = await confirmBots(worker, await worker.request('backup.inspect', { path: dir }))
  assert.deepEqual(restore.problems, [])
  const soulItem = restore.items.find((i) => i.name === '개발팀장' && i.what === 'SOUL.md')!
  const memItem = restore.items.find((i) => i.name === '개발팀장' && i.what === 'MEMORY.md')!
  assert.equal(soulItem.status, 'changed')
  assert.equal(memItem.status, 'changed')
  const outcomes = await worker.request('backup.apply', { planId: restore.id, keys: [soulItem.key, memItem.key] })
  assert.ok(outcomes.every((o) => o.ok), JSON.stringify(outcomes))
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
  assert.equal(files.get(MEMORY_PATH), '# Memory\n- 첫 사실\n')
  assert.ok([...files.keys()].some((k) => k.startsWith('/home/me/.orca/hossam-orcaboard/restore-points/') && k.endsWith('steps.json')))

  const [entry] = await worker.request('journal.read')
  assert.equal(entry.action, 'restore')
  const undo = await worker.request('journal.undo', { id: entry.id })
  assert.equal(undo.ok, true, undo.message)
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT + '다른 컴퓨터에서 고친 줄\n')
  // MEMORY.md 줄은 Orca 규칙대로 forget으로 뺌
  assert.deepEqual(calls.filter((c) => c[1] === 'memory').at(-1), ['bot', 'memory', 'forget', '--bot', '개발팀장', '--fact', '- 첫 사실'])
  assert.equal(calls.some((c) => c.includes('remove') || c.includes('rm') || c.includes('delete')), false)
})

test('백업 폴더 기억: 내보내기에 성공한 폴더만 저장하고, 같은 폴더(~ 포함)나 미리보기만으로는 바꾸지 않음', async () => {
  const { worker } = await start()
  // 미리보기만 하면 저장하지 않음
  await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/other' })
  assert.equal((await worker.request('backup.read')).dir, '')
  const first = await worker.request('backup.previewExport', { dir: '~/Dropbox/hom' })
  assert.equal((await worker.request('backup.export', { planId: first.id })).length, 2)
  assert.equal((await worker.request('backup.read')).dir, '/home/me/Dropbox/hom')
  // 설정이 ~로 적혀 있어도 같은 폴더면 그대로 둠
  await worker.request('backup.setDir', { dir: '~/Dropbox/hom' })
  const again = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  assert.equal((await worker.request('backup.export', { planId: again.id })).length, 1)
  assert.equal((await worker.request('backup.read')).dir, '~/Dropbox/hom')
  // 다른 폴더로 내보내면 그 폴더로 바뀜
  const other = await worker.request('backup.previewExport', { dir: '/home/me/Sync/hom' })
  await worker.request('backup.export', { planId: other.id })
  assert.equal((await worker.request('backup.read')).dir, '/home/me/Sync/hom')
})

test('백업 찾아보기: 비우면 홈의 아래 폴더를 읽어 줌(읽기만)', async () => {
  const { worker, calls } = await start()
  const n = calls.length
  const out = await worker.request('backup.browse', { path: null })
  assert.deepEqual([out.path, out.folders.map((f) => f.path)], ['/home/me', ['/home/me/Dropbox']])
  assert.equal(calls.length, n)
})

test('0.8.8 백업: 내보낸 zip을 바로 비교하면 모두 「같음」이고, 같은 이름이 있으면 -2를 붙임', async () => {
  const { worker } = await start()
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  const [done] = await worker.request('backup.export', { planId: plan.id })
  const restore = await worker.request('backup.inspect', { path: `/home/me/Dropbox/hom/${done.name}` })
  assert.deepEqual([restore.problems, restore.extra], [[], []])
  assert.ok(restore.items.length > 5)
  // 시험 자료의 비서실장은 이 컴퓨터에 봇 홈이 없어(soul.home이 null) 처음부터 「손으로 해야 함」. 그 밖은 모두 같음
  assert.deepEqual(restore.items.filter((i) => i.status !== 'same').map((i) => `${i.group} ${i.name} ${i.what} ${i.status}`), ['봇 비서실장 봇 파일 manual'])
  // 같은 분에 또 내보내면 덮어쓰지 않고 -2
  const again = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  const [second] = await worker.request('backup.export', { planId: again.id })
  assert.equal(second.name, plan.folder.replace(/\.zip$/, '-2.zip'))
  const info = await worker.request('backup.read')
  assert.deepEqual(info.backups.map((b) => b.name).sort(), [plan.folder, second.name].sort())
  assert.ok(info.backups.every((b) => b.computer === 'test-mac' && b.createdAt === NOW))
})

test('0.8.8 백업: 0.8.7까지의 hom-backup 폴더도 목록에 보이고 비교·복원됨(옛 폴더는 그대로)', async () => {
  const { worker, files, fs } = await start()
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  const [done] = await worker.request('backup.export', { planId: plan.id })
  // 같은 내용을 옛 모양(폴더)으로 둠
  const inside = await unzip((await fs.read(`/home/me/Dropbox/hom/${done.name}`))!)
  const manifest = JSON.parse(new TextDecoder().decode(inside.get('manifest.json')!))
  inside.delete('manifest.json')
  const old = makeBundle('hom-backup-old-mac-20261201-0900', JSON.parse(new TextDecoder().decode(inside.get('office.json')!)), new Map([...inside].filter(([k]) => k !== 'office.json')), {
    hom: manifest.hom, orca: manifest.orca, computer: 'old-mac', os: 'darwin', at: NOW - 86_400_000, removed: {}, skipped: []
  })
  const oldDir = await writeBundle(fs, '/home/me/Dropbox/hom', old)
  const before = new Map(files)
  const info = await worker.request('backup.read')
  assert.deepEqual(info.backups.map((b) => [b.name, b.computer]), [[done.name, 'test-mac'], ['hom-backup-old-mac-20261201-0900', 'old-mac']])
  files.set(SOUL_PATH, SOUL_TEXT + '고친 줄\n')
  const restore = await confirmBots(worker, await worker.request('backup.inspect', { path: oldDir }))
  assert.deepEqual(restore.problems, [])
  const soul = restore.items.find((i) => i.name === '개발팀장' && i.what === 'SOUL.md')!
  assert.equal(soul.status, 'changed')
  assert.ok((await worker.request('backup.apply', { planId: restore.id, keys: [soul.key] })).every((o) => o.ok))
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
  // 옛 백업 폴더의 파일은 지우거나 바꾸지 않음
  for (const [k, v] of before) if (k.startsWith(oldDir)) assert.equal(files.get(k), v, k)
})

test('백업: 해시가 맞지 않으면 적용하지 않음', async () => {
  const { worker, fs } = await start()
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  await worker.request('backup.export', { planId: plan.id })
  const dir = `/home/me/Dropbox/hom/${plan.folder}`
  // zip 안 SOUL.md만 바꿔 다시 묶음(manifest 해시는 그대로)
  const inside = await unzip((await fs.read(dir))!)
  inside.set('bots/개발팀장/SOUL.md', new TextEncoder().encode('# 바뀐 글\n'))
  await fs.write(dir, makeZip([...inside], NOW))
  const restore = await worker.request('backup.inspect', { path: dir })
  assert.ok(restore.problems.length > 0)
  await assert.rejects(worker.request('backup.apply', { planId: restore.id, keys: restore.items.map((i) => i.key) }), /해시 검사/)
})

test('워커 정리: 끝난 워커만 놓아주고 상태를 completed로, 되돌리면 상태만 이전으로', async () => {
  const answers = {
    ...CLI_ANSWERS,
    'orchestration worker-list': { workers: [{ dispatchId: 'd1', workspace: 'r-old::/home/me/orca/old-notes/w1', liveness: 'exited', state: 'succeeded', terminalState: 'active', host: 'local' }] },
    'worktree ps': { worktrees: [{ worktreeId: 'r-old::/home/me/orca/old-notes/w1', repoId: 'r-old', path: '/home/me/orca/old-notes/w1', workspaceStatus: 'in-review', status: 'idle', liveTerminalCount: 0 }] }
  }
  const { worker, calls } = await start([], answers)
  const rows = await worker.request('cleanup.read')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].ok, true, rows[0].reason)
  const out = await worker.request('cleanup.apply', { ids: [rows[0].id] })
  assert.equal(out[0].ok, true, out[0].message)
  assert.deepEqual(calls.filter((c) => c[0] === 'orchestration' && c[1] === 'worker-release'), [['orchestration', 'worker-release', '--dispatch', 'd1']])
  assert.deepEqual(calls.filter((c) => c[1] === 'set' && c[0] === 'worktree').at(-1), ['worktree', 'set', '--worktree', `id:${rows[0].id}`, '--workspace-status', 'completed'])
  const [entry] = await worker.request('journal.read')
  assert.equal((await worker.request('journal.undo', { id: entry.id })).ok, true)
  assert.deepEqual(calls.at(-1), ['worktree', 'set', '--worktree', `id:${rows[0].id}`, '--workspace-status', 'in-review'])
})

test('봇 아바타: 이름으로 홈을 찾아 그림을 읽고, 없으면 null', async () => {
  const { worker, files } = await start()
  files.set('/home/me/.orca/bots/bot-1/bot.json', JSON.stringify({ id: 'b2', avatar: '🦊' }))
  assert.deepEqual(await worker.request('office.avatar.read', { bot: '개발팀장' }), { emoji: '🦊' })
  assert.equal(await worker.request('office.avatar.read', { bot: '비서실장' }), null)
  assert.equal(await worker.request('office.avatar.read', { bot: '없는 봇' }), null)
  const [entry] = await worker.request('journal.read').then((l) => (l.length ? l : [{ undoable: false }]))
  assert.equal(typeof entry.undoable, 'boolean')
})

test('봇 설정 0.5.0: Orca 실제 모델·강도·항목 수, SOUL.md 편집과 지침 없음을 기록 하나로', async () => {
  const launches = new Map([['b2', { model: 'claude-opus-5-5', effort: 'high' }]])
  const { worker, calls, files } = await start([], CLI_ANSWERS, { launches: async () => launches, openItems: async () => new Map([['b2', 2]]) })
  const org = await worker.request('org.read')
  assert.deepEqual(org.bots.map((b) => [b.name, b.model, b.effort]), [['비서실장', null, null], ['개발팀장', 'claude-opus-5-5', 'high']])
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual([d.id, d.model, d.effort, d.modelRead, d.openItems, d.memory, d.automations.length], ['b2', 'claude-opus-5-5', 'high', true, 2, '# Memory\n- 첫 사실\n', 0])
  // 같은 모델·강도면 bot set을 부르지 않음
  const before = calls.length
  await worker.request('bot.save', { bot: '개발팀장', model: 'claude-opus-5-5', effort: 'high', purpose: null, guide: 'keep' })
  assert.equal(calls.slice(before).some((c) => c[1] === 'set'), false)
  // 지침을 넣은 뒤, 편집 글 + 「없음」을 저장하면 구간이 빠지고 편집 글이 남음
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀장' })
  const withBlock = files.get(SOUL_PATH)!
  const { outcomes: out } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'none', soul: withBlock + '\n덧붙인 줄\n' })
  assert.equal(out.length, 1, JSON.stringify(out))
  const soul = files.get(SOUL_PATH)!
  assert.ok(!/지침 시작/.test(soul))
  assert.match(soul, /덧붙인 줄/)
  const last = (await worker.request('journal.read')).find((e) => e.action === 'soul-apply')!
  assert.equal((await worker.request('journal.undo', { id: last.id })).ok, true)
  assert.equal(files.get(SOUL_PATH), withBlock)
})

test('Orca에서 열기: 봇 Home 대화를 --focus로 엶', async () => {
  const { worker, calls } = await start([], { ...CLI_ANSWERS, 'bot chats': { chats: [{ id: 'c2', title: '일' }, { id: 'c1', title: 'Home' }] } })
  const out = await worker.request('bot.open', { bot: '개발팀장' })
  assert.equal(out.ok, true, out.message)
  assert.deepEqual(calls.at(-1), ['bot', 'chats', 'open', 'c1', '--bot', '개발팀장', '--focus'])
  assert.equal((await worker.request('bot.open', { bot: '없는봇' })).ok, false)
})

test('0.6.0 재현: bot set 직후 Orca 저장소가 아직 이전 값이어도 저장한 모델·강도·지침을 보임', async () => {
  // Orca가 profile-state.db에 늦게 쓰는 경우: 저장 뒤에도 한동안 이전 값을 돌려줌
  let db = new Map([['b2', { model: 'claude-opus-5-5', effort: 'high' }]])
  const { worker } = await start([], CLI_ANSWERS, { launches: async () => db, openItems: async () => null })
  const saved = await worker.request('bot.save', { bot: '개발팀장', model: 'claude-sonnet-5-5', effort: 'low', purpose: null, guide: '팀장' })
  // 저장 결과에 저장 뒤 상세가 함께 옴(패널은 다시 읽지 않고 이 값을 씀)
  assert.deepEqual(saved.failed, [])
  assert.deepEqual([saved.detail?.model, saved.detail?.effort, saved.detail?.guide], ['claude-sonnet-5-5', 'low', '팀장'])
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual([d.model, d.effort, d.guide], ['claude-sonnet-5-5', 'low', '팀장'])
  const card = (await worker.request('org.read')).bots.find((b) => b.name === '개발팀장')!
  assert.deepEqual([card.model, card.effort], ['claude-sonnet-5-5', 'low'])
  // 저장소가 따라오면 그 값을 그대로 씀. 그 뒤 Orca에서 다른 값으로 바꾸면 그 값을 믿음
  db = new Map([['b2', { model: 'claude-sonnet-5-5', effort: 'low' }]])
  assert.equal((await worker.request('bot.read', { bot: '개발팀장' })).model, 'claude-sonnet-5-5')
  db = new Map([['b2', { model: 'claude-opus-5-5', effort: 'medium' }]])
  const later = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual([later.model, later.effort], ['claude-opus-5-5', 'medium'])
})

test('0.6.0 저장: 실패한 쪽만 failed로 알리고, 옛 지침 안내는 다른 까닭으로 쓸 때만 새 안내로', async () => {
  const db = new Map([['b2', { model: 'claude-opus-5-5', effort: 'high' }]])
  const { worker, files, writes } = await start([], CLI_ANSWERS, { launches: async () => db, openItems: async () => null })
  // 목록에 없는 강도 → 모델만 실패, 지침은 저장됨
  const bad = await worker.request('bot.save', { bot: '개발팀장', model: 'claude-sonnet-5-5', effort: 'medium', purpose: null, guide: '팀장' })
  assert.deepEqual(bad.failed, ['model'])
  assert.deepEqual([bad.detail?.model, bad.detail?.guide], ['claude-opus-5-5', '팀장'])
  // 옛 안내로 바꿔 둠: 안내만 다르면 쓰지 않음
  const OLD = '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 지침 탭에서 반영하세요. -->'
  files.set(SOUL_PATH, files.get(SOUL_PATH)!.replace(/<!-- 이 구간은[^\n]*-->/, OLD))
  const n = writes.length
  const keep = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀장' })
  assert.deepEqual(keep.outcomes.map((o) => o.message), ['바꿀 것이 없습니다.'])
  assert.equal(writes.length, n)
  // 편집 글을 바꿔 저장하면 안내도 새 문구로
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', soul: files.get(SOUL_PATH)! + '\n덧붙인 줄\n' })
  assert.ok(!files.get(SOUL_PATH)!.includes('지침 탭'))
  assert.match(files.get(SOUL_PATH)!, /hossam-orcaboard 조직 탭/)
})

test('지침 문안 파일이 없으면 이미 있는 지침 구간을 예시 문안으로 덮지 않음', async () => {
  const { worker, files, writes } = await start([], CLI_ANSWERS, NO_STATE, null)
  const block = '<!-- HOM 지침 시작 -->\n<!-- 안내 -->\n\n## 사무실 지침(팀장)\n\n- 주인이 쓴 지침\n\n<!-- HOM 지침 끝 -->'
  files.set(SOUL_PATH, `${SOUL_TEXT}\n${block}\n`)
  const before = files.get(SOUL_PATH)
  const saved = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '비서실장' })
  assert.deepEqual(saved.failed, ['soul'])
  assert.match(saved.outcomes[0].message, /guides\.json/)
  assert.equal(files.get(SOUL_PATH), before)
  assert.deepEqual(writes, [])
  // 지침을 빼는 것과 구간이 없는 SOUL.md에 더하는 것은 문안을 덮지 않아 그대로 됨
  const removed = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'none' })
  assert.deepEqual(removed.failed, [])
  assert.equal(files.get(SOUL_PATH)!.includes('주인이 쓴 지침'), false)
})

const GUIDES_PATH = '/home/me/.orca/hossam-orcaboard/guides.json'
const DETAIL_ANSWERS = {
  ...CLI_ANSWERS,
  'bot list': { bots: [{ id: 'b1', name: '비서실장', agent: 'codex' }, { id: 'b2', name: '개발팀장', agent: 'claude', linked: ['GitHub'] }] },
  'bot tools': { own: [{ name: 'docs', detail: 'https://docs.example/mcp' }], inherited: [{ name: 'a' }, { name: 'b' }] },
  'bot memory': { forgot: true }
}

test('0.8.0 봇 상세: 연결된 서비스·도구를 읽고, 밖에서 바뀐 SOUL.md는 덮지 않으며 지침 구간은 칸에서 못 바꿈', async () => {
  const { worker, files } = await start([], DETAIL_ANSWERS)
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual(d.connectors, ['GitHub'])
  assert.deepEqual(d.tools, { own: [{ name: 'docs', detail: 'https://docs.example/mcp' }], inherited: 2 })
  // 띄운 뒤 밖에서 바뀜 → 쓰지 않고 새 글을 돌려줌
  files.set(SOUL_PATH, SOUL_TEXT + '밖에서 더한 줄\n')
  const late = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', soul: d.soul + '내 글\n', soulHash: d.soulHash })
  assert.deepEqual([late.failed, late.changed], [['soul'], ['soul']])
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT + '밖에서 더한 줄\n')
  assert.equal(late.detail!.soul, SOUL_TEXT + '밖에서 더한 줄\n')
  // 지침 구간 안을 고친 글은 거절
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀장' })
  const d2 = await worker.request('bot.read', { bot: '개발팀장' })
  const edited = d2.soul.replace('<!-- 사무실 지침 끝 -->', '고친 줄\n<!-- 사무실 지침 끝 -->')
  const refused = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', soul: edited, soulHash: d2.soulHash })
  assert.deepEqual(refused.failed, ['soul'])
  assert.match(refused.outcomes[0].message, /드롭다운/)
  assert.equal(files.get(SOUL_PATH), d2.soul)
  // 구간 밖만 고치면 저장됨
  const ok = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', soul: d2.soul + '구간 밖 줄\n', soulHash: d2.soulHash })
  assert.deepEqual(ok.failed, [])
  assert.match(files.get(SOUL_PATH)!, /구간 밖 줄/)
})

test('0.8.0 MEMORY.md: 지우기는 bot memory forget(줄 전체)으로만, 더하기는 끝에, 밖에서 바뀌면 아무것도 안 함', async () => {
  const { worker, files, calls } = await start([], DETAIL_ANSWERS)
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  const res = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', forget: ['- 첫 사실'], add: ['- 새 사실'], memoryHash: d.memoryHash })
  assert.deepEqual(res.failed, [], JSON.stringify(res.outcomes))
  assert.deepEqual(calls.filter((c) => c[1] === 'memory').at(-1), ['bot', 'memory', 'forget', '--bot', '개발팀장', '--fact', '- 첫 사실'])
  // 가짜 Orca는 줄을 지우지 않으므로 더한 줄만 끝에 붙음
  assert.equal(files.get(MEMORY_PATH), '# Memory\n- 첫 사실\n- 새 사실\n')
  assert.equal((await worker.request('journal.read'))[0].action, 'memory-edit')
  // 밖에서 바뀜 → forget도 쓰기도 하지 않음
  const before = calls.length
  files.set(MEMORY_PATH, '# Memory\n- 봇이 더한 줄\n')
  const late = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', forget: ['- 봇이 더한 줄'], add: ['- 또'], memoryHash: d.memoryHash })
  assert.deepEqual([late.failed, late.changed], [['memory'], ['memory']])
  assert.equal(calls.slice(before).some((c) => c[1] === 'memory'), false)
  assert.equal(files.get(MEMORY_PATH), '# Memory\n- 봇이 더한 줄\n')
})

test('0.8.0 MEMORY.md: forgot이 true가 아니면 실패로 알리고 더할 줄도 쓰지 않음', async () => {
  const { worker, files } = await start([], { ...DETAIL_ANSWERS, 'bot memory': { forgot: false } })
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  const res = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', forget: ['- 첫 사실'], add: ['- 새 사실'], memoryHash: d.memoryHash })
  assert.deepEqual(res.failed, ['memory'])
  assert.equal(files.get(MEMORY_PATH), '# Memory\n- 첫 사실\n')
})

test('0.8.0 둘러보기·봇 도구: 고른 것만 Orca 명령으로 넘기고 기록하며 되돌리지 않음', async () => {
  const { worker, calls } = await start([], DETAIL_ANSWERS)
  const look = await worker.request('bot.lookAround', { bot: '개발팀장', on: true, every: 'every-2h', weekdaysOnly: null, focus: '' })
  assert.equal(look.ok, true, look.message)
  assert.deepEqual(calls.at(-1), ['bot', 'look-around', 'set', '--bot', '개발팀장', '--on', '--every', 'every-2h', '--focus', ''])
  const before = calls.length
  assert.equal((await worker.request('bot.lookAround', { bot: '개발팀장', on: null, every: null, weekdaysOnly: null, focus: null })).message, '바꿀 것이 없습니다.')
  assert.equal(calls.slice(before).some((c) => c[1] === 'look-around'), false)
  assert.equal((await worker.request('bot.tools.add', { bot: '개발팀장', source: 'https://mcp.example/x', name: 'x' })).ok, true)
  assert.deepEqual(calls.at(-1), ['bot', 'tools', 'add', 'https://mcp.example/x', '--bot', '개발팀장', '--name', 'x'])
  assert.equal((await worker.request('bot.tools.rm', { bot: '개발팀장', name: 'docs' })).ok, true)
  assert.deepEqual(calls.at(-1), ['bot', 'tools', 'rm', 'docs', '--bot', '개발팀장'])
  const journal = await worker.request('journal.read')
  assert.deepEqual(journal.slice(0, 3).map((e) => e.action), ['tool-rm', 'tool-add', 'look-around'])
  assert.equal((await worker.request('journal.undo', { id: journal[2].id })).ok, false)
})

test('0.8.0 백업: guides.json을 settings/guides.json으로 담고, 복원·되돌리기는 이 컴퓨터 경로에', async () => {
  const { worker, files, fs } = await start()
  files.set(GUIDES_PATH, '{"version":1}\n')
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  assert.equal((await worker.request('backup.export', { planId: plan.id }))[0].ok, true)
  const dir = `/home/me/Dropbox/hom/${plan.folder}`
  assert.equal(new TextDecoder().decode((await unzip((await fs.read(dir))!)).get('settings/guides.json')), '{"version":1}\n')
  files.set(GUIDES_PATH, '{"version":2}\n')
  const restore = await confirmBots(worker, await worker.request('backup.inspect', { path: dir }), 'append')
  const item = restore.items.find((i) => i.name === 'guides.json')!
  assert.equal(item.status, 'changed')
  const outcomes = await worker.request('backup.apply', { planId: restore.id, keys: [item.key] })
  assert.ok(outcomes.every((o) => o.ok), JSON.stringify(outcomes))
  assert.equal(files.get(GUIDES_PATH), '{"version":1}\n')
  const [entry] = await worker.request('journal.read')
  assert.equal((await worker.request('journal.undo', { id: entry.id })).ok, true)
  assert.equal(files.get(GUIDES_PATH), '{"version":2}\n')
})

const OLD_BLOCK = '<!-- HOM 지침 시작 -->\n<!-- 안내 -->\n\n## 사무실 지침(팀장)\n\n- 주인이 쓴 지침\n\n<!-- HOM 지침 끝 -->'

test('0.8.9 켤 때: 옛 구간 표시 두 줄만 새 표시로 바꾸고 원본 사본·기록을 남김(한 번만)', async () => {
  const old = `${SOUL_TEXT}\n${OLD_BLOCK}\n뒤 글\n`
  const { worker, files, backups, written } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, old)
  assert.equal(files.get(SOUL_PATH), `${SOUL_TEXT}\n${OLD_BLOCK.replace('HOM 지침 시작', '사무실 지침 시작').replace('HOM 지침 끝', '사무실 지침 끝')}\n뒤 글\n`)
  assert.deepEqual(backups, [old])
  const entries = await worker.request('journal.read')
  assert.deepEqual(entries.map((e) => [e.action, e.target.name, e.ok, e.source, e.undoable]), [['soul-markers', '개발팀장', true, 'auto', false]])
  assert.equal(written.length, 1)
  // 저장소 표시가 남아 다시 켜도(같은 저장소) 하지 않음: 여기서는 같은 워커에 되묻기만 함
  assert.equal((await worker.request('data.info')).warning, '')
  assert.equal((await worker.request('journal.read')).length, 1)
})

test('0.8.9 켤 때: 새 표시·표시 없음·한 쌍이 아닌 SOUL.md는 그대로 두고 기록하지 않음', async () => {
  for (const soul of [`${SOUL_TEXT}\n<!-- 사무실 지침 시작 -->\n가\n<!-- 사무실 지침 끝 -->\n`, SOUL_TEXT, `${SOUL_TEXT}\n${OLD_BLOCK}\n${OLD_BLOCK}\n`, `${SOUL_TEXT}\n<!-- HOM 지침 시작 -->\n`]) {
    const { worker, files, writes, backups } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, soul)
    assert.equal(files.get(SOUL_PATH), soul)
    assert.deepEqual([writes, backups], [[], []])
    assert.deepEqual(await worker.request('journal.read'), [])
  }
})

test('0.8.9 옛 표시가 든 SOUL.md에 지침을 다시 적용하면 새 표시로 씀', async () => {
  // 켤 때 바꾸기를 이미 한 뒤(예: 그 뒤 옛 파일을 되살림)를 흉내 냄
  const { worker, files } = await start()
  files.set(SOUL_PATH, `${SOUL_TEXT}\n${OLD_BLOCK}\n`)
  const plan = await worker.request('soul.preview', { bot: '개발팀장', role: '팀장' })
  assert.equal(plan.mode, 'replace')
  assert.equal((await worker.request('soul.apply', { planId: plan.id })).ok, true)
  const soul = files.get(SOUL_PATH)!
  assert.ok(soul.includes('<!-- 사무실 지침 시작 -->') && soul.includes('<!-- 사무실 지침 끝 -->'))
  assert.equal(soul.includes('HOM'), false)
})

test('0.8.9 자료 폴더: 옮기지 못했거나 옛 폴더가 남으면 변경 기록에 한 줄, 변경 기록 탭에 알림', async () => {
  const both = { ...DATA, outcome: 'both' as const, message: '옛 자료 폴더 /home/me/.orca/hossam-office-manager가 남아 있습니다.' }
  const { worker } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, both)
  assert.deepEqual(await worker.request('data.info'), { dir: '~/.orca/hossam-orcaboard', warning: both.message })
  const [entry] = await worker.request('journal.read')
  assert.deepEqual([entry.action, entry.ok, entry.message, entry.undoable], ['data-move', false, both.message, false])
  const moved = { ...DATA, outcome: 'moved' as const, message: '자료 폴더를 옮겼습니다.' }
  const second = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, moved)
  assert.deepEqual(await second.worker.request('data.info'), { dir: '~/.orca/hossam-orcaboard', warning: '' })
  assert.deepEqual((await second.worker.request('journal.read')).map((e) => [e.action, e.ok]), [['data-move', true]])
})

// ── 0.9.0 복구할 때 대상 봇 고르기 ─────────────────────────────

/** 다른 컴퓨터(studio)의 백업: 이 컴퓨터에서 내보낸 것의 봇 이름 앞에 [1팀]을 붙이고 개발팀장 파일을 바꿈. 옛 폴더 모양으로 둠 */
async function teamBackup(worker: Worker, fs: Awaited<ReturnType<typeof start>>['fs'], files: Record<string, string>, extraBots: string[] = []) {
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  const [done] = await worker.request('backup.export', { planId: plan.id })
  const inside = await unzip((await fs.read(`/home/me/Dropbox/hom/${done.name}`))!)
  const manifest = JSON.parse(new TextDecoder().decode(inside.get('manifest.json')!))
  const office = JSON.parse(new TextDecoder().decode(inside.get('office.json')!))
  const tag = (name: string) => `[1팀] ${name}`
  office.bots = office.bots.map((b: { name: string }) => ({ ...b, name: tag(b.name) }))
  for (const extra of extraBots) office.bots.push({ name: extra, folder: extra, agent: 'claude', model: null, effort: null, files: [] })
  office.automations = office.automations.map((a: { bot: string | null }) => ({ ...a, bot: a.bot ? tag(a.bot) : null }))
  const botFiles = new Map([...inside].filter(([k]) => k !== 'office.json' && k !== 'manifest.json'))
  for (const [rel, text] of Object.entries(files)) botFiles.set(`bots/개발팀장/${rel}`, new TextEncoder().encode(text))
  const bundle = makeBundle('hom-backup-studio-20261216-0900', office, botFiles, { hom: manifest.hom, orca: manifest.orca, computer: 'studio', os: 'darwin', at: NOW, removed: {}, skipped: [] })
  return writeBundle(fs, '/home/me/Dropbox/hom', bundle)
}

const choose = (restore: { bots: { source: string }[] }, picks: Record<string, { mode: 'append' | 'overwrite' | 'new' | 'skip'; target?: string; newName?: string }>) =>
  restore.bots.map((b) => ({ source: b.source, mode: picks[b.source]?.mode ?? ('skip' as const), target: picks[b.source]?.target ?? null, newName: picks[b.source]?.newName ?? null }))

test('0.9.0 복구: 말머리가 다른 컴퓨터의 봇을 추천하되 확인 전에는 적용하지 않고, 이어쓰기를 두 번 해도 중복이 없음', async () => {
  const { worker, files, fs } = await start()
  const dir = await teamBackup(worker, fs, { 'SOUL.md': '# [1팀] 개발팀장\n\n1팀 글\n', 'MEMORY.md': '# Memory\n- 첫 사실\n- 1팀 사실\n', 'memory/note.md': '1팀 메모\n' })
  files.set(`${HOME1}/memory/note.md`, '2팀 메모\n')
  const restore = await worker.request('backup.inspect', { path: dir })
  const dev = restore.bots.find((b) => b.source === '[1팀] 개발팀장')!
  // 이름이 같은 봇이 없어 말머리를 뺀 이름이 같은 봇을 추천함. 추천일 뿐 확인 전에는 적용하지 않음
  assert.deepEqual([dev.recommended, dev.mode, dev.target, restore.confirmed], ['개발팀장', 'append', '개발팀장', false])
  await assert.rejects(worker.request('backup.apply', { planId: restore.id, keys: restore.items.filter((i) => i.selectable).map((i) => i.key) }), /봇 선택 확인/)

  const once = async () => {
    const plan = await worker.request('backup.inspect', { path: dir })
    const picked = await worker.request('backup.bots', { planId: plan.id, choices: choose(plan, { '[1팀] 개발팀장': { mode: 'append', target: '개발팀장' } }) })
    assert.equal(picked.confirmed, true)
    return picked
  }
  const first = await once()
  const keys = first.items.filter((i) => i.selectable && i.group === '봇').map((i) => i.key)
  assert.ok(keys.length > 0)
  const outcomes = await worker.request('backup.apply', { planId: first.id, keys })
  assert.ok(outcomes.every((o) => o.ok), JSON.stringify(outcomes))
  // 이어쓰기: 이름·SOUL.md는 그대로, 없는 기억 줄만 더하고, 내용이 다른 메모는 나란히 둠
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
  assert.equal(files.get(MEMORY_PATH), '# Memory\n- 첫 사실\n- 1팀 사실\n')
  assert.equal(files.get(`${HOME1}/memory/note.md`), '2팀 메모\n')
  assert.equal(files.get(`${HOME1}/memory/note.from-studio.md`), '1팀 메모\n')

  // 두 번째: 더할 것이 없음
  const second = await once()
  assert.deepEqual(second.items.filter((i) => i.selectable && i.group === '봇').map((i) => i.key), [])
  assert.equal(files.get(MEMORY_PATH), '# Memory\n- 첫 사실\n- 1팀 사실\n')
  assert.ok(![...files.keys()].some((k) => k.includes('note.from-studio-2')))
})

test('0.9.0 복구: 덮어쓰기는 이름을 두고 SOUL.md·기억을 백업 내용으로(자기 이름은 대상 이름으로), 되돌리면 원래대로', async () => {
  const { worker, files, fs, calls } = await start()
  const dir = await teamBackup(worker, fs, { 'SOUL.md': '# [1팀] 개발팀장\n\n나는 [1팀] 개발팀장이다\n', 'MEMORY.md': '# Memory\n- 첫 사실\n- 1팀 사실\n' })
  files.set(MEMORY_PATH, '# Memory\n- 첫 사실\n- 2팀만 사실\n')
  const plan = await worker.request('backup.inspect', { path: dir })
  const picked = await worker.request('backup.bots', { planId: plan.id, choices: choose(plan, { '[1팀] 개발팀장': { mode: 'overwrite', target: '개발팀장' } }) })
  const memory = picked.items.find((i) => i.what === 'MEMORY.md')!
  assert.deepEqual(memory.diff, [{ op: '-', text: '- 2팀만 사실' }, { op: '+', text: '- 1팀 사실' }])
  const keys = picked.items.filter((i) => i.selectable && i.group === '봇').map((i) => i.key)
  const outcomes = await worker.request('backup.apply', { planId: picked.id, keys })
  assert.ok(outcomes.every((o) => o.ok), JSON.stringify(outcomes))
  assert.equal(files.get(SOUL_PATH), '# 개발팀장\n\n나는 개발팀장이다\n')
  // 빼는 줄은 Orca 명령으로, 이름은 이 컴퓨터 봇 이름으로
  assert.deepEqual(calls.filter((c) => c[1] === 'memory').at(-1), ['bot', 'memory', 'forget', '--bot', '개발팀장', '--fact', '- 2팀만 사실'])
  assert.ok(files.get(MEMORY_PATH)!.includes('- 1팀 사실'))

  const [entry] = await worker.request('journal.read')
  const undo = await worker.request('journal.undo', { id: entry.id })
  assert.equal(undo.ok, true, undo.message)
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
  assert.deepEqual(calls.filter((c) => c[1] === 'memory').at(-1), ['bot', 'memory', 'forget', '--bot', '개발팀장', '--fact', '- 1팀 사실'])
  // 시험의 가짜 Orca는 forget으로 줄을 빼지 않으므로, 뺐던 줄을 두 번 더하지 않는지 봄
  assert.equal(files.get(MEMORY_PATH)!.split('- 2팀만 사실').length, 2)
})

test('0.9.0 복구: 두 봇이 같은 대상을 고르거나 새 봇 이름이 겹치면 막고, 새 봇은 만드는 방법을 안내함', async () => {
  const { worker, fs, files } = await start()
  const dir = await teamBackup(worker, fs, { 'SOUL.md': '# [1팀] 개발팀장\n' }, ['[1팀] 디자인팀장'])
  const before = new Map(files)
  const plan = await worker.request('backup.inspect', { path: dir })
  const twice = await worker.request('backup.bots', {
    planId: plan.id,
    choices: choose(plan, { '[1팀] 개발팀장': { mode: 'append', target: '개발팀장' }, '[1팀] 비서실장': { mode: 'overwrite', target: '개발팀장' } })
  })
  assert.equal(twice.confirmed, false)
  assert.match(twice.choiceProblems.join(), /같은 봇 「개발팀장」/)
  await assert.rejects(worker.request('backup.apply', { planId: twice.id, keys: twice.items.filter((i) => i.selectable).map((i) => i.key) }), /같은 봇/)
  const clash = await worker.request('backup.bots', { planId: twice.id, choices: choose(twice, { '[1팀] 디자인팀장': { mode: 'new', newName: '비서실장' } }) })
  assert.match(clash.choiceProblems.join(), /이미 있는 이름/)
  const fresh = await worker.request('backup.bots', { planId: clash.id, choices: choose(clash, { '[1팀] 디자인팀장': { mode: 'new', newName: '디자인팀장' } }) })
  assert.deepEqual(fresh.choiceProblems, [])
  const item = fresh.items.find((i) => i.what === '새 봇 만들기')!
  assert.equal(item.status, 'manual')
  assert.match(item.note, /덮어쓰기로/)
  assert.deepEqual(new Map(files), before)
})
