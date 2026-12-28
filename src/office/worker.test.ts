// 워커를 가짜 Orca 응답으로 돌린다. 실제 orca CLI는 부르지 않는다(타이머도 끔).
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { FolderCandidate } from './protocol'
import type { OfficeProfile } from './profile'
import type { DataDir } from './datadir'
import { CLI_ANSWERS, fakeOrca, memoryFs, NOW, slash, slashed, TEST_PROFILE } from './testdata'
import { activateWith, deactivate, type Deps } from './worker'
import { allowOwnLogs } from './cli'
import { ASK_TAG, askLines, DONE_TAG, doneLine, expectedHash, guideStateLines, parseDone, type GuideState } from '../remotereapply'
import { ORG_ASK_TAG, ORG_DONE_TAG, latestOrgState, orgStateLines, packetsFor, packLines, parseDoneBody, type OrgAskBody, type OrgSet, type OrgState } from '../orgremote'
import { KEPT_OPTIONS } from '../options'
import { hashText } from './soul'
import { makeBundle, writeBundle } from './backupfs'
import { makeZip, unzip } from './zip'

const SOUL_PATH = '/home/me/.orca/bots/bot-1/SOUL.md'
const SOUL_TEXT = '# 개발팀장\n\n주인 글\n'
const DATA = { dir: '/home/me/.orca/hossam-orcaboard', oldDir: '/home/me/.orca/hossam-office-manager', newDir: '/home/me/.orca/hossam-orcaboard', outcome: 'new' as const, message: '' }

type State = { launches: () => Promise<Map<string, { model: string | null; effort: string | null }> | null>; openItems: () => Promise<Map<string, number> | null> }
const NO_STATE: State = { launches: async () => null, openItems: async () => null }

/** 0.9.36 원격 지침 시험용: 더 넘길 deps와 플러그인 저장소·설정의 처음 값 */
type Extra = { deps?: Partial<Deps>; host?: NonNullable<Parameters<typeof mockHost>[0]> }

async function start(candidates: FolderCandidate[] = [], answers: Record<string, unknown> = CLI_ANSWERS, state: State = NO_STATE, profile: OfficeProfile | null = TEST_PROFILE, data: DataDir = DATA, soulText = SOUL_TEXT, extra: Extra = {}) {
  const orca = fakeOrca(answers)
  const copied: string[] = []
  const files = new Map<string, string>([
    [SOUL_PATH, soulText],
    ['/home/me/.orca/bots/bot-1/bot.json', '{"id":"b2"}'],
    ['/home/me/.orca/bots/bot-1/MEMORY.md', '# Memory\n- 첫 사실\n']
  ])
  const orgFiles: string[] = []
  const writes: string[] = []
  const backups: string[] = []
  /** 본인만 읽게 바꾼 폴더 */
  const locked: string[] = []
  /** 실행 권한이 있는 파일 */
  const executables = new Set<string>()
  const fs = memoryFs(files, new Set(), locked, executables)
  // 봇 id → 홈. 시험에서 봇을 더할 수 있게 돌려줌
  const homes = new Map([['b2', '/home/me/.orca/bots/bot-1']])
  const activate = activateWith({
    run: orca.run,
    now: () => NOW,
    home: '/home/me',
    copy: async (text) => void copied.push(text),
    workspaceRoot: '/home/me/workspace',
    scan: async ({ repos, dismissed }) => candidates.filter((c) => !repos.some((r) => r.path === c.path) && !dismissed.includes(c.path)),
    soul: slashed({
      home: async (botId: string) => homes.get(botId) ?? null,
      read: async (path: string) => files.get(path) ?? '',
      write: async (path: string, text: string, botIds: Set<string>) => {
        assert.ok(botIds.has('b2'))
        writes.push(path)
        files.set(path, text)
      },
      backup: async (_bot: string, _at: number, text: string) => void backups.push(text)
    }),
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
    profile: async () => profile,
    started: (done) => void (ready = done),
    options: async () => KEPT_OPTIONS,
    ...extra.deps
  })
  let ready: Promise<unknown> = Promise.resolve()
  const host = mockHost({ capabilities: ['storage:own', 'settings:own', 'notifications:show'], ...extra.host })
  const worker = await mountWorker({ default: activate }, { host })
  // 켤 때 하는 일(자료 폴더 알림·구간 표시 바꾸기)이 끝난 뒤 시험을 시작함
  await ready
  return { worker, host, calls: orca.calls, copied, files, writes, backups, orgFiles, fs, homes, locked, executables }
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

test('미리보기 → 적용, 한 번 쓴 미리보기는 다시 적용하지 않음', async () => {
  const { worker, calls } = await start()
  const plan = await worker.request('projects.preview', { action: 'hide', ids: ['r-old', 'r-busy'] })
  assert.deepEqual(plan.rows.map((r) => r.ok), [true, false])
  // 미리보기만으로는 아무것도 바꾸지 않음
  assert.equal(calls.some((c) => c[1] === 'hide'), false)

  const outcomes = await worker.request('projects.apply', { planId: plan.id })
  assert.deepEqual(outcomes.map((o) => [o.name, o.ok]), [['old-notes', true]])
  assert.deepEqual(calls.filter((c) => c[1] === 'hide'), [['repo', 'hide', '--repo', 'id:r-old']])
  assert.deepEqual(worker.posts.map((p) => p.event), ['office.changed'])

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
})

test('조직·사용량·지침 복사', async () => {
  const { worker, copied } = await start()
  const org = await worker.request('org.read')
  // 0.9.5 직책은 이름이 아니라 SOUL.md 지침 구간으로 정함. 홈을 찾지 못한 봇(b1)은 모름, 지침이 없는 봇은 그 밖
  assert.deepEqual(org.bots.map((b) => b.role), [null, '그 밖'])
  const usage = await worker.request('office.usage.read')
  assert.equal(usage.workers, 1)
  // 워커 기준을 고르지 않았으면 기본 0(제한 없음)이다(0.8.6)
  assert.equal(usage.workerLimit, 0)
  assert.deepEqual(usage.warnings, ['Codex 5시간 84% (기준 80%)'])
  const guides = await worker.request('guides.read')
  assert.deepEqual(guides.map((g) => g.id), ['chief', 'member'])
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

test('모델 목록을 받지 못한 AI는 다시 읽을 때 새로 받고, 하루가 지나면 모두 새로 받음', async () => {
  let now = NOW
  let broken = true
  const answers = {
    ...CLI_ANSWERS,
    'agent models': (args: string[]) => {
      if (broken && args.at(-1) === 'claude') throw new Error('시간 초과')
      return typeof CLI_ANSWERS['agent models'] === 'function' ? CLI_ANSWERS['agent models'](args) : CLI_ANSWERS['agent models']
    }
  }
  const { worker, calls } = await start([], answers, NO_STATE, TEST_PROFILE, DATA, SOUL_TEXT, { deps: { now: () => now } })
  const asked = () => calls.filter((c) => c[1] === 'models').map((c) => c.at(-1))
  assert.deepEqual(Object.keys((await worker.request('models.read', {})).errors), ['claude'])
  // 바로 다시 읽으면 실패한 명령을 되풀이하지 않는다
  await worker.request('models.read', {})
  assert.deepEqual(asked(), ['claude', 'codex'])
  broken = false
  now += 60_000
  const second = await worker.request('models.read', {})
  assert.deepEqual([Object.keys(second.errors), second.agents.claude.models.length > 0], [[], true])
  assert.deepEqual(asked(), ['claude', 'codex', 'claude'])
  now += 24 * 3_600_000
  await worker.request('models.read', {})
  assert.deepEqual(asked(), ['claude', 'codex', 'claude', 'claude', 'codex'])
})

test('봇 모델·강도: 미리보기 뒤 바뀐 값만 bot set으로 씀', async () => {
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

  const plan2 = await worker.request('bots.preview', { bot: '개발팀장', model: null, effort: 'low' })
  assert.deepEqual([plan2.rows[0].before, plan2.rows[0].after], ['claude-opus-5-5 / high', 'claude-opus-5-5 / low'])
  await worker.request('changes.apply', { planId: plan2.id })
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--effort', 'low'])
  const org = await worker.request('org.read')
  assert.equal(org.bots[1].effort, 'low')
})

test('자동화: AI 바꾸기 미리보기 → 적용, 지우거나 끄는 명령은 없음', async () => {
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
  assert.equal(calls.some((c) => c.includes('remove') || c.includes('--disabled')), false)
})

test('SOUL.md: 차이 미리보기 → 반영(구간 밖 그대로, 백업)', async () => {
  const { worker, files, writes, backups } = await start()
  const plan = await worker.request('soul.preview', { bot: '개발팀장', role: '팀원' })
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
  assert.equal((await worker.request('soul.preview', { bot: '개발팀장', role: '팀원' })).mode, 'same')
  // 역할을 바꾸면 구간만 바뀜
  const chief = await worker.request('soul.preview', { bot: '개발팀장', role: '총괄 팀장' })
  assert.equal(chief.mode, 'replace')
  assert.match(result.message, /backups\/soul\//)
})

test('SOUL.md: 미리보기 뒤 파일이 바뀌면 반영하지 않음', async () => {
  const { worker, files } = await start()
  const plan = await worker.request('soul.preview', { bot: '개발팀장', role: '팀원' })
  files.set(SOUL_PATH, SOUL_TEXT + '주인이 더한 줄\n')
  const refused = await worker.request('soul.apply', { planId: plan.id })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /미리보기 뒤 SOUL.md가 바뀌었/)

  const again = await worker.request('soul.preview', { bot: '개발팀장', role: '팀원' })
  assert.equal((await worker.request('soul.apply', { planId: again.id })).ok, true)
  await assert.rejects(worker.request('soul.preview', { bot: '없는 봇', role: '팀원' }), /봇을 찾지 못했습니다/)
  // 팀장(lead) 지침은 새로 지정하지 못함
  await assert.rejects(worker.request('soul.preview', { bot: '개발팀장', role: '팀장' as never }), /새로 지정할 수 없습니다/)

})

test('총괄 팀장은 한 명만: 이 컴퓨터의 다른 봇이 총괄 팀장(옛 비서실장 구간 포함)이면 저장하지 않음', async () => {
  const { worker } = await start()
  // 총괄 팀장이 없으면 지정됨
  const { outcomes: first } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '총괄 팀장' })
  assert.ok(first.every((o) => o.ok), JSON.stringify(first))
  assert.equal((await worker.request('bot.read', { bot: '개발팀장' })).role, '총괄 팀장')
  // 같은 봇을 다시 저장하는 것은 막지 않음
  const { outcomes: again } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep' })
  assert.ok(again.every((o) => o.ok), JSON.stringify(again))

  const { worker: w2, files: f2, homes: h2 } = await start()
  h2.set('b1', '/home/me/.orca/bots/bot-0')
  f2.set('/home/me/.orca/bots/bot-0/SOUL.md', '# 봇\n\n<!-- 사무실 지침 시작 -->\n\n## 사무실 지침(비서실장)\n\n- 옛 지침\n\n<!-- 사무실 지침 끝 -->\n')
  const kept = f2.get(SOUL_PATH)
  const { outcomes: refused } = await w2.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '총괄 팀장' })
  assert.deepEqual(refused.map((o) => o.ok), [false])
  assert.match(refused[0].message, /「비서실장」 봇이 이미 총괄 팀장입니다/)
  assert.equal(f2.get(SOUL_PATH), kept)
  await assert.rejects(w2.request('soul.preview', { bot: '개발팀장', role: '총괄 팀장' }), /이미 총괄 팀장/)
  // 팀원은 그대로 지정됨
  const { outcomes: member } = await w2.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀원' })
  assert.ok(member.every((o) => o.ok), JSON.stringify(member))
})

const REAPPLY_ANSWERS = {
  ...CLI_ANSWERS,
  'bot list': { bots: [...(CLI_ANSWERS['bot list'] as { bots: object[] }).bots, { id: 'b3', name: '원격봇', agent: 'claude', server: { name: 'studio', on: 'remote' } }] }
}
const OLD_MEMBER = `${SOUL_TEXT}\n<!-- 사무실 지침 시작 -->\n\n## 사무실 지침(팀원)\n\n- 옛 줄\n\n<!-- 사무실 지침 끝 -->\n\n뒤 주인 글\n`

test('지침 다시 적용: 미리보기로 나눠 보이고, 확인해야 이 컴퓨터 봇의 구간만 다시 씀(같으면 쓰지도 백업하지도 않음)', async () => {
  const { worker, files, writes, backups } = await start([], REAPPLY_ANSWERS, NO_STATE, TEST_PROFILE, DATA, OLD_MEMBER)
  const plan = await worker.request('guide.reapply.preview', { bot: null })
  const by = new Map(plan.rows.map((r) => [r.name, r]))
  assert.equal(by.get('개발팀장')?.status, 'change')
  assert.equal(by.get('개발팀장')?.role, '팀원')
  // 비서실장은 이 컴퓨터에 홈이 없음
  assert.equal(by.get('비서실장')?.status, 'skip')
  // 0.9.36 플러그인 key를 모르면 다른 컴퓨터 봇에는 보내지 않음
  assert.equal(by.get('원격봇')?.status, 'skip')
  assert.match(by.get('원격봇')!.reason, /플러그인 key를 몰라/)
  assert.deepEqual(writes, [])

  const outcomes = await worker.request('guide.reapply.apply', { planId: plan.id })
  assert.ok(outcomes.every((o) => o.ok), JSON.stringify(outcomes))
  const after = files.get(SOUL_PATH)!
  assert.ok(after.startsWith(SOUL_TEXT) && after.endsWith('\n\n뒤 주인 글\n'))
  assert.match(after, /새 워커는 Claude를 먼저 씀/)
  assert.equal(after.includes('옛 줄'), false)
  assert.deepEqual(backups, [OLD_MEMBER])

  // 이미 같으면 쓰지도 백업하지도 않음
  const same = await worker.request('guide.reapply.preview', { bot: '개발팀장' })
  assert.deepEqual(same.rows.map((r) => r.status), ['same'])
  assert.match((await worker.request('guide.reapply.apply', { planId: same.id }))[0].message, /다시 쓸 봇이 없습니다/)
  assert.equal(backups.length, 1)
  assert.equal(writes.length, 1)
  // 한 번 쓴 미리보기와 없는 봇은 거절
  await assert.rejects(worker.request('guide.reapply.apply', { planId: plan.id }), /미리보기가 오래되었거나 없습니다/)
  await assert.rejects(worker.request('guide.reapply.preview', { bot: '원격봇' }), /봇을 찾지 못했습니다/)
})

test('지침 다시 적용: 미리보기 뒤 파일이 바뀌거나 guides.json이 없으면 쓰지 않음', async () => {
  const { worker, files, writes } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, OLD_MEMBER)
  const plan = await worker.request('guide.reapply.preview', { bot: '개발팀장' })
  files.set(SOUL_PATH, OLD_MEMBER + '주인이 더한 줄\n')
  const [refused] = await worker.request('guide.reapply.apply', { planId: plan.id })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /SOUL.md가 바뀌었/)
  assert.deepEqual(writes, [])

  const { worker: w2, writes: writes2 } = await start([], CLI_ANSWERS, NO_STATE, null, DATA, OLD_MEMBER)
  const none = await w2.request('guide.reapply.preview', { bot: '개발팀장' })
  assert.equal(none.rows[0].status, 'skip')
  assert.match(none.rows[0].reason, /guides\.json/)
  await w2.request('guide.reapply.apply', { planId: none.id })
  assert.deepEqual(writes2, [])
})

/** 0.9.37 자동 다시 적용 시험: 바꿀 수 있는 지침 문안과 30초 주기 일 */
async function autoStart(settings: Record<string, boolean> = {}, soulText = OLD_MEMBER) {
  let profile: OfficeProfile | null = TEST_PROFILE
  let tick: () => Promise<void> = async () => {}
  const started = await start([], REAPPLY_ANSWERS, NO_STATE, TEST_PROFILE, DATA, soulText, {
    deps: { profile: async () => profile, autoTick: (t) => void (tick = t) },
    host: { settings }
  })
  return { ...started, tick: () => tick(), setProfile: (next: OfficeProfile | null) => void (profile = next) }
}

test('0.9.37 자동 다시 적용: 처음 켜면 바뀔 봇만 다시 쓰고 알림 하나, 같은 문안은 다시 보지 않으며 문안이 바뀌면 다시 씀', async () => {
  const { worker, host, files, writes, backups, tick, setProfile } = await autoStart()
  await tick()
  assert.equal(writes.length, 1)
  assert.deepEqual(backups, [OLD_MEMBER])
  assert.match(files.get(SOUL_PATH)!, /새 워커는 Claude를 먼저 씀/)
  const [note] = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(note.title, '지침 다시 적용')
  assert.match(note.body, /1개 다시 씀, 0개 이미 같음, 1개 건너뜀/)
  const last = await worker.request('guide.reapply.auto')
  assert.equal(last?.written, 1)
  // 다른 컴퓨터 봇은 자동 적용 대상이 아님(그 컴퓨터가 스스로 처리)
  assert.deepEqual(last?.rows.map((r) => [r.name, r.status]), [['개발팀장', 'written'], ['비서실장', 'skip']])

  await tick()
  assert.equal(writes.length, 1)
  assert.equal(host.callsOf('notifications.show').length, 1)

  // 문안이 바뀌면 다시 씀
  const sections = TEST_PROFILE.sections!.map((sec, i) => (i === 0 ? { ...sec, member: [...sec.member, '- 새로 더한 줄'] } : sec))
  setProfile({ ...TEST_PROFILE, sections })
  await tick()
  assert.equal(writes.length, 2)
  assert.match(files.get(SOUL_PATH)!, /새로 더한 줄/)
})

test('0.9.37 자동 다시 적용: 모두 이미 같으면 알림 없이 기억만, 꺼져 있거나 문안을 못 읽으면 쓰지도 기억하지도 않음', async () => {
  // 버튼으로 먼저 맞춘 뒤 자동 적용: 이미 같음이라 쓰지 않고 알리지 않음
  const same = await autoStart()
  const plan = await same.worker.request('guide.reapply.preview', { bot: '개발팀장' })
  await same.worker.request('guide.reapply.apply', { planId: plan.id })
  await same.tick()
  assert.equal(same.writes.length, 1)
  assert.deepEqual(same.host.callsOf('notifications.show'), [])
  assert.equal((await same.worker.request('guide.reapply.auto'))?.same, 1)

  const off = await autoStart({ autoReapplyGuides: false })
  await off.tick()
  assert.deepEqual(off.writes, [])
  assert.equal(await off.worker.request('guide.reapply.auto'), null)

  // 쓰는 중이라 JSON이 깨진 파일(profile null): 쓰지 않고 다음 확인 때 다시 봄
  const broken = await autoStart()
  broken.setProfile(null)
  await broken.tick()
  assert.deepEqual(broken.writes, [])
  assert.equal(await broken.worker.request('guide.reapply.auto'), null)
  broken.setProfile(TEST_PROFILE)
  await broken.tick()
  assert.equal(broken.writes.length, 1)
})

test('0.9.37 자동 다시 적용: 쓰다 실패한 봇은 알리고, 같은 문안으로 다시 시도하지 않음', async () => {
  let tries = 0
  const soul: Deps['soul'] = {
    home: async (botId) => (botId === 'b2' ? '/home/me/.orca/bots/bot-1' : null),
    read: async () => OLD_MEMBER,
    write: async () => {
      tries++
      throw new Error('쓰기 거절')
    },
    backup: async () => {}
  }
  let tick: () => Promise<void> = async () => {}
  const { worker, host } = await start([], REAPPLY_ANSWERS, NO_STATE, TEST_PROFILE, DATA, OLD_MEMBER, { deps: { soul, autoTick: (t) => void (tick = t) } })
  await tick()
  assert.equal(tries, 1)
  const [note] = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.match(note.body, /0개 다시 씀, 0개 이미 같음, 1개 건너뜀, 1개 실패/)
  const last = await worker.request('guide.reapply.auto')
  assert.equal(last?.rows.find((r) => r.name === '개발팀장')?.status, 'failed')
  await tick()
  assert.equal(tries, 1)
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
})

test('봇 설정: 하는 일·지침·모델을 저장 한 번에', async () => {
  const { worker, calls, files } = await start()
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual([d.purpose, d.guide, d.agent], ['주인 글', null, 'claude'])
  const { outcomes: out } = await worker.request('bot.save', { bot: '개발팀장', model: 'claude-opus-5-5', effort: 'high', purpose: '플러그인을 만듭니다.', guide: '팀원' })
  assert.ok(out.every((o) => o.ok), JSON.stringify(out))
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--model', 'claude-opus-5-5', '--effort', 'high'])
  const soul = files.get(SOUL_PATH)!
  assert.match(soul, /^# 개발팀장\n\n플러그인을 만듭니다\.\n/)
  assert.match(soul, /<!-- 사무실 지침 시작 -->/)
  const again = await worker.request('bot.read', { bot: '개발팀장' })
  assert.equal(again.guide, '팀원')
  assert.equal(again.role, '팀원')
  assert.match(files.get(SOUL_PATH)!, /## 사무실 지침\(팀원\)/)
  // 팀장(lead) 지침은 새로 지정하지 못하고 SOUL.md도 그대로 둠
  const kept = files.get(SOUL_PATH)
  const { outcomes: lead } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀장' as never })
  assert.deepEqual(lead.map((o) => [o.ok, /새로 지정할 수 없습니다/.test(o.message)]), [[false, true]])
  assert.equal(files.get(SOUL_PATH), kept)
  // 같은 값이면 바꿀 것 없음
  const { outcomes: same } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: '플러그인을 만듭니다.', guide: 'keep' })
  assert.deepEqual(same.map((o) => o.message), ['바꿀 것이 없습니다.'])
})

test('봇 추가: 대상 봇이 없으면 만드는 법을 알리고 아무것도 쓰지 않음', async () => {
  const { worker, files } = await start()
  const form = await worker.request('bot.template', { source: '개발팀장' })
  const before = new Map(files)
  await assert.rejects(worker.request('bot.copy', { ...form, name: '디자인팀장' }), /Orca에서 이 이름으로 봇을 먼저 만든/)
  assert.deepEqual([...files.keys()], [...before.keys()])
})

test('백업: 내보내기(비밀값 줄 뺌) → 비교 → 고른 것 적용(복구 지점) → 복구 지점 가져오기로 되돌림', async () => {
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
  assert.equal(slash(done.message), `내보냈습니다: ${dir} (비밀값처럼 보인 1곳 뺌)`)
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

  // 0.9.2: 되돌리는 방법은 결과 줄에 적힌 복구 지점을 백업 탭 「가져오기」로 고르는 것
  const point = outcomes.at(-1)!
  assert.equal(point.name, '복구 지점')
  const pointDir = slash(point.message.split(': ').at(-1)!)
  assert.ok(pointDir.startsWith('/home/me/.orca/hossam-orcaboard/restore-points/'))
  const back = await confirmBots(worker, await worker.request('backup.inspect', { path: pointDir }))
  const soulBack = back.items.find((i) => i.name === '개발팀장' && i.what === 'SOUL.md')!
  const undone = await worker.request('backup.apply', { planId: back.id, keys: [soulBack.key] })
  assert.ok(undone.every((o) => o.ok), JSON.stringify(undone))
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT + '다른 컴퓨터에서 고친 줄\n')
  assert.equal(calls.some((c) => c.includes('remove') || c.includes('rm') || c.includes('delete')), false)
})

test('백업 폴더 기억: 내보내기에 성공한 폴더만 저장하고, 같은 폴더(~ 포함)나 미리보기만으로는 바꾸지 않음', async () => {
  const { worker } = await start()
  // 미리보기만 하면 저장하지 않음
  await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/other' })
  assert.equal((await worker.request('backup.read')).dir, '')
  const first = await worker.request('backup.previewExport', { dir: '~/Dropbox/hom' })
  assert.equal((await worker.request('backup.export', { planId: first.id })).length, 2)
  assert.equal(slash((await worker.request('backup.read')).dir), '/home/me/Dropbox/hom')
  // 설정이 ~로 적혀 있어도 같은 폴더면 그대로 둠
  await worker.request('backup.setDir', { dir: '~/Dropbox/hom' })
  const again = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  assert.equal((await worker.request('backup.export', { planId: again.id })).length, 1)
  assert.equal((await worker.request('backup.read')).dir, '~/Dropbox/hom')
  // 다른 폴더로 내보내면 그 폴더로 바뀜
  const other = await worker.request('backup.previewExport', { dir: '/home/me/Sync/hom' })
  await worker.request('backup.export', { planId: other.id })
  assert.equal(slash((await worker.request('backup.read')).dir), '/home/me/Sync/hom')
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

test('워커 정리: 끝난 워커만 놓아주고 상태를 completed로', async () => {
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
})

test('봇 아바타: 이름으로 홈을 찾아 그림을 읽고, 없으면 null', async () => {
  const { worker, files } = await start()
  files.set('/home/me/.orca/bots/bot-1/bot.json', JSON.stringify({ id: 'b2', avatar: '🦊' }))
  assert.deepEqual(await worker.request('office.avatar.read', { bot: '개발팀장' }), { emoji: '🦊' })
  assert.equal(await worker.request('office.avatar.read', { bot: '비서실장' }), null)
  assert.equal(await worker.request('office.avatar.read', { bot: '없는 봇' }), null)
})

test('봇 설정 0.5.0: Orca 실제 모델·강도·항목 수, SOUL.md 편집과 지침 없음을 저장 한 번에', async () => {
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
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀원' })
  const withBlock = files.get(SOUL_PATH)!
  const { outcomes: out } = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'none', soul: withBlock + '\n덧붙인 줄\n' })
  assert.equal(out.length, 1, JSON.stringify(out))
  const soul = files.get(SOUL_PATH)!
  assert.ok(!/지침 시작/.test(soul))
  assert.match(soul, /덧붙인 줄/)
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
  const saved = await worker.request('bot.save', { bot: '개발팀장', model: 'claude-sonnet-5-5', effort: 'low', purpose: null, guide: '팀원' })
  // 저장 결과에 저장 뒤 상세가 함께 옴(패널은 다시 읽지 않고 이 값을 씀)
  assert.deepEqual(saved.failed, [])
  assert.deepEqual([saved.detail?.model, saved.detail?.effort, saved.detail?.guide], ['claude-sonnet-5-5', 'low', '팀원'])
  const d = await worker.request('bot.read', { bot: '개발팀장' })
  assert.deepEqual([d.model, d.effort, d.guide], ['claude-sonnet-5-5', 'low', '팀원'])
  const card = (await worker.request('org.read')).bots.find((b) => b.name === '개발팀장')!
  assert.deepEqual([card.model, card.effort, card.role, d.role], ['claude-sonnet-5-5', 'low', '팀원', '팀원'])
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
  const bad = await worker.request('bot.save', { bot: '개발팀장', model: 'claude-sonnet-5-5', effort: 'medium', purpose: null, guide: '팀원' })
  assert.deepEqual(bad.failed, ['model'])
  assert.deepEqual([bad.detail?.model, bad.detail?.guide], ['claude-opus-5-5', '팀원'])
  // 옛 안내로 바꿔 둠: 안내만 다르면 쓰지 않음
  const OLD = '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 지침 탭에서 반영하세요. -->'
  files.set(SOUL_PATH, files.get(SOUL_PATH)!.replace(/<!-- 이 구간은[^\n]*-->/, OLD))
  const n = writes.length
  const keep = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀원' })
  assert.deepEqual(keep.outcomes.map((o) => o.message), ['바꿀 것이 없습니다.'])
  assert.equal(writes.length, n)
  // 편집 글을 바꿔 저장하면 안내도 새 문구로
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: 'keep', soul: files.get(SOUL_PATH)! + '\n덧붙인 줄\n' })
  assert.ok(!files.get(SOUL_PATH)!.includes('지침 탭'))
  assert.match(files.get(SOUL_PATH)!, /Hossam OrcaBoard 조직 탭/)
})

test('지침 문안 파일이 없으면 이미 있는 지침 구간을 예시 문안으로 덮지 않음', async () => {
  const { worker, files, writes } = await start([], CLI_ANSWERS, NO_STATE, null)
  const block = '<!-- HOM 지침 시작 -->\n<!-- 안내 -->\n\n## 사무실 지침(팀장)\n\n- 주인이 쓴 지침\n\n<!-- HOM 지침 끝 -->'
  files.set(SOUL_PATH, `${SOUL_TEXT}\n${block}\n`)
  const before = files.get(SOUL_PATH)
  const saved = await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '총괄 팀장' })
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
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀원' })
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

test('0.8.0 봇 도구: 고른 것만 Orca 명령으로 넘김. 0.9.2 둘러보기 요청은 없음', async () => {
  const { worker, calls } = await start([], DETAIL_ANSWERS)
  await assert.rejects(worker.request('bot.lookAround', { bot: '개발팀장', on: true, every: 'every-2h', weekdaysOnly: null, focus: '' }))
  assert.equal(calls.some((c) => c[1] === 'look-around'), false)
  assert.equal((await worker.request('bot.tools.add', { bot: '개발팀장', source: 'https://mcp.example/x', name: 'x' })).ok, true)
  assert.deepEqual(calls.at(-1), ['bot', 'tools', 'add', 'https://mcp.example/x', '--bot', '개발팀장', '--name', 'x'])
  assert.equal((await worker.request('bot.tools.rm', { bot: '개발팀장', name: 'docs' })).ok, true)
  assert.deepEqual(calls.at(-1), ['bot', 'tools', 'rm', 'docs', '--bot', '개발팀장'])
})

test('0.8.0 백업: guides.json을 settings/guides.json으로 담고, 복원은 이 컴퓨터 경로에', async () => {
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
})

const OLD_BLOCK = '<!-- HOM 지침 시작 -->\n<!-- 안내 -->\n\n## 사무실 지침(팀장)\n\n- 주인이 쓴 지침\n\n<!-- HOM 지침 끝 -->'

test('0.8.9 켤 때: 옛 구간 표시 두 줄만 새 표시로 바꾸고 원본 사본을 남김', async () => {
  const old = `${SOUL_TEXT}\n${OLD_BLOCK}\n뒤 글\n`
  const { host, files, backups } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, old)
  assert.equal(files.get(SOUL_PATH), `${SOUL_TEXT}\n${OLD_BLOCK.replace('HOM 지침 시작', '사무실 지침 시작').replace('HOM 지침 끝', '사무실 지침 끝')}\n뒤 글\n`)
  assert.deepEqual(backups, [old])
  // 저장소 표시가 남아 다시 켜도 하지 않음
  assert.equal(host.data().storage.soulMarkers, 1)
})

test('0.8.9 켤 때: 새 표시·표시 없음·한 쌍이 아닌 SOUL.md는 그대로 둠', async () => {
  for (const soul of [`${SOUL_TEXT}\n<!-- 사무실 지침 시작 -->\n가\n<!-- 사무실 지침 끝 -->\n`, SOUL_TEXT, `${SOUL_TEXT}\n${OLD_BLOCK}\n${OLD_BLOCK}\n`, `${SOUL_TEXT}\n<!-- HOM 지침 시작 -->\n`]) {
    const { files, writes, backups } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, soul)
    assert.equal(files.get(SOUL_PATH), soul)
    assert.deepEqual([writes, backups], [[], []])
  }
})

test('0.8.9 옛 표시가 든 SOUL.md에 지침을 다시 적용하면 새 표시로 씀', async () => {
  // 켤 때 바꾸기를 이미 한 뒤(예: 그 뒤 옛 파일을 되살림)를 흉내 냄
  const { worker, files } = await start()
  files.set(SOUL_PATH, `${SOUL_TEXT}\n${OLD_BLOCK}\n`)
  const plan = await worker.request('soul.preview', { bot: '개발팀장', role: '팀원' })
  assert.equal(plan.mode, 'replace')
  assert.equal((await worker.request('soul.apply', { planId: plan.id })).ok, true)
  const soul = files.get(SOUL_PATH)!
  assert.ok(soul.includes('<!-- 사무실 지침 시작 -->') && soul.includes('<!-- 사무실 지침 끝 -->'))
  assert.equal(soul.includes('HOM'), false)
})

test('0.9.2 자료 폴더: 옛 폴더가 남았거나 옮기지 못하면 알림 한 번, 옮긴 것은 알리지 않음', async () => {
  const both = { ...DATA, outcome: 'both' as const, message: '옛 자료 폴더 /home/me/.orca/hossam-office-manager가 남아 있습니다.' }
  const first = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, both)
  assert.deepEqual(first.host.callsOf('notifications.show'), [{ title: 'OrcaBoard 자료 폴더', body: both.message }])
  const moved = { ...DATA, outcome: 'moved' as const, message: '자료 폴더를 옮겼습니다.' }
  const second = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, moved)
  assert.deepEqual(second.host.callsOf('notifications.show'), [])
})

// ── 0.9.0 복구할 때 대상 봇 고르기 ─────────────────────────────

/** 다른 컴퓨터(studio)의 백업: 이 컴퓨터에서 내보낸 것의 봇 이름 앞에 [1팀]을 붙이고 개발팀장 파일을 바꿈. 옛 폴더 모양으로 둠 */
async function teamBackup(worker: Worker, fs: Awaited<ReturnType<typeof start>>['fs'], files: Record<string, string>, extraBots: string[] = [], projects: object[] = []) {
  const plan = await worker.request('backup.previewExport', { dir: '/home/me/Dropbox/hom' })
  const [done] = await worker.request('backup.export', { planId: plan.id })
  const inside = await unzip((await fs.read(`/home/me/Dropbox/hom/${done.name}`))!)
  const manifest = JSON.parse(new TextDecoder().decode(inside.get('manifest.json')!))
  const office = JSON.parse(new TextDecoder().decode(inside.get('office.json')!))
  const tag = (name: string) => `[1팀] ${name}`
  office.bots = office.bots.map((b: { name: string }) => ({ ...b, name: tag(b.name) }))
  for (const extra of extraBots) office.bots.push({ name: extra, folder: extra, agent: 'claude', model: null, effort: null, files: [] })
  office.projects.push(...projects)
  office.automations = office.automations.map((a: { bot: string | null }) => ({ ...a, bot: a.bot ? tag(a.bot) : null }))
  const botFiles = new Map([...inside].filter(([k]) => k !== 'office.json' && k !== 'manifest.json'))
  for (const [rel, text] of Object.entries(files)) botFiles.set(`bots/개발팀장/${rel}`, new TextEncoder().encode(text))
  const bundle = makeBundle('hom-backup-studio-20261216-0900', office, botFiles, { hom: manifest.hom, orca: manifest.orca, computer: 'studio', os: 'darwin', at: NOW, removed: {}, skipped: [] })
  return writeBundle(fs, '/home/me/Dropbox/hom', bundle)
}

const choose = (restore: { bots: { source: string }[] }, picks: Record<string, { mode: 'append' | 'overwrite' | 'new' | 'skip'; target?: string; newName?: string }>) =>
  restore.bots.map((b) => ({ source: b.source, mode: picks[b.source]?.mode ?? ('skip' as const), target: picks[b.source]?.target ?? null, newName: picks[b.source]?.newName ?? null }))

test('0.9.0 복구: 이름이 다른 컴퓨터의 봇은 추천하지 않고 주인이 고르며, 확인 전에는 적용하지 않고, 이어쓰기를 두 번 해도 중복이 없음', async () => {
  const { worker, files, fs } = await start()
  const dir = await teamBackup(worker, fs, { 'SOUL.md': '# [1팀] 개발팀장\n\n1팀 글\n', 'MEMORY.md': '# Memory\n- 첫 사실\n- 1팀 사실\n', 'memory/note.md': '1팀 메모\n' })
  files.set(`${HOME1}/memory/note.md`, '2팀 메모\n')
  const restore = await worker.request('backup.inspect', { path: dir })
  const dev = restore.bots.find((b) => b.source === '[1팀] 개발팀장')!
  // 0.9.5 이름이 똑같은 봇이 없어 추천하지 않음(이름을 잘라 맞추지 않음). 확인 전에는 적용하지 않음
  assert.deepEqual([dev.recommended, dev.mode, dev.target, restore.confirmed], [null, 'skip', null, false])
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

test('0.9.55 복구: 홈 폴더 밖 프로젝트는 폴더를 짝지으면 등록할 수 있고, 짝짓기만으로는 아무것도 쓰지 않음', async () => {
  const { worker, files, fs } = await start()
  const dir = await teamBackup(worker, fs, {}, [], [{ name: 'app', home: null, path: 'D:\\work\\app', kind: 'folder', remote: null, hidden: false }])
  files.set('/mnt/work/app/a.txt', 'x')
  const plan = await worker.request('backup.inspect', { path: dir })
  assert.deepEqual([plan.outside, plan.folders], [['D:\\work\\'], []])
  const row = (items: typeof plan.items) => items.find((i) => i.name === 'app')!
  assert.deepEqual([row(plan.items).status, row(plan.items).selectable], ['manual', false])
  const before = JSON.stringify([...files])
  const next = await worker.request('backup.folders', { planId: plan.id, folders: [{ from: 'D:\\work\\', to: '/mnt/work' }] })
  assert.deepEqual([row(next.items).status, row(next.items).selectable], ['new', true])
  assert.equal(JSON.stringify([...files]), before)
  await assert.rejects(worker.request('backup.folders', { planId: next.id, folders: [{ from: 'D:\\work\\', to: 'work' }] }), /전체 경로/)
})

test('0.9.0 복구: 덮어쓰기는 이름을 두고 SOUL.md·기억을 백업 내용으로(자기 이름은 대상 이름으로)', async () => {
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

// ── 0.9.36 다른 컴퓨터 봇의 지침 다시 적용 ─────────────────────────

const KEY = 'me.board'
const SELF_A = '0123456789abcdef'
const SELF_B = 'fedcba9876543210'
const NUMBERS = { warn5h: 80, warnWeekly: 90, workerLimit: 0 }
const B_STATE: GuideState = {
  at: NOW - 60_000,
  self: SELF_B,
  receive: true,
  numbers: NUMBERS,
  bots: [{ id: 'b3', name: '원격봇', role: '팀원', hash: '00112233aabbccdd', skip: null }],
  reads: [SELF_A]
}
const logsOf = (...lines: string[]) => ({ lines: lines.map((line) => ({ line })) })

/** 보내는 쪽(A). 원격봇(b3)은 서버 remote에 있음 */
async function sender(state: GuideState | null) {
  allowOwnLogs(KEY)
  const answers: Record<string, unknown> = { ...REAPPLY_ANSWERS, 'plugin logs': logsOf(...(state ? [guideStateLines(state)![0]] : [])) }
  const started = await start([], answers, NO_STATE, TEST_PROFILE, DATA, OLD_MEMBER, { deps: { pluginKey: KEY }, host: { storage: { guideSelf: SELF_A } } })
  return { ...started, answers }
}

test('원격 지침 다시 적용(보내는 쪽): 상태 줄로 바뀜·같음을 미리 보이고, 확인하면 요청 줄을 남기고 결과 줄을 읽음', async () => {
  const { worker, answers, writes } = await sender(B_STATE)
  const plan = await worker.request('guide.reapply.preview', { bot: null })
  const remote = plan.rows.find((r) => r.name === '원격봇')!
  assert.equal(remote.status, 'change')
  assert.equal(remote.role, '팀원')
  assert.equal(remote.computer, 'studio')

  const outcomes = await worker.request('guide.reapply.apply', { planId: plan.id })
  assert.ok(outcomes.some((o) => o.name === 'studio · 요청' && o.ok), JSON.stringify(outcomes))
  // 이 컴퓨터 봇(개발팀장)만 이 컴퓨터에서 씀
  assert.equal(writes.length, 1)
  const asks = worker.logs.filter((line) => line.startsWith(ASK_TAG)).map((line) => JSON.parse(line.slice(ASK_TAG.length)))
  assert.equal(asks.length, 1)
  assert.equal(asks[0].to, SELF_B)
  assert.equal(asks[0].from, SELF_A)
  assert.deepEqual(asks[0].bots, ['b3'])
  assert.deepEqual(asks[0].sections, TEST_PROFILE.sections)

  const [waiting] = await worker.request('guide.reapply.remote')
  assert.equal(waiting.state, 'sent')
  // 다른 설치(self)가 남긴 같은 번호의 결과는 받지 않음
  answers['plugin logs'] = logsOf(doneLine({ id: asks[0].id, at: NOW, from: SELF_A, state: 'done', outcomes: [] }))
  assert.equal((await worker.request('guide.reapply.remote'))[0].state, 'sent')
  answers['plugin logs'] = logsOf(guideStateLines(B_STATE)![0], doneLine({ id: asks[0].id, at: NOW, from: SELF_B, state: 'done', outcomes: [{ name: '원격봇 · SOUL.md', ok: true, message: '다시 썼습니다.' }] }))
  const [settled] = await worker.request('guide.reapply.remote')
  assert.equal(settled.state, 'done')
  assert.equal(settled.computer, 'studio')
  assert.deepEqual(settled.outcomes.map((o) => o.ok), [true])
})

test('원격 지침 다시 적용(보내는 쪽): 이미 같음·옛 판·한쪽 연결·받기 꺼짐은 보내지 않음', async () => {
  const sameHash = expectedHash('팀원', NUMBERS, TEST_PROFILE.sections!)
  const cases: [GuideState | null, RegExp | 'same'][] = [
    [{ ...B_STATE, bots: [{ ...B_STATE.bots[0], hash: sameHash }] }, 'same'],
    [null, /옛 판/],
    [{ ...B_STATE, reads: [] }, /한쪽 연결/],
    [{ ...B_STATE, receive: false }, /받기」 설정이 꺼져/],
    [{ ...B_STATE, bots: [{ id: 'b3', name: '원격봇', role: null, hash: null, skip: '사무실 지침 구간 표시가 없습니다.' }] }, /구간 표시가 없습니다/]
  ]
  for (const [state, want] of cases) {
    const { worker } = await sender(state)
    const plan = await worker.request('guide.reapply.preview', { bot: null, remoteId: 'b3' })
    assert.equal(plan.rows.length, 1)
    if (want === 'same') assert.equal(plan.rows[0].status, 'same')
    else {
      assert.equal(plan.rows[0].status, 'skip')
      assert.match(plan.rows[0].reason, want)
    }
    await worker.request('guide.reapply.apply', { planId: plan.id })
    assert.equal(worker.logs.filter((line) => line.startsWith(ASK_TAG)).length, 0)
  }
})

/** 받는 쪽(B). 개발팀장(b2)이 이 컴퓨터 봇이고, 서버 remote(보낸 컴퓨터)의 기록에 요청이 있음 */
async function receiver(asks: string[], settings: Record<string, boolean> = {}, guides: string | null = '{"version":1,"note":"내 메모","sections":[],"policy":{"notes":["그대로"]}}') {
  allowOwnLogs(KEY)
  let tick: () => Promise<void> = async () => {}
  const answers: Record<string, unknown> = { ...REAPPLY_ANSWERS, 'plugin logs': logsOf(...asks) }
  const started = await start([], answers, NO_STATE, TEST_PROFILE, DATA, OLD_MEMBER, {
    deps: { pluginKey: KEY, remoteTick: (t) => void (tick = t) },
    host: { storage: { guideSelf: SELF_B }, settings }
  })
  if (guides !== null) started.files.set(GUIDES_PATH, guides)
  return { ...started, answers, tick: () => tick() }
}

const askFor = (patch: Partial<{ at: number; bots: string[]; id: string }> = {}) =>
  askLines({ id: 'r-test-1', at: NOW - 60_000, from: SELF_A, to: SELF_B, bots: ['b2'], ...patch }, TEST_PROFILE.sections!)!
const doneOf = (logs: readonly string[]) => logs.filter((line) => line.startsWith(DONE_TAG)).map(parseDone)

test('원격 지침 다시 적용(받는 쪽): guides.json의 sections만 바꾸고 백업한 뒤 봇 구간을 다시 쓰고, 같은 요청은 다시 처리하지 않음', async () => {
  const { worker, tick, files, writes, backups } = await receiver(askFor())
  await tick()
  const [done] = doneOf(worker.logs)
  assert.equal(done?.state, 'done')
  assert.equal(done?.from, SELF_B)
  assert.ok(done!.outcomes.every((o) => o.ok), JSON.stringify(done!.outcomes))
  const guides = JSON.parse(files.get(GUIDES_PATH)!)
  assert.deepEqual(guides.sections, TEST_PROFILE.sections)
  assert.equal(guides.note, '내 메모')
  assert.deepEqual(guides.policy, { notes: ['그대로'] })
  const saved = [...files.keys()].filter((path) => path.startsWith(`${DATA.dir}/backups/guides/`))
  assert.equal(saved.length, 1)
  assert.match(files.get(saved[0])!, /내 메모/)
  assert.equal(writes.length, 1)
  assert.deepEqual(backups, [OLD_MEMBER])
  assert.match(files.get(SOUL_PATH)!, /새 워커는 Claude를 먼저 씀/)
  // 상태 줄도 남김
  assert.ok(worker.logs.some((line) => line.startsWith('orcaboard-guide/1 ')))

  await tick()
  assert.equal(doneOf(worker.logs).length, 1)
  assert.equal(writes.length, 1)
})

test('원격 지침 다시 적용(받는 쪽): 받기 꺼짐·시간 초과·더 새 요청 적용됨·틀린 요청은 쓰지 않음', async () => {
  const off = await receiver(askFor(), { receiveGuides: false })
  await off.tick()
  assert.equal(doneOf(off.worker.logs)[0]?.state, 'off')
  assert.deepEqual(off.writes, [])

  const late = await receiver(askFor({ at: NOW - 31 * 60_000 }))
  await late.tick()
  assert.equal(doneOf(late.worker.logs)[0]?.state, 'expired')
  assert.deepEqual(late.writes, [])

  const [line] = askFor()
  const value = JSON.parse(line.slice(ASK_TAG.length))
  const forged = ASK_TAG + JSON.stringify({ ...value, sections: [{ title: '보고', chief: [], member: ['몰래 바꾼 줄'] }] })
  const bad = await receiver([forged])
  await bad.tick()
  assert.equal(doneOf(bad.worker.logs)[0]?.state, 'invalid')
  assert.deepEqual(bad.writes, [])

  // 새 요청을 먼저 적용한 뒤 늦게 온 옛 요청
  const order = await receiver(askFor({ id: 'r-new', at: NOW - 60_000 }))
  await order.tick()
  order.answers['plugin logs'] = logsOf(...askFor({ id: 'r-new', at: NOW - 60_000 }), ...askFor({ id: 'r-old', at: NOW - 120_000 }))
  await order.tick()
  assert.deepEqual(doneOf(order.worker.logs).map((d) => [d?.id, d?.state]), [['r-new', 'done'], ['r-old', 'older']])
})

// ── 0.9.40 총괄 팀장의 조직 직접 설정 ─────────────────────────────

const CHIEF_SOUL = OLD_MEMBER.replace('사무실 지침(팀원)', '사무실 지침(총괄 팀장)')
const CHAT = 'chat-chief'
const MEMBER_PATH = '/home/me/.orca/bots/bot-2/SOUL.md'
const NO_CHANGE: OrgSet = { role: null, purpose: null, soul: null, model: null, effort: null }
type OrgCommand = Parameters<NonNullable<Deps['orgCommand']>>[0]

/** 개발팀장(b2)이 총괄 팀장, 비서실장(b1)이 지침 구간 없는 봇, 원격봇(b3)은 서버 remote에 있음 */
async function chief(state: OrgState | null = null, answers: Record<string, unknown> = {}) {
  allowOwnLogs(KEY)
  let command: OrgCommand = async () => null
  const all: Record<string, unknown> = {
    ...REAPPLY_ANSWERS,
    'bot chats': { chats: [{ id: CHAT }, { id: 'chat-closed', closed: true }] },
    'plugin logs': logsOf(...(state ? [orgStateLines(state)![0]] : [])),
    ...answers
  }
  const started = await start([], all, NO_STATE, TEST_PROFILE, DATA, CHIEF_SOUL, {
    deps: { pluginKey: KEY, orgCommand: (handle) => void (command = handle) },
    host: { storage: { guideSelf: SELF_A } }
  })
  started.homes.set('b1', '/home/me/.orca/bots/bot-2')
  started.files.set(MEMBER_PATH, SOUL_TEXT)
  const call = (name: string, input: Record<string, unknown> = {}, session: unknown = CHAT) => command(session, name, input) as Promise<any>
  return { ...started, answers: all, call }
}

const ORG_B: OrgState = { at: NOW - 60_000, self: SELF_B, receive: true, guides: true, bots: [{ id: 'b3', role: null, hash: hashText(SOUL_TEXT), model: null, effort: null }], reads: [SELF_A] }

test('0.9.40 조직 설정 명령: 총괄 팀장 봇의 열린 대화에서 부른 것만 받음', async () => {
  const { call } = await chief()
  for (const session of [null, '', 'chat-other', 'chat-closed']) await assert.rejects(call('list', {}, session), /총괄 팀장 봇이 자기 대화에서/)
  const { bots } = await call('list')
  assert.deepEqual(bots.map((b: any) => [b.name, b.computer, b.role]), [['비서실장', null, '그 밖'], ['개발팀장', null, '총괄 팀장'], ['원격봇', 'studio', null]])
})

test('0.9.40 조직 설정 명령: 미리보기는 쓰지 않고, 적용은 계획마다 한 번만 백업한 뒤 씀', async () => {
  const { call, files, writes, backups } = await chief()
  const plan = await call('preview', { bot: '비서실장', set: { role: '팀원', purpose: '일정 정리' } })
  assert.deepEqual(plan.problems, [])
  assert.deepEqual(plan.rows.map((r: any) => [r.item, r.after]), [['역할', '팀원'], ['하는 일', '일정 정리']])
  assert.deepEqual(writes, [])
  const { outcomes, request } = await call('apply', { plan: plan.plan })
  assert.equal(request, null)
  assert.ok(outcomes.length > 0 && outcomes.every((o: any) => o.ok), JSON.stringify(outcomes))
  assert.deepEqual(writes, [MEMBER_PATH])
  assert.deepEqual(backups, [SOUL_TEXT])
  assert.match(files.get(MEMBER_PATH)!, /일정 정리[\s\S]*사무실 지침\(팀원\)/)
  await assert.rejects(call('apply', { plan: plan.plan }), /다시 미리보기/)
})

test('0.9.40 조직 설정 명령: 총괄 팀장 역할, 지침 구간을 바꾼 글, 본 뒤에 바뀐 파일은 쓰지 않음', async () => {
  const { call, files, writes } = await chief()
  await assert.rejects(call('preview', { bot: '비서실장', set: { role: '총괄 팀장' } }), /사용자가 그 컴퓨터의 조직 탭/)
  const demote = await call('preview', { bot: '개발팀장', set: { role: '팀원' } })
  assert.equal(demote.plan, null)
  assert.match(demote.problems.join(), /총괄 팀장의 역할은/)
  const block = await call('preview', { bot: '비서실장', set: { soul: CHIEF_SOUL } })
  assert.equal(block.plan, null)
  assert.match(block.problems.join(), /지침 구간이 바뀌/)

  const plan = await call('preview', { bot: '비서실장', set: { purpose: '일정 정리' } })
  files.set(MEMBER_PATH, `${SOUL_TEXT}새 줄\n`)
  const { outcomes } = await call('apply', { plan: plan.plan })
  assert.deepEqual(outcomes.map((o: any) => o.ok), [false])
  assert.match(outcomes[0].message, /다시 미리보기/)
  assert.deepEqual(writes, [])
})

test('0.9.40 원격 조직 설정(보내는 쪽): 「그 밖」 봇을 팀원으로 바꾸는 요청을 보내고 결과를 읽음', async () => {
  const { call, worker, answers, writes } = await chief(ORG_B)
  const plan = await call('preview', { bot: '원격봇', set: { role: '팀원' } })
  assert.deepEqual(plan.problems, [])
  assert.deepEqual(plan.rows, [{ item: '역할', before: '그 밖', after: '팀원' }])
  const { request } = await call('apply', { plan: plan.plan })
  assert.equal(request.state, 'sent')
  const [sent] = packetsFor([...worker.logs], ORG_ASK_TAG, SELF_A, SELF_B)
  assert.deepEqual(sent.value, { kind: 'set', bot: 'b3', base: { hash: hashText(SOUL_TEXT), model: null, effort: null }, set: { ...NO_CHANGE, role: '팀원' } })
  assert.deepEqual(writes, [])

  const done = packLines(ORG_DONE_TAG, { id: request.id, at: NOW, from: SELF_B, to: SELF_A }, { state: 'done', outcomes: [{ name: '원격봇', ok: true, message: '저장했습니다.' }], soul: null })!
  answers['plugin logs'] = logsOf(orgStateLines(ORG_B)![0], ...done)
  const { requests } = await call('result', { id: request.id })
  assert.equal(requests[0].state, 'done')
  assert.deepEqual(requests[0].outcomes.map((o: any) => o.ok), [true])
})

test('0.9.40 원격 조직 설정(보내는 쪽): 옛 판·한쪽 연결·받기 꺼짐·총괄 팀장·보지 않은 글은 보내지 않음', async () => {
  const cases: [OrgState | null, RegExp][] = [
    [null, /0\.9\.40 이상/],
    [{ ...ORG_B, reads: [] }, /한쪽 연결/],
    [{ ...ORG_B, receive: false }, /설정이 꺼져/]
  ]
  for (const [state, want] of cases) await assert.rejects((await chief(state)).call('preview', { bot: 'b3', set: { role: '팀원' } }), want)
  const boss = await (await chief({ ...ORG_B, bots: [{ ...ORG_B.bots[0], role: '총괄 팀장' }] })).call('preview', { bot: 'b3', set: { role: 'none' } })
  assert.equal(boss.plan, null)
  const blind = await (await chief(ORG_B)).call('preview', { bot: 'b3', set: { soul: SOUL_TEXT } })
  assert.equal(blind.plan, null)
  assert.match(blind.problems.join(), /show --soul/)
})

/** 받는 쪽(B). 개발팀장(b2)에게 온 요청을 처리한 결과를 돌려줌 */
async function orgReceiver(soulText: string, make: (now: OrgState['bots'][number]) => OrgAskBody, { at = NOW - 60_000, settings = {} as Record<string, boolean> } = {}) {
  allowOwnLogs(KEY)
  let tick: () => Promise<void> = async () => {}
  const answers: Record<string, unknown> = { ...REAPPLY_ANSWERS, 'plugin logs': logsOf() }
  const started = await start([], answers, NO_STATE, TEST_PROFILE, DATA, soulText, {
    deps: { pluginKey: KEY, remoteTick: (t) => void (tick = t) },
    host: { storage: { guideSelf: SELF_B }, settings }
  })
  await tick()
  const state = latestOrgState([...started.worker.logs])!
  const lines = packLines(ORG_ASK_TAG, { id: 'o-0123456789abcdef', at, from: SELF_A, to: SELF_B }, make(state.bots.find((b) => b.id === 'b2')!))!
  answers['plugin logs'] = logsOf(orgStateLines({ ...ORG_B, self: SELF_A, bots: [], reads: [SELF_B] })![0], ...lines)
  await tick()
  await tick()
  const done = packetsFor([...started.worker.logs], ORG_DONE_TAG, SELF_B, SELF_A).map((p) => parseDoneBody(p.value)!)
  return { ...started, state, done }
}
const setAsk = (set: Partial<OrgSet>, base: Partial<OrgState['bots'][number]> = {}) => (now: OrgState['bots'][number]): OrgAskBody => {
  const { hash, model, effort } = { ...now, ...base }
  return { kind: 'set', bot: 'b2', base: { hash, model, effort }, set: { ...NO_CHANGE, ...set } }
}

test('0.9.40 원격 조직 설정(받는 쪽): 구간 없는 봇을 팀원으로 바꾸고, 같은 요청은 한 번만 처리함', async () => {
  const { state, done, writes, backups, files } = await orgReceiver(SOUL_TEXT, setAsk({ role: '팀원' }))
  assert.equal(state.receive, true)
  assert.equal(state.bots[0].role, null)
  assert.equal(done.length, 1)
  assert.equal(done[0].state, 'done')
  assert.ok(done[0].outcomes.length > 0 && done[0].outcomes.every((o) => o.ok), JSON.stringify(done[0]))
  assert.equal(done[0].soul, null)
  assert.equal(writes.length, 1)
  assert.deepEqual(backups, [SOUL_TEXT])
  assert.match(files.get(SOUL_PATH)!, /사무실 지침\(팀원\)/)
})

test('0.9.40 원격 조직 설정(받는 쪽): 받기 꺼짐·늦은 요청·다른 해시·총괄 팀장은 쓰지 않고, SOUL.md는 달라고 할 때만 보냄', async () => {
  const off = await orgReceiver(SOUL_TEXT, () => ({ kind: 'read', bot: 'b2' }), { settings: { receiveOrg: false } })
  assert.deepEqual([off.state.receive, off.done[0].state, off.done[0].soul], [false, 'off', null])
  const late = await orgReceiver(SOUL_TEXT, setAsk({ role: '팀원' }), { at: NOW - 31 * 60_000 })
  assert.equal(late.done[0].state, 'expired')
  const moved = await orgReceiver(SOUL_TEXT, setAsk({ role: '팀원' }, { hash: hashText('다른 글') }))
  assert.match(moved.done[0].outcomes[0].message, /바뀌어 쓰지 않았습니다/)
  const boss = await orgReceiver(CHIEF_SOUL, setAsk({ role: 'none' }))
  assert.match(boss.done[0].outcomes[0].message, /총괄 팀장의 역할은/)
  for (const one of [off, late, moved, boss]) assert.deepEqual(one.writes, [])
  const read = await orgReceiver(SOUL_TEXT, () => ({ kind: 'read', bot: 'b2' }))
  assert.equal(read.done[0].soul, SOUL_TEXT)
})

// ── 백업·복구 지점의 비밀값과 이름이 같은 봇 ────────────────────────
// 비밀값은 모두 지어낸 것

const DROPBOX = '/home/me/Dropbox/hom'
const REMOTE_TWIN = { id: 'b9', name: '개발팀장', agent: 'codex', server: { name: 'Studio', on: 'env-1' } }
const withBots = (...bots: object[]) => ({ ...CLI_ANSWERS, 'bot list': { bots } })
const LOCAL_BOTS = (CLI_ANSWERS['bot list'] as { bots: object[] }).bots
const decode = (data: Uint8Array) => new TextDecoder().decode(data)

/** 내보내고 zip 경로와 안의 글을 돌려줌 */
async function exportZip({ worker, fs }: Pick<Awaited<ReturnType<typeof start>>, 'worker' | 'fs'>) {
  const plan = await worker.request('backup.previewExport', { dir: DROPBOX })
  const [done] = await worker.request('backup.export', { planId: plan.id })
  assert.equal(done.ok, true, done.message)
  const path = `${DROPBOX}/${done.name}`
  const inside = new Map([...(await unzip((await fs.read(path))!))].map(([rel, data]) => [rel, decode(data)]))
  return { plan, done, path, inside, office: JSON.parse(inside.get('office.json')!) }
}

const inspectAll = async (worker: Worker, path: string, mode: 'append' | 'overwrite' = 'overwrite') => confirmBots(worker, await worker.request('backup.inspect', { path }), mode)
const applyAll = async (worker: Worker, restore: { id: string; items: { key: string; selectable: boolean; group: string }[] }) =>
  worker.request('backup.apply', { planId: restore.id, keys: restore.items.filter((i) => i.selectable && i.group !== '자동화').map((i) => i.key) })

test('백업의 비밀값: 나뉜 도구 인자·주소·한국어 줄·지침 문안·프롬프트의 값이 zip과 미리보기에 남지 않고, 뺀 곳을 알림', async () => {
  const secrets = ['Zq8vN2mK4xW7', 'Hj5tR9pL3cY6', 'Pd7wB3nV8kM2', 'Qr4sF6gT1zX9', 'Wm9bC5yH2jN7', 'Lk3xD8vP6tR4', 'Vn6cJ1qS9wF5', 'Tb2hG7mZ4rK8', 'Xy1uE9aB5oQ3']
  const answers = {
    ...CLI_ANSWERS,
    'mcp list': {
      servers: [
        { name: 'split', command: 'npx', args: ['srv', '--api-key', secrets[0], '--port', '8080'] },
        { name: 'path', url: `https://user:${secrets[1]}@mcp.example.com/v1/s/${secrets[2]}/mcp?key=${secrets[3]}` }
      ]
    },
    'bot tools': { own: [{ name: 'joined', detail: `npx srv --token ${secrets[4]}` }] },
    'automations list': { automations: [{ id: 'a1', name: '점검', prompt: `아침 점검\n관리자 암호는 ${secrets[5]}입니다\n끝`, bot: { botId: 'b2', runsIn: 'new' } }] }
  }
  const s = await start([], answers)
  s.files.set(SOUL_PATH, `# 개발팀장\n\n주인 글\n- 비밀번호: ${secrets[6]}\n- 비밀번호는 묻지 않음\n`)
  s.files.set(GUIDES_PATH, JSON.stringify({ version: 1, sections: [{ title: '접속', chief: [`토큰은 ${secrets[7]}`, '토큰은 묻지 않음'], member: [] }], policy: { notes: [`공용 암호: ${secrets[8]}`] } }))
  const { plan, inside, office } = await exportZip(s)
  const all = [...inside.values(), JSON.stringify(plan)].join('\n')
  for (const secret of secrets) assert.ok(!all.includes(secret), secret)
  assert.equal(inside.get('bots/개발팀장/SOUL.md'), '# 개발팀장\n\n주인 글\n- 비밀번호는 묻지 않음\n')
  assert.deepEqual(JSON.parse(inside.get('settings/guides.json')!).sections[0].chief, ['토큰은 묻지 않음'])
  assert.equal(office.automations[0].prompt, '아침 점검\n끝')
  // 남은 인자로 무엇을 다시 넣어야 하는지 알 수 있음
  assert.equal(office.tools[0].command, 'npx srv --api-key <값 뺌> --port 8080')
  assert.equal(office.tools[1].url, 'https://mcp.example.com/v1/s/<값 뺌>/mcp')
  assert.equal(plan.removedByFile['bots/개발팀장/SOUL.md'], 1)
  assert.equal(plan.removedByFile['settings/guides.json'], 2)
  assert.equal(plan.removedByFile['자동화 「점검」 프롬프트'], 1)
  assert.equal(plan.removedByFile['도구 「split」'], 1)
  assert.equal(plan.removed, Object.values(plan.removedByFile).reduce((a, b) => a + b, 0))
})

test('비밀값이 든 파일의 복원: 바뀐 것이 없으면 같음, 덮어써도 이 컴퓨터의 비밀값 줄은 남고 비교 화면에는 가려서 보임', async () => {
  const s = await start()
  const { worker, files } = s
  const soul = '# 개발팀장\n\n## 접속\n\n- 비밀번호: Zq8vN2mK4xW7\n- 서버는 studio\n'
  files.set(SOUL_PATH, soul)
  files.set(MEMORY_PATH, '# Memory\n- 토큰: Hj5tR9pL3cY6\n- 첫 사실\n')
  files.set(GUIDES_PATH, '{"version":1,"sections":[{"title":"접속","chief":["암호: Pd7wB3nV8kM2","한 줄"],"member":[]}]}')
  const { path } = await exportZip(s)
  const status = (plan: { items: { what: string; status: string }[] }, what: string) => plan.items.find((i) => i.what === what)?.status
  const same = await inspectAll(worker, path)
  for (const what of ['SOUL.md', 'MEMORY.md', '지침 문안·조직 정책']) assert.equal(status(same, what), 'same', what)

  files.set(SOUL_PATH, soul.replace('studio', 'macbook'))
  files.set(MEMORY_PATH, '# Memory\n- 토큰: Hj5tR9pL3cY6\n- 새 사실\n')
  files.set(GUIDES_PATH, files.get(GUIDES_PATH)!.replace('한 줄', '고친 줄'))
  const guides = files.get(GUIDES_PATH)
  const changed = await inspectAll(worker, path)
  for (const secret of ['Zq8vN2mK4xW7', 'Hj5tR9pL3cY6', 'Pd7wB3nV8kM2']) assert.ok(!JSON.stringify(changed).includes(secret), secret)
  assert.match(changed.items.find((i) => i.what === 'SOUL.md')!.note, /비밀값.*1곳/)
  // 줄이 빠진 guides.json은 지금 파일을 저절로 덮지 않음
  assert.equal(status(changed, '지침 문안·조직 정책'), 'manual')
  assert.ok((await applyAll(worker, changed)).every((o) => o.ok))
  assert.equal(files.get(SOUL_PATH), soul)
  assert.ok(files.get(MEMORY_PATH)!.includes('- 토큰: Hj5tR9pL3cY6'))
  assert.equal(s.calls.some((c) => c[1] === 'memory' && c.join().includes('Hj5tR9pL3cY6')), false)
  assert.equal(files.get(GUIDES_PATH), guides)
})

test('스킬 스크립트: 비밀값 줄이 빠진 파일은 저절로 쓰지 않고 알리며, 비밀값이 아닌 코드는 그대로 담김', async () => {
  const s = await start()
  const { worker, files } = s
  const run = `${HOME1}/skills/x/run.py`
  const ok = `${HOME1}/skills/x/ok.py`
  const okText = 'import os\ntoken = os.environ["API_TOKEN"]\npassword = get_password()\n'
  files.set(run, 'def go():\n    token = "Zq8vN2mK4xW7"\n    return token\n')
  files.set(ok, okText)
  const { inside, path } = await exportZip(s)
  assert.equal(inside.get('bots/개발팀장/skills/x/ok.py'), okText)
  assert.ok(!inside.get('bots/개발팀장/skills/x/run.py')!.includes('Zq8vN2mK4xW7'))
  assert.equal((await inspectAll(worker, path)).items.find((i) => i.what === 'skills/x')!.status, 'same')

  // 지금 파일이 다르거나 없으면 손으로 해야 함으로만 알리고 쓰지 않음. 온전한 파일은 그대로 복원
  for (const now of ['token = "Hj5tR9pL3cY6"\n', null]) {
    if (now === null) files.delete(run)
    else files.set(run, now)
    files.set(ok, '# 고침\n')
    const plan = await inspectAll(worker, path)
    const item = plan.items.find((i) => i.what === 'skills/x/run.py')!
    assert.deepEqual([item.status, item.selectable], ['manual', false])
    assert.match(item.note, /비밀값/)
    assert.ok((await applyAll(worker, plan)).every((o) => o.ok))
    assert.equal(files.get(run) ?? null, now)
    assert.equal(files.get(ok), okText)
  }
})

test('복구 지점: 원본 그대로 되돌아가고 본인만 읽는 폴더에 두며, 백업 폴더 안이면 비밀값을 뺌', async () => {
  const s = await start()
  const { worker, files } = s
  const { path } = await exportZip(s)
  const soul = '# 개발팀장\r\n\r\n- 비밀번호: Zq8vN2mK4xW7\r\n- 고친 글\r\n'
  const script = 'token = "Hj5tR9pL3cY6"\r\nrun(token)\r\n'
  files.set(SOUL_PATH, soul)
  files.set(`${HOME1}/skills/x/run.sh`, script)
  const out = await applyAll(worker, await inspectAll(worker, path))
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT.replace(/\n/g, '\r\n'))
  const point = slash(out.at(-1)!.message.split(': ').at(-1)!)
  assert.ok(s.locked.some((dir) => point.startsWith(dir)), JSON.stringify(s.locked))
  files.set(`${HOME1}/skills/x/run.sh`, '망가짐\n')
  const back = await inspectAll(worker, point)
  assert.ok(!JSON.stringify(back).includes('Zq8vN2mK4xW7'))
  assert.ok((await applyAll(worker, back)).every((o) => o.ok))
  assert.equal(files.get(SOUL_PATH), soul)
  assert.equal(files.get(`${HOME1}/skills/x/run.sh`), script)

  // 자료 폴더가 백업 폴더 안에 있으면 복구 지점도 함께 올라가므로 비밀값을 뺌
  await worker.request('backup.setDir', { dir: '/home/me/.orca' })
  files.set(SOUL_PATH, soul + '- 또 고침\r\n')
  const shared = await applyAll(worker, await inspectAll(worker, path))
  const inShared = slash(shared.at(-1)!.message.split(': ').at(-1)!)
  assert.match(shared.at(-1)!.message, /비밀값.*뺐습니다/)
  assert.ok([...files].filter(([k]) => k.startsWith(`${inShared}/`)).every(([, v]) => !v.includes('Zq8vN2mK4xW7')))
})

test('이름이 같은 다른 컴퓨터 봇이 있어도 이 컴퓨터 봇의 파일을 백업·복원하고, Orca에는 id로 가리킴', async () => {
  const s = await start([], withBots(...LOCAL_BOTS, REMOTE_TWIN))
  const { worker, files, calls } = s
  files.set(MEMORY_PATH, '# Memory\n- 첫 사실\n- 빠질 사실\n')
  const { office, path } = await exportZip(s)
  assert.deepEqual(office.bots.map((b: { name: string; folder: string }) => [b.name, b.folder]), [['비서실장', '비서실장'], ['개발팀장', '개발팀장']])
  assert.ok(office.bots[1].files.includes('SOUL.md'))
  files.set(SOUL_PATH, '# 바뀐 글\n')
  files.set(MEMORY_PATH, '# Memory\n- 첫 사실\n- 새 사실\n')
  const plan = await inspectAll(worker, path)
  assert.ok((await applyAll(worker, plan)).every((o) => o.ok))
  assert.equal(files.get(SOUL_PATH), SOUL_TEXT)
  assert.deepEqual(calls.filter((c) => c[1] === 'memory').at(-1), ['bot', 'memory', 'forget', '--bot', 'b2', '--fact', '- 새 사실'])
  await worker.request('bot.save', { bot: '개발팀장', model: 'claude-opus-5-5', effort: 'high', purpose: null, guide: 'keep' })
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1)!.slice(0, 4), ['bot', 'set', '--bot', 'b2'])
  // 원격 봇이 목록에서 먼저 나와도 같음
  const first = await start([], withBots(REMOTE_TWIN, ...LOCAL_BOTS))
  assert.ok((await exportZip(first)).inside.has('bots/개발팀장/SOUL.md'))
})

test('0.9.47까지의 백업: 이름이 겹쳐 파일을 잃은 봇도 zip 안의 파일을 찾아 복원하고 알림', async () => {
  const { worker, fs, files } = await start()
  const text = (value: string) => new TextEncoder().encode(value)
  const bot = (over: object) => ({ name: '개발팀장', folder: '개발팀장-2', agent: 'claude', model: null, effort: null, files: [], ...over })
  const settings = { warn5h: 80, warnWeekly: 90, workerLimit: 0, idleHours: 24, autoUnregister: false, autoRegister: false, protectedPaths: [] }
  const office = { formatVersion: 1, settings, policy: [], guides: [], bots: [bot({}), bot({ agent: 'codex' })], automations: [], projects: [], plugins: [], tools: [{ bot: null, name: 'old', url: null, command: 'npx srv --token Zq8vN2mK4xW7', transport: null }], connectors: [] }
  const old = makeBundle('hom-backup-old-20261201-0900', office as never, new Map([['bots/개발팀장/SOUL.md', text('# 개발팀장\n\n옛 글\n')]]), { hom: '0.3.0', orca: '', computer: 'old', os: 'darwin', at: NOW, removed: {}, skipped: [] })
  const plan = await inspectAll(worker, await writeBundle(fs, DROPBOX, old))
  assert.deepEqual(plan.bots.map((b) => [b.source, b.agent, b.target]), [['개발팀장', 'claude', '개발팀장']])
  assert.match(plan.versions.join(), /개발팀장.*이름이 같은/)
  assert.ok(!JSON.stringify(plan).includes('Zq8vN2mK4xW7'))
  assert.ok((await applyAll(worker, plan)).every((o) => o.ok))
  assert.equal(files.get(SOUL_PATH), '# 개발팀장\n\n옛 글\n')
})

test('다른 컴퓨터로 가는 글: SOUL.md 보기에서는 비밀값 줄을 빼고 알리며, 비밀값이 든 글과 지침 문안은 보내지 않음', async () => {
  const read = await orgReceiver(`${SOUL_TEXT}- 비밀번호: Zq8vN2mK4xW7\n`, () => ({ kind: 'read', bot: 'b2' }))
  assert.equal(read.done[0].soul, SOUL_TEXT)
  assert.match(read.done[0].outcomes[0].message, /비밀값.*1개를 빼고/)
  assert.ok(!read.worker.logs.join('\n').includes('Zq8vN2mK4xW7'))

  const { call } = await chief(ORG_B)
  const blocked = await call('preview', { bot: '원격봇', set: { purpose: '서버 암호는 Hj5tR9pL3cY6' } })
  assert.equal(blocked.plan, null)
  assert.match(blocked.problems.join(), /비밀값/)
})

test('UTF-8이 아닌 파일: 바이트 그대로 돌아오고, 비밀값이 있으면 담지 않고 알림. 옛 백업의 깨진 글자는 쓰지 않음', async () => {
  const s = await start()
  const { worker, fs } = s
  // 「가나」를 CP949로 적은 글
  const korean = new Uint8Array([0x23, 0x20, 0xb0, 0xa1, 0xb3, 0xaa, 0x0a])
  const utf16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...'password=Zq8vN2mK4xW7\n'].map((c) => c.charCodeAt(0))).buffer)])
  await fs.write(`${HOME1}/skills/x/old.bat`, korean)
  await fs.write(`${HOME1}/skills/x/key.txt`, utf16)
  const { plan, path } = await exportZip(s)
  assert.match(plan.skipped.join(), /skills\/x\/key\.txt \(비밀값/)
  await fs.write(`${HOME1}/skills/x/old.bat`, new TextEncoder().encode('바뀜\n'))
  assert.ok((await applyAll(worker, await inspectAll(worker, path))).every((o) => o.ok))
  assert.deepEqual([...(await fs.read(`${HOME1}/skills/x/old.bat`))!], [...korean])

  const { office } = await exportZip(s)
  const broken = new Map([['bots/개발팀장/skills/x/old.bat', new TextEncoder().encode('# \uFFFD\uFFFD\n')]])
  const old = makeBundle('hom-backup-old-20261201-0900', office, broken, { hom: '0.3.0', orca: '', computer: 'old', os: 'darwin', at: NOW, removed: {}, skipped: [] })
  const item = (await inspectAll(worker, await writeBundle(fs, DROPBOX, old))).items.find((i) => i.what === 'skills/x/old.bat')!
  assert.deepEqual([item.status, item.selectable], ['manual', false])
})

// ── 복원·백업의 같은 이름, 권한, 실패 ────────────────────────────

test('이름이 같은 자동화: 고른 것만 만들고, 담당 봇이 다른 것은 이미 있는 것으로 보지 않음', async () => {
  const auto = (id: string, botId: string, prompt: string) => ({ id, name: '아침 점검', prompt, rrule: 'FREQ=DAILY', bot: { botId, runsIn: 'new' } })
  const answers: Record<string, unknown> = { ...CLI_ANSWERS, 'automations list': { automations: [auto('a1', 'b1', '비서 일'), auto('a2', 'b2', '개발 일')] } }
  const s = await start([], answers)
  const { path } = await exportZip(s)
  // 이 컴퓨터에는 개발팀장의 것만 남아 있음
  const t = await start([], { ...answers, 'automations list': { automations: [auto('a2', 'b2', '개발 일')] } })
  await t.fs.write(path, (await s.fs.read(path))!)
  const plan = await inspectAll(t.worker, path)
  const autos = plan.items.filter((i) => i.group === '자동화')
  assert.deepEqual(autos.map((i) => i.status), ['new', 'same'])
  assert.equal(new Set(autos.map((i) => i.key)).size, 2)
  assert.match(autos[0].note, /이름이 같은 자동화가 이미 있습니다\(담당: 개발팀장\)/)
  await t.worker.request('backup.apply', { planId: plan.id, keys: [autos[0].key] })
  const made = t.calls.filter((c) => c[1] === 'create')
  assert.deepEqual(made.map((c) => [c[c.indexOf('--bot') + 1], c[c.indexOf('--prompt') + 1]]), [['비서실장', '비서 일']])
})

test('Orca가 빼지 못한 기억 줄은 뺐다고 하지 않음', async () => {
  const s = await start([], { ...CLI_ANSWERS, 'bot memory': { forgot: false } })
  const { path } = await exportZip(s)
  s.files.set(MEMORY_PATH, '# Memory\n- 첫 사실\n- 나중 사실\n')
  const out = (await applyAll(s.worker, await inspectAll(s.worker, path))).find((o) => o.name.includes('MEMORY.md'))!
  assert.equal(out.ok, false)
  assert.match(out.message, /1줄을 Orca가 빼지 못해/)
})

test('실행 권한이 있던 스크립트는 백업·복원과 설정 복사 뒤에도 실행할 수 있음', async () => {
  const s = await start()
  const run = `${HOME1}/skills/x/run.sh`
  s.files.set(run, '#!/bin/sh\necho 1\n')
  s.files.set(`${HOME1}/skills/x/SKILL.md`, '설명\n')
  s.executables.add(run)
  const { path } = await exportZip(s)
  s.files.delete(run)
  s.executables.clear()
  assert.ok((await applyAll(s.worker, await inspectAll(s.worker, path))).every((o) => o.ok))
  assert.deepEqual([...s.executables], [run])
  // 다른 봇으로 복사
  const home2 = '/home/me/.orca/bots/bot-2'
  s.homes.set('b1', home2)
  s.files.set(`${home2}/bot.json`, '{"id":"b1"}')
  const form = await s.worker.request('bot.template', { source: '개발팀장' })
  await s.worker.request('bot.copy', { ...form, name: '비서실장' })
  assert.ok(s.executables.has(`${home2}/skills/x/run.sh`))
  assert.ok(!s.executables.has(`${home2}/skills/x/SKILL.md`))
})

test('이름을 바꿔 복원해도 스킬의 코드 글자는 바뀌지 않음', async () => {
  const s = await start()
  const code = 'const 개발팀장 = load("개발팀장")\n'
  s.files.set(`${HOME1}/skills/x/run.js`, code)
  s.files.set(`${HOME1}/skills/x/SKILL.md`, '개발팀장이 부름\n')
  const { path } = await exportZip(s)
  const home2 = '/home/me/.orca/bots/bot-2'
  s.homes.set('b1', home2)
  s.files.set(`${home2}/bot.json`, '{"id":"b1"}')
  const plan = await s.worker.request('backup.inspect', { path })
  const choices = plan.bots.map((b) => (b.source === '개발팀장' ? { source: b.source, mode: 'overwrite' as const, target: '비서실장', newName: null } : { source: b.source, mode: 'skip' as const, target: null, newName: null }))
  await applyAll(s.worker, await s.worker.request('backup.bots', { planId: plan.id, choices }))
  assert.equal(s.files.get(`${home2}/skills/x/run.js`), code)
  assert.equal(s.files.get(`${home2}/skills/x/SKILL.md`), '비서실장이 부름\n')
})

test('자동 내보내기가 실패하면 다음 확인 때 다시 하고, 같은 까닭은 한 번만 알림', async () => {
  let ticks: { export: () => Promise<void> } | undefined
  const s = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, SOUL_TEXT, {
    host: { settings: { backupDir: DROPBOX, autoExportHours: 24 } },
    deps: { hourTicks: (t) => void (ticks = t) }
  })
  const write = s.fs.writeNew
  s.fs.writeNew = async () => {
    throw new Error('ENOSPC')
  }
  await ticks!.export()
  await ticks!.export()
  assert.equal((await s.worker.request('backup.read')).lastAuto, null)
  assert.equal(s.host.calls.filter((c) => c.method === 'notifications.show').length, 1)
  s.fs.writeNew = write
  await ticks!.export()
  assert.equal((await s.worker.request('backup.read')).lastAuto, NOW)
})

test('켤 때의 자동 내보내기 확인은 자동 작업을 맡았는지 정해진 뒤에 함', async () => {
  let leading = false
  let settle = () => {}
  const leaderReady = new Promise<void>((resolve) => (settle = resolve))
  const s = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, SOUL_TEXT, {
    host: { settings: { backupDir: DROPBOX, autoExportHours: 24 } },
    deps: { timers: true, leader: () => leading, leaderReady }
  })
  try {
    leading = true
    settle()
    for (let i = 0; i < 100 && (await s.worker.request('backup.read')).lastAuto === null; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal((await s.worker.request('backup.read')).lastAuto, NOW)
  } finally {
    deactivate()
  }
})

test('자동 등록 해제는 숨긴 프로젝트를 건드리지 않음', async () => {
  let ticks: { idle: () => Promise<void> } | undefined
  const { calls } = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, SOUL_TEXT, {
    host: { settings: { autoUnregister: true } },
    deps: { hourTicks: (t) => void (ticks = t) }
  })
  await ticks!.idle()
  const done = calls.filter((c) => c[1] === 'setup-delete').map((c) => c.join(' '))
  assert.equal(done.length, 1)
  assert.match(done[0], /r-old/)
})

test('워커 기록이 여러 쪽이면 끝까지 읽어 보호·사용량·정리에 씀', async () => {
  const ws = 'r-old::/home/me/orca/old/w1'
  const pages: Record<string, unknown> = {
    '': { workers: [], nextCursor: 'p2' },
    p2: { workers: [{ workspace: ws, liveness: 'live', host: 'local', state: 'running', dispatchId: 'd1' }, { workspace: 'r-busy::/home/me/orca/busy-app/w1', liveness: 'exited', state: 'succeeded', terminalState: 'open', dispatchId: 'd2', host: 'local' }], nextCursor: null }
  }
  const { worker } = await start([], {
    ...CLI_ANSWERS,
    'worktree ps': { worktrees: [{ worktreeId: 'r-busy::/home/me/orca/busy-app/w1', repoId: 'r-busy', path: '/home/me/orca/busy-app/w1', status: 'idle' }] },
    'orchestration worker-list': (args: string[]) => pages[args[args.indexOf('--cursor') + 1] === undefined || !args.includes('--cursor') ? '' : args[args.indexOf('--cursor') + 1]]
  })
  assert.match((await worker.request('projects.read')).rows.find((r) => r.id === 'r-old')!.protections.join(), /일하는 워커 1개/)
  assert.equal((await worker.request('office.usage.read')).workers, 1)
  assert.deepEqual((await worker.request('cleanup.read')).map((r) => r.unreleased), [['d2']])
})

test('워커 목록이 한 Run으로 좁혀져도 모든 Run의 워커로 보호·사용량·정리를 보고, 다 읽지 못하면 등록 해제하지 않음', async () => {
  const ws = 'r-old::/home/me/orca/old-notes/w1'
  const old = { workspace: ws, liveness: 'live', state: 'running', dispatchId: 'd1', host: 'local' }
  let broken = false
  let ticks: { idle: () => Promise<void> } | undefined
  const { worker, calls } = await start(
    [],
    {
      ...CLI_ANSWERS,
      'worktree ps': { worktrees: [{ worktreeId: ws, repoId: 'r-old', path: '/home/me/orca/old-notes/w1', status: 'idle' }] },
      'orchestration run-list': { runs: [{ id: 'run_empty' }, { id: 'run_old' }], nextCursor: null },
      'orchestration worker-list': (args: string[]) => {
        const run = args[args.indexOf('--run') + 1]
        if (!args.includes('--run')) return { workers: [], scope: { run: 'run_empty', source: 'bound' } }
        if (broken && run === 'run_old') throw new Error('거절됨')
        return { workers: run === 'run_old' ? [old] : [], scope: { run, source: 'flag' } }
      }
    },
    NO_STATE, TEST_PROFILE, DATA, SOUL_TEXT,
    { host: { settings: { autoUnregister: true } }, deps: { hourTicks: (t) => void (ticks = t) } }
  )
  const removed = () => calls.filter((c) => c[1] === 'setup-delete')
  assert.match((await worker.request('projects.read')).rows.find((r) => r.id === 'r-old')!.protections.join(), /일하는 워커 1개/)
  assert.equal((await worker.request('office.usage.read')).workers, 1)
  assert.deepEqual((await worker.request('cleanup.read')).map((r) => [r.ok, r.reason]), [[false, '일하는 워커']])
  await ticks!.idle()
  broken = true
  await ticks!.idle()
  assert.deepEqual(removed(), [])
  for (const read of ['projects.read', 'office.usage.read', 'cleanup.read'] as const) await assert.rejects(worker.request(read), /거절됨/)
  await assert.rejects(worker.request('cleanup.apply', { ids: [ws] }), /거절됨/)
})

test('SOUL.md나 지침 문안을 읽지 못하면 총괄 팀장을 정하거나 예시 문안으로 쓰지 않음', async () => {
  const s = await start([], CLI_ANSWERS, NO_STATE, null, DATA, SOUL_TEXT, {
    deps: {
      profile: async () => {
        throw new Error('EACCES')
      }
    }
  })
  await assert.rejects(s.worker.request('soul.preview', { bot: '개발팀장', role: '팀원' }), /guides\.json\)을 읽지 못해/)
  const u = await start([], CLI_ANSWERS, NO_STATE, TEST_PROFILE, DATA, SOUL_TEXT, {
    deps: {
      soul: {
        home: async (id) => `/home/me/.orca/bots/${id === 'b2' ? 'bot-1' : 'bot-2'}`,
        read: async (path) => {
          if (slash(path).includes('bot-2')) throw new Error('EACCES')
          return SOUL_TEXT
        },
        write: async () => assert.ok(false, '쓰면 안 됨'),
        backup: async () => undefined
      }
    }
  })
  await assert.rejects(u.worker.request('soul.preview', { bot: '개발팀장', role: '총괄 팀장' }), /「비서실장」 봇의 SOUL\.md를 읽지 못해/)
})

test('자동화: 같은 AI에서 모델만 기본값으로 되돌려도 앞 모델이 남지 않음', async () => {
  const { worker, calls } = await start()
  const change = async (model: string | null) => {
    const plan = await worker.request('automations.preview', { ids: ['a1'], agent: 'claude', model, effort: null })
    return worker.request('changes.apply', { planId: plan.id })
  }
  await change('claude-sonnet-5-5')
  const [done] = await change(null)
  assert.equal(done.ok, true, done.message)
  const now = await worker.request('automations.preview', { ids: ['a1'], agent: 'claude', model: null, effort: null })
  assert.equal(now.rows[0].reason, '이미 같은 값')
  assert.deepEqual(calls.filter((c) => c[1] === 'edit').at(-1), ['automations', 'edit', 'a1', '--agent', 'claude'])
})

test('봇 모델·강도를 Orca 기본값으로 되돌림', async () => {
  const launches = new Map([['b2', { model: 'claude-opus-5-5', effort: 'high' }]])
  const { worker, calls } = await start([], CLI_ANSWERS, { launches: async () => launches, openItems: async () => null })
  const save = (model: string | null, effort: string | null) => worker.request('bot.save', { bot: '개발팀장', model, effort, purpose: null, guide: 'keep' })
  const first = await save('default', 'default')
  assert.equal(first.outcomes[0].ok, true, first.outcomes[0].message)
  assert.deepEqual(calls.filter((c) => c[1] === 'set').at(-1), ['bot', 'set', '--bot', '개발팀장', '--model', 'default', '--effort', 'default'])
  assert.deepEqual([first.detail?.model, first.detail?.effort], [null, null])
  // 이미 기본값이면 부르지 않음
  const count = calls.filter((c) => c[1] === 'set').length
  await save('default', null)
  assert.equal(calls.filter((c) => c[1] === 'set').length, count)
})

test('워커 정리: 답을 기다리는 에이전트가 있으면 두고, 봇이 맡긴 워크스페이스는 봇 홈으로 보지 않음', async () => {
  const at = (name: string) => `r-old::/home/me/orca/old-notes/${name}`
  const worker = (name: string) => ({ dispatchId: name, workspace: at(name), liveness: 'exited', state: 'succeeded', terminalState: 'active', host: 'local' })
  const space = (name: string, more: object) => ({ worktreeId: at(name), repoId: 'r-old', path: `/home/me/orca/old-notes/${name}`, displayName: name, workspaceStatus: 'in-review', status: 'inactive', ...more })
  const answers = {
    ...CLI_ANSWERS,
    'orchestration worker-list': { workers: [...['w1', 'w2', 'w3', 'w4'].map(worker), { ...worker('w5'), state: 'start_unknown' }, { ...worker('w6'), state: 'starting' }] },
    'worktree ps': {
      worktrees: [space('w1', { status: 'permission' }), space('w2', { bot: '개발팀장' }), space('w3', { bot: '개발팀장', botHome: true }), space('w4', { bot: '개발팀장', path: '/home/me/.orca/bots/bot-1' }), space('w5', {}), space('w6', {})]
    }
  }
  const { worker: app, calls } = await start([], answers)
  const rows = await app.request('cleanup.read')
  assert.deepEqual(rows.map((r) => [r.name, r.ok, r.reason]).sort(), [
    ['w1', false, '답을 기다리는 에이전트'],
    ['w2', true, ''],
    ['w3', false, '봇 홈'],
    ['w4', false, '봇 홈'],
    ['w5', false, '결과를 남기지 못하고 끝난 워커'],
    ['w6', false, '일하는 워커']
  ])
  // 정하지 않으면 Orca가 200줄까지만 준다
  assert.deepEqual(calls.find((c) => c[1] === 'ps')?.slice(2, 4), ['--limit', '10000'])
})

test('화면이 받았다고 알리지 않은 결과는 다시 연 화면에 한 번 보임', async () => {
  const { worker } = await start([], { ...CLI_ANSWERS, 'bot tools': {} })
  await worker.request('bot.save', { bot: '개발팀장', model: null, effort: null, purpose: null, guide: '팀원' })
  await worker.request('office.seen')
  assert.deepEqual((await worker.request('office.late')).done, [])
  await worker.request('bot.tools.add', { bot: '개발팀장', source: 'npx x', name: null })
  const late = await worker.request('office.late')
  assert.deepEqual([late.running, late.done.map((one) => [one.title, one.outcomes.length])], [[], [['도구 더하기', 1]]])
  assert.deepEqual((await worker.request('office.late')).done, [])
})
