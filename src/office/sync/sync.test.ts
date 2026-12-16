// 0.9.0 동기화 시험. 가상 컴퓨터 두세 대(메모리 파일)와 메모리 저장 위치로 돌린다. 실제 봇 폴더·Dropbox·Google Drive·GitHub은 쓰지 않는다.
// GitHub은 임시 폴더의 로컬 bare 저장소로, 공개 저장소 거부는 gh 결과를 가짜로 바꿔 시험한다.
import { assert, test } from 'orca/testing'
import { execFile } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashBytes, toBytes, toText } from '../backupfs'
import type { Run } from '../cli'
import type { RestoreStep } from '../protocol'
import { memoryFs } from '../testdata'
import { botKey, emptyConfig, pairBots, planSync, type LocalBot, type SyncConfig, type SyncState } from './engine'
import { merge3, mergeMemory } from './merge'
import { applyChanges, readBotFiles, syncOnce, type SyncOptions } from './runner'
import { DriveStore, FolderStore, GitStore, nodeStoreFs, parseManifest, privateRefusal, unpackSnapshot, validRepo, validSha, type StoreFs, type SyncStore, type Tool } from './store'

// ── 메모리 저장 위치 ─────────────────────────────────────────

function memoryStoreFs() {
  const files = new Map<string, Uint8Array>()
  let writes = 0
  const fs: StoreFs = {
    read: async (p) => files.get(p) ?? null,
    write: async (p, d) => {
      writes++
      files.set(p, d.slice())
    },
    list: async (dir) => [...new Set([...files.keys()].filter((k) => k.startsWith(dir + '/')).map((k) => k.slice(dir.length + 1).split('/')[0]))],
    remove: async (p) => void files.delete(p)
  }
  return { files, fs, writes: () => writes }
}

// ── 가상 컴퓨터 ──────────────────────────────────────────────

/** pair: 주인이 동기화 탭에서 고른 짝 이름(0.9.5부터 이름이 다르면 저절로 짝짓지 않음) */
type BotSpec = { id: string; name: string; folder: string; files: Record<string, string>; pair?: string }

function computer(id: string, name: string, bots: BotSpec[], shared: ReturnType<typeof memoryStoreFs>) {
  const root = `/${id}`
  const botsDir = `${root}/bots`
  const files = new Map<string, string>()
  for (const b of bots) {
    files.set(`${botsDir}/${b.folder}/bot.json`, JSON.stringify({ id: b.id, name: b.name }))
    for (const [rel, text] of Object.entries(b.files)) files.set(`${botsDir}/${b.folder}/${rel}`, text)
  }
  const fs = memoryFs(files)
  const calls: string[][] = []
  // Orca의 bot memory forget 흉내: 그 줄을 MEMORY.md에서 뺌
  const run: Run = async (args) => {
    calls.push(args)
    if (args[0] === 'bot' && args[1] === 'memory' && args[2] === 'forget') {
      const bot = bots.find((b) => b.name === args[args.indexOf('--bot') + 1]) as BotSpec
      const fact = args[args.indexOf('--fact') + 1]
      const path = `${botsDir}/${bot.folder}/MEMORY.md`
      files.set(path, (files.get(path) ?? '').split('\n').filter((l) => l.trim() !== fact).join('\n'))
      return { ok: true }
    }
    throw new Error(`예상하지 않은 명령: ${args.join(' ')}`)
  }
  const objects = new Map<string, Uint8Array>()
  const me = {
    id,
    files,
    fs,
    calls,
    botsDir,
    config: { ...emptyConfig(), pairs: Object.fromEntries(bots.filter((b) => b.pair).map((b) => [b.id, b.pair as string])) } as SyncConfig,
    state: { version: 1, computerId: id, bases: {}, lastPublished: null } as SyncState,
    steps: [] as RestoreStep[],
    store: new FolderStore('시험 폴더', '/shared', shared.fs, async () => true) as SyncStore,
    path: (bot: string, rel: string) => `${botsDir}/${(bots.find((b) => b.name === bot) as BotSpec).folder}/${rel}`,
    read: (bot: string, rel: string) => files.get(me.path(bot, rel)),
    write: (bot: string, rel: string, text: string) => void files.set(me.path(bot, rel), text),
    async localBots(): Promise<LocalBot[]> {
      const out: LocalBot[] = []
      for (const b of bots) {
        const home = `${botsDir}/${b.folder}`
        out.push({ id: b.id, name: b.name, home, files: await readBotFiles(fs, home, me.config.categories) })
      }
      return out
    },
    sync: (options: SyncOptions = {}) =>
      syncOnce(
        {
          me: { id, name, plugin: '0.9.0' },
          store: me.store,
          config: me.config,
          state: me.state,
          readLocal: async () => ({ bots: await me.localBots(), guides: null }),
          apply: async (changes) => {
            const r = await applyChanges(
              changes,
              {
                run,
                fs,
                botsDir,
                botIds: new Set(bots.map((b) => b.id)),
                pointDir: `${root}/points`,
                setSetting: async () => undefined,
                knownRepoIds: new Set(),
                guidesPath: `${root}/guides.json`,
                botRecord: () => null
              },
              `${root}/guides.json`
            )
            me.steps.push(...r.steps)
            return r
          },
          objects: { get: async (sha) => objects.get(sha) ?? null, put: async (sha, data) => void objects.set(sha, data) },
          saveState: async () => undefined,
          saveConfig: async () => undefined,
          now: () => 1_000
        },
        options
      ),
    /** 처음 맞추기를 확인함(고른 것이 없으면 모두 합치기) */
    async confirm(remoteId: string, choices: Record<string, 'merge' | 'mine' | 'theirs'> = {}) {
      return me.sync({ review: { remoteId, choices } })
    }
  }
  return me
}

const lines = (text: string | undefined) => (text ?? '').split('\n').filter((l) => l.trim() !== '')

/** 두 컴퓨터가 처음 맞추기를 마친 상태 */
async function pairUp(aBots: BotSpec[], bBots: BotSpec[]) {
  const shared = memoryStoreFs()
  const a = computer('mac-aaaa', 'macbook', aBots, shared)
  const b = computer('stu-bbbb', 'home-studio', bBots, shared)
  const first = await a.sync()
  assert.equal(first.status, 'ok')
  assert.equal(first.published, true)
  const preview = await b.sync()
  assert.equal(preview.plan?.reviews.length, 1)
  assert.equal(preview.applied.length, 0)
  await b.confirm('mac-aaaa')
  await a.confirm('stu-bbbb')
  await b.sync()
  return { shared, a, b }
}

// 두 컴퓨터의 이름이 달라 주인이 같은 짝 이름을 고른 봇
const dev = (tag: string, id: string, files: Record<string, string>): BotSpec => ({ id, name: `[${tag}] 개발팀장`, folder: `dev-${id}`, files, pair: '개발팀장' })

// ── 합치기 규칙 ──────────────────────────────────────────────

test('세 방향 합치기: 겹치지 않으면 합치고, 같은 곳을 다르게 고치면 충돌', () => {
  const base = 'a\nb\nc\nd\n'
  assert.deepEqual(merge3(base, 'a\nB\nc\nd\n', 'a\nb\nc\nD\n'), { ok: true, text: 'a\nB\nc\nD\n' })
  assert.deepEqual(merge3(base, 'a\nX\nc\nd\n', 'a\nY\nc\nd\n'), { ok: false })
  assert.deepEqual(merge3(base, 'a\nX\nc\nd\n', 'a\nX\nc\nd\n'), { ok: true, text: 'a\nX\nc\nd\n' })
  assert.deepEqual(mergeMemory('- x\n- y\n', '- x\n- y\n- mine\n', '- y\n- theirs\n'), { add: ['- theirs'], remove: ['- x'] })
})

// ── 가상 컴퓨터 ──────────────────────────────────────────────

test('처음 맞추기는 차이를 보여 주고 확인 전에는 바꾸지 않으며, 이름이 달라도 고른 짝으로 맞춘다', async () => {
  const shared = memoryStoreFs()
  const a = computer('mac-aaaa', 'macbook', [dev('2팀', 'a1', { 'SOUL.md': '나는 [2팀] 개발팀장이다.\n규칙 1\n', 'MEMORY.md': '- 공통\n- 맥북에서 배움\n' })], shared)
  const b = computer('stu-bbbb', 'home-studio', [dev('1팀', 'b1', { 'SOUL.md': '나는 [1팀] 개발팀장이다.\n규칙 1\n', 'MEMORY.md': '- 공통\n- 스튜디오에서 배움\n' })], shared)
  await a.sync()
  const preview = await b.sync()
  const review = preview.plan?.reviews[0]
  assert.equal(review?.remoteName, 'macbook')
  // 봇 자기 이름은 ⟦이 봇⟧으로 바꿔 견주므로 SOUL.md는 같고 MEMORY.md만 다름
  assert.deepEqual(review?.items.map((i) => i.rel), ['MEMORY.md'])
  assert.equal(b.read('[1팀] 개발팀장', 'MEMORY.md'), '- 공통\n- 스튜디오에서 배움\n')
  await b.confirm('mac-aaaa')
  assert.deepEqual(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')), ['- 공통', '- 스튜디오에서 배움', '- 맥북에서 배움'])
  await a.confirm('stu-bbbb')
  assert.deepEqual(new Set(lines(a.read('[2팀] 개발팀장', 'MEMORY.md'))), new Set(['- 공통', '- 맥북에서 배움', '- 스튜디오에서 배움']))
  // 저장 위치에는 봇 이름 대신 ⟦이 봇⟧
  const stored = [...shared.files.values()].map((d) => toText(d)).join('\n')
  assert.ok(!stored.includes('[1팀]') || stored.includes('"name": "[1팀] 개발팀장"'))
  assert.ok(stored.includes('나는 ⟦이 봇⟧이다.'))
  assert.equal(a.read('[2팀] 개발팀장', 'SOUL.md'), '나는 [2팀] 개발팀장이다.\n규칙 1\n')
})

test('양쪽에서 기억을 더하면 둘 다 남고, 다시 돌려도 겹치지 않는다', async () => {
  const { a, b } = await pairUp([dev('2팀', 'a1', { 'MEMORY.md': '- 공통\n' })], [dev('1팀', 'b1', { 'MEMORY.md': '- 공통\n' })])
  a.write('[2팀] 개발팀장', 'MEMORY.md', '- 공통\n- 맥북이 더함\n')
  b.write('[1팀] 개발팀장', 'MEMORY.md', '- 공통\n- 스튜디오가 더함\n')
  await a.sync()
  await b.sync()
  await a.sync()
  await b.sync()
  for (const [c, bot] of [[a, '[2팀] 개발팀장'], [b, '[1팀] 개발팀장']] as const) {
    const got = lines(c.read(bot, 'MEMORY.md'))
    assert.deepEqual(new Set(got), new Set(['- 공통', '- 맥북이 더함', '- 스튜디오가 더함']))
    assert.equal(got.length, 3)
  }
})

test('한쪽에서 지운 기억 줄은 다른 쪽에서도 Orca 명령(bot memory forget)으로 뺀다', async () => {
  const { a, b } = await pairUp([dev('2팀', 'a1', { 'MEMORY.md': '- 남길 줄\n- 지울 줄\n' })], [dev('1팀', 'b1', { 'MEMORY.md': '- 남길 줄\n- 지울 줄\n' })])
  a.write('[2팀] 개발팀장', 'MEMORY.md', '- 남길 줄\n')
  await a.sync()
  const r = await b.sync()
  assert.deepEqual(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')), ['- 남길 줄'])
  assert.ok(b.calls.some((c) => c.join(' ') === 'bot memory forget --bot [1팀] 개발팀장 --fact - 지울 줄'))
  assert.equal(r.applied.length, 1)
})

test('SOUL.md 같은 곳을 양쪽이 다르게 고치면 충돌로 두고, 이쪽 것을 고르면 저쪽이 따라온다', async () => {
  const soul = '규칙 1\n규칙 2\n규칙 3\n'
  const { a, b } = await pairUp([dev('2팀', 'a1', { 'SOUL.md': soul })], [dev('1팀', 'b1', { 'SOUL.md': soul })])
  a.write('[2팀] 개발팀장', 'SOUL.md', '규칙 1\n규칙 2(맥북)\n규칙 3\n')
  b.write('[1팀] 개발팀장', 'SOUL.md', '규칙 1\n규칙 2(스튜디오)\n규칙 3\n')
  await a.sync()
  const rb = await b.sync()
  const ra = await a.sync()
  assert.equal(rb.plan?.conflicts.length, 1)
  assert.equal(ra.plan?.conflicts.length, 1)
  // 양쪽 모두 그대로
  assert.equal(a.read('[2팀] 개발팀장', 'SOUL.md'), '규칙 1\n규칙 2(맥북)\n규칙 3\n')
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '규칙 1\n규칙 2(스튜디오)\n규칙 3\n')
  // 맥북에서 「이쪽 것」: 저쪽 내용을 맞춘 때로 삼고, 밀어낸 저쪽 해시를 올림
  const c = ra.plan?.conflicts[0]
  if (!c) throw new Error('충돌 없음')
  a.state.bases[c.remoteId][c.key] = c.theirs
  a.config.resolved[c.key] = c.theirs
  const after = await a.sync()
  assert.equal(after.plan?.conflicts.length, 0)
  await b.sync()
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '규칙 1\n규칙 2(맥북)\n규칙 3\n')
  // 겹치지 않는 고침은 합침
  a.write('[2팀] 개발팀장', 'SOUL.md', '규칙 0\n규칙 1\n규칙 2(맥북)\n규칙 3\n')
  b.write('[1팀] 개발팀장', 'SOUL.md', '규칙 1\n규칙 2(맥북)\n규칙 3\n규칙 4\n')
  await a.sync()
  await b.sync()
  await a.sync()
  assert.equal(a.read('[2팀] 개발팀장', 'SOUL.md'), '규칙 0\n규칙 1\n규칙 2(맥북)\n규칙 3\n규칙 4\n')
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '규칙 0\n규칙 1\n규칙 2(맥북)\n규칙 3\n규칙 4\n')
})

test('「이 컴퓨터만」 줄과 비밀값 줄은 올리지 않고, 합친 뒤에도 제자리에 남는다', async () => {
  const shared = memoryStoreFs()
  const soulA = '공통 규칙\n작업 폴더는 /Users/macbook/workspace\napi_key = sk-abcdefghijklmnopqrstuvwx\n끝\n'
  const a = computer('mac-aaaa', 'macbook', [dev('2팀', 'a1', { 'SOUL.md': soulA })], shared)
  const b = computer('stu-bbbb', 'home-studio', [dev('1팀', 'b1', { 'SOUL.md': '공통 규칙\n끝\n' })], shared)
  a.config.localOnly[botKey('개발팀장', 'SOUL.md')] = ['작업 폴더는 /Users/macbook/workspace']
  await a.sync()
  const stored = [...shared.files.values()].map((d) => toText(d)).join('\n')
  assert.ok(!stored.includes('/Users/macbook'))
  assert.ok(!stored.includes('sk-abcdef'))
  const preview = await b.sync()
  assert.equal(preview.plan?.reviews[0].items.length, 0)
  await b.confirm('mac-aaaa')
  await a.confirm('stu-bbbb')
  b.write('[1팀] 개발팀장', 'SOUL.md', '공통 규칙\n새 규칙\n끝\n')
  await b.sync()
  await a.sync()
  assert.equal(a.read('[2팀] 개발팀장', 'SOUL.md'), '공통 규칙\n작업 폴더는 /Users/macbook/workspace\napi_key = sk-abcdefghijklmnopqrstuvwx\n새 규칙\n끝\n')
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '공통 규칙\n새 규칙\n끝\n')
})

test('덜 받은 파일(해시가 맞지 않음)이 있으면 그 컴퓨터는 다음 차례로 미룬다', async () => {
  const { shared, a, b } = await pairUp([dev('2팀', 'a1', { 'MEMORY.md': '- 공통\n' })], [dev('1팀', 'b1', { 'MEMORY.md': '- 공통\n' })])
  a.write('[2팀] 개발팀장', 'MEMORY.md', '- 공통\n- 새 줄\n')
  await a.sync()
  // 맥북 칸의 내용 파일 하나를 반쯤 받은 것처럼 망가뜨림
  const broken = [...shared.files.keys()].find((k) => k.includes('/mac-aaaa/objects/') && toText(shared.files.get(k) as Uint8Array).includes('새 줄')) as string
  shared.files.set(broken, toBytes('- 공통\n- 새'))
  const r = await b.sync()
  assert.deepEqual(r.partial, ['macbook'])
  assert.equal(r.applied.length, 0)
  assert.deepEqual(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')), ['- 공통'])
})

test('저쪽 기억이 통째로 비었으면 모두 지운 것으로 보지 않고, 한꺼번에 많이 지우면 멈춘다', async () => {
  const many = Array.from({ length: 12 }, (_, i) => `- 기억 ${i}`).join('\n') + '\n'
  const { a, b } = await pairUp([dev('2팀', 'a1', { 'MEMORY.md': many, 'memory/note.md': '메모\n' })], [dev('1팀', 'b1', { 'MEMORY.md': many, 'memory/note.md': '메모\n' })])
  // 빈 MEMORY.md와 메모 폴더 없음
  a.write('[2팀] 개발팀장', 'MEMORY.md', '')
  a.files.delete(a.path('[2팀] 개발팀장', 'memory/note.md'))
  await a.sync()
  const r = await b.sync()
  assert.equal(r.applied.length, 0)
  assert.ok(r.plan?.notes.some((n) => n.includes('비어 있어')))
  assert.equal(b.read('[1팀] 개발팀장', 'memory/note.md'), '메모\n')
  assert.equal(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')).length, 12)
  // 8줄을 한꺼번에 지움 → 멈춤, 확인하면 뺌
  a.write('[2팀] 개발팀장', 'MEMORY.md', many.split('\n').slice(0, 4).join('\n') + '\n')
  await a.sync()
  const held = await b.sync()
  assert.equal(held.plan?.held.length, 1)
  assert.equal(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')).length, 12)
  await b.sync({ massOk: true })
  assert.equal(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')).length, 4)
})

test('받은 변경을 손으로 되돌리면 다음 동기화가 다시 덮지 않고, 되돌린 내용이 저쪽으로 간다', async () => {
  const { a, b } = await pairUp([dev('2팀', 'a1', { 'SOUL.md': '규칙 1\n' })], [dev('1팀', 'b1', { 'SOUL.md': '규칙 1\n' })])
  a.write('[2팀] 개발팀장', 'SOUL.md', '규칙 1\n맥북이 더한 규칙\n')
  await a.sync()
  b.steps.length = 0
  await b.sync()
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '규칙 1\n맥북이 더한 규칙\n')
  // 0.9.2 변경 기록의 되돌리기를 없앰. 복구 지점의 원본을 손으로 다시 넣은 것과 같음
  b.write('[1팀] 개발팀장', 'SOUL.md', '규칙 1\n')
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '규칙 1\n')
  await b.sync()
  assert.equal(b.read('[1팀] 개발팀장', 'SOUL.md'), '규칙 1\n')
  await a.sync()
  assert.equal(a.read('[2팀] 개발팀장', 'SOUL.md'), '규칙 1\n')
})

test('바뀐 것이 없으면 저장 위치에 쓰지 않는다(받은 변경을 다시 주고받지 않음)', async () => {
  const { shared, a, b } = await pairUp([dev('2팀', 'a1', { 'MEMORY.md': '- 공통\n' })], [dev('1팀', 'b1', { 'MEMORY.md': '- 공통\n' })])
  a.write('[2팀] 개발팀장', 'MEMORY.md', '- 공통\n- 새 줄\n')
  await a.sync()
  await b.sync()
  await a.sync()
  const before = shared.writes()
  const ra = await a.sync()
  const rb = await b.sync()
  assert.equal(shared.writes(), before)
  assert.equal(ra.published, false)
  assert.equal(rb.published, false)
  assert.equal(ra.applied.length + rb.applied.length, 0)
})

test('세 번째 컴퓨터도 처음 맞추기를 거쳐 들어오고, 한쪽에만 있는 봇은 알리기만 한다', async () => {
  const { shared, a, b } = await pairUp([dev('2팀', 'a1', { 'MEMORY.md': '- 공통\n' })], [dev('1팀', 'b1', { 'MEMORY.md': '- 공통\n' })])
  const c = computer('win-cccc', 'windows', [dev('3팀', 'c1', { 'MEMORY.md': '- 공통\n- 윈도우\n' }), { id: 'c2', name: '[3팀] 혼자 봇', folder: 'solo', files: { 'MEMORY.md': '- 혼자\n' } }], shared)
  const first = await c.sync()
  assert.equal(first.plan?.reviews.length, 2)
  await c.confirm('mac-aaaa')
  await c.confirm('stu-bbbb')
  const ra = await a.sync()
  assert.ok(ra.plan?.oneSided.some((s) => s.includes('[3팀] 혼자 봇')))
  assert.equal(ra.plan?.reviews.length, 1)
  await a.confirm('win-cccc')
  assert.ok(lines(a.read('[2팀] 개발팀장', 'MEMORY.md')).includes('- 윈도우'))
  await b.confirm('win-cccc')
  assert.ok(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')).includes('- 윈도우'))
})

test('짝은 봇 id로 기억해 이름이 바뀌어도 이어지고, 두 봇이 같은 짝이면 막는다', () => {
  const bot = (id: string, name: string): LocalBot => ({ id, name, home: `/h/${id}`, files: new Map([['MEMORY.md', toBytes('- x\n')]]) })
  const config = { ...emptyConfig(), pairs: { a1: '개발팀장' } }
  const plan = planSync({ local: { bots: [bot('a1', '[2팀] 새 이름')], guides: null }, config, state: { version: 1, computerId: 'm', bases: {}, lastPublished: null }, remotes: [], base: () => null })
  assert.deepEqual(plan.problems, [])
  const clash = planSync({ local: { bots: [bot('a1', '[2팀] 개발팀장'), bot('a2', '[3팀] 개발팀장')], guides: null }, config: { ...emptyConfig(), pairs: { a1: '개발팀장', a2: '개발팀장' } }, state: { version: 1, computerId: 'm', bases: {}, lastPublished: null }, remotes: [], base: () => null })
  assert.equal(clash.problems.length, 1)
  // 0.9.5 고르지 않으면 이름 그대로가 짝 이름이라, 이름을 잘라 같은 짝으로 묶지 않는다
  const apart = planSync({ local: { bots: [bot('a1', '[2팀] 개발팀장'), bot('a2', '[3팀] 개발팀장')], guides: null }, config: emptyConfig(), state: { version: 1, computerId: 'm', bases: {}, lastPublished: null }, remotes: [], base: () => null })
  assert.deepEqual(apart.problems, [])
  assert.deepEqual([...pairBots([bot('a1', '[2팀] 개발팀장')], emptyConfig()).paired.keys()], ['[2팀] 개발팀장'])
})

// ── 저장 위치 ────────────────────────────────────────────────

test('공개 저장소이거나 공개 여부를 확인하지 못하면 GitHub 저장 위치를 거부한다', async () => {
  assert.equal(privateRefusal('{"isPrivate":true,"visibility":"PRIVATE"}'), null)
  assert.ok(privateRefusal('{"isPrivate":false,"visibility":"PUBLIC"}')?.includes('공개 저장소'))
  assert.ok(privateRefusal('{"visibility":"INTERNAL"}')?.includes('확인하지 못해'))
  const calls: string[] = []
  const gh = (answer: string | Error): Tool => async (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`)
    if (cmd === 'gh') {
      if (answer instanceof Error) throw answer
      return answer
    }
    throw new Error('git을 부르면 안 됨')
  }
  const shared = memoryStoreFs()
  for (const answer of ['{"isPrivate":false,"visibility":"PUBLIC"}', new Error('gh: not logged in')]) {
    const c = computer('mac-aaaa', 'macbook', [dev('2팀', 'a1', { 'MEMORY.md': '- x\n' })], shared)
    c.store = new GitStore('owner/repo', '/clone', gh(answer), shared.fs, async () => false)
    const r = await c.sync()
    assert.equal(r.status, 'refused')
  }
  assert.ok(calls.every((c) => c.startsWith('gh repo view --json isPrivate,visibility -- owner/repo')))
  assert.equal(shared.files.size, 0)
})

const sh = (cmd: string, args: string[], cwd?: string) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))))

test('GitHub 저장 위치를 로컬 bare 저장소로: 각자 자기 칸에만 쓰고 강제 push 없이 주고받는다', async () => {
  const dir = join(tmpdir(), `orcaboard-sync-test-${Date.now().toString(36)}`)
  await mkdir(dir, { recursive: true })
  const bare = join(dir, 'remote.git')
  await sh('git', ['init', '--bare', '--quiet', '-b', 'main', bare])
  const used: string[] = []
  const tool: Tool = async (cmd, args, cwd) => {
    used.push(`${cmd} ${args.join(' ')}`)
    if (cmd === 'gh') return '{"isPrivate":true,"visibility":"PRIVATE"}'
    return sh('git', args, cwd)
  }
  const exists = async (p: string) => readFile(join(p, 'HEAD'), 'utf8').then(() => true, () => false)
  const storeFor = (name: string) => new GitStore('owner/private-repo', join(dir, name), tool, nodeStoreFs, exists, bare)
  const shared = memoryStoreFs()
  const a = computer('mac-aaaa', 'macbook', [dev('2팀', 'a1', { 'MEMORY.md': '- 공통\n' })], shared)
  const b = computer('stu-bbbb', 'home-studio', [dev('1팀', 'b1', { 'MEMORY.md': '- 공통\n- 스튜디오\n' })], shared)
  a.store = storeFor('clone-a')
  b.store = storeFor('clone-b')
  assert.equal((await a.sync()).status, 'ok')
  const preview = await b.sync()
  assert.equal(preview.status, 'ok', preview.message)
  assert.equal(preview.plan?.reviews[0]?.remoteName, 'macbook')
  await b.confirm('mac-aaaa')
  const ra = await a.confirm('stu-bbbb')
  assert.equal(ra.status, 'ok', ra.message)
  assert.ok(lines(a.read('[2팀] 개발팀장', 'MEMORY.md')).includes('- 스튜디오'))
  assert.ok(!used.some((u) => u.includes('--force') || u.includes(' -f ')))
  // 0.9.4: 저장소 주소 앞에 --를 넣어 인자로 읽히지 않게 함
  assert.ok(used.some((u) => u.startsWith(`git clone --quiet -- ${bare} `)))
  const log = await sh('git', ['--git-dir', bare, 'log', '--format=%an %ae', 'main'])
  assert.ok(log.split('\n').filter(Boolean).every((l) => l === 'hossam-orcaboard sync@orcaboard.invalid'))
  const tree = await sh('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'])
  assert.ok(tree.split('\n').filter(Boolean).every((p) => p.startsWith('orcaboard-sync/computers/mac-aaaa/') || p.startsWith('orcaboard-sync/computers/stu-bbbb/')))
})

test('Google Drive(Orca 연결)는 바뀔 때마다 새 파일로 올리고 가장 최근의 온전한 것을 읽으며, 한도를 넘으면 올리지 않는다', async () => {
  const drive = new Map<string, { id: string; name: string; data: Uint8Array; folder: string }>()
  const tmp = memoryStoreFs()
  let seq = 0
  const run: Run = async (args, context) => {
    assert.equal(context?.purpose, 'sync')
    const [, sub, target] = args
    if (sub === 'list') {
      if (target === 'root') return { files: [...drive.values()].filter((f) => f.folder === 'root').map((f) => ({ id: f.id, name: f.name, mimeType: 'application/vnd.google-apps.folder' })) }
      return { files: [...drive.values()].filter((f) => f.folder === target).map((f) => ({ id: f.id, name: f.name, mimeType: 'application/json' })) }
    }
    if (sub === 'mkdir') {
      drive.set('F', { id: 'F', name: target, data: new Uint8Array(), folder: 'root' })
      return { folder: { id: 'F', name: target } }
    }
    if (sub === 'upload') {
      const id = `u${seq++}`
      drive.set(id, { id, name: target.split('/').pop() as string, data: (await tmp.fs.read(target)) as Uint8Array, folder: args[args.indexOf('--folder') + 1] })
      return { file: { id } }
    }
    if (sub === 'read') {
      await tmp.fs.write(args[args.indexOf('--out') + 1], (drive.get(target) as { data: Uint8Array }).data)
      return {}
    }
    throw new Error(`예상하지 않은 명령 ${args.join(' ')}`)
  }
  let now = 1
  const shared = memoryStoreFs()
  const a = computer('mac-aaaa', 'macbook', [dev('2팀', 'a1', { 'MEMORY.md': '- 공통\n' })], shared)
  const b = computer('stu-bbbb', 'home-studio', [dev('1팀', 'b1', { 'MEMORY.md': '- 공통\n' })], shared)
  a.store = new DriveStore(run, '/tmp', tmp.fs, () => now++)
  b.store = new DriveStore(run, '/tmp', tmp.fs, () => now++)
  await a.sync()
  await b.sync()
  await b.confirm('mac-aaaa')
  await a.confirm('stu-bbbb')
  a.write('[2팀] 개발팀장', 'MEMORY.md', '- 공통\n- 드라이브로\n')
  await a.sync()
  // 가장 최근 파일이 망가져 있으면 그 앞의 온전한 것을 읽음(이번 변경은 다음에)
  const newest = [...drive.values()].filter((f) => f.name.includes('mac-aaaa')).sort((x, y) => y.name.localeCompare(x.name))[0]
  const good = newest.data
  newest.data = toBytes('{"manifest":')
  await b.sync()
  assert.deepEqual(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')), ['- 공통'])
  newest.data = good
  await b.sync()
  assert.deepEqual(lines(b.read('[1팀] 개발팀장', 'MEMORY.md')), ['- 공통', '- 드라이브로'])
  assert.ok(unpackSnapshot(good))
  // 한도(570KB)를 넘으면 거부
  a.write('[2팀] 개발팀장', 'memory/big.md', 'x'.repeat(600 * 1024))
  const big = await a.sync()
  assert.equal(big.status, 'refused')
  assert.ok(big.message.includes('570KB'))
  assert.ok(hashBytes(good).length === 64)
})

// ── 0.9.4 인자·해시 검사 ─────────────────────────────────────

test('0.9.4 저장소 이름: -로 시작하거나 ..이 들어가면 거부하고, 거부하면 gh·git을 부르지 않는다', async () => {
  assert.ok(validRepo('owner/repo'))
  assert.ok(validRepo('my-org/repo.name_2'))
  for (const bad of ['-owner/repo', 'owner/-repo', '--upload-pack=x/y', 'owner/..', 'a/b/c', 'owner', '']) assert.ok(!validRepo(bad), bad)
  const calls: string[] = []
  const tool: Tool = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`)
    return '{"isPrivate":true,"visibility":"PRIVATE"}'
  }
  const store = new GitStore('-x/repo', '/clone', tool, memoryStoreFs().fs, async () => false)
  await assert.rejects(() => store.open())
  assert.deepEqual(calls, [])
})

test('0.9.4 해시 모양: 목록의 해시가 sha256 16진수 64자가 아니면 그 칸을 읽지 않고 덜 받은 것으로 둔다', async () => {
  const good = 'a'.repeat(64)
  assert.ok(validSha(good))
  for (const bad of ['A'.repeat(64), 'a'.repeat(63), '../../etc/passwd', `${good}/x`, 42, null]) assert.ok(!validSha(bad))
  const base = { format: 'orcaboard-sync', version: 1, computer: { id: 'pc-bbbb', name: 'pc' }, plugin: '0.9.4', at: 1, categories: { guides: true, memory: true, skills: true }, resolved: {}, seen: {}, clock: 1 }
  const ok = { ...base, bots: { 개발팀장: { name: '개발팀장', files: { 'MEMORY.md': good } } }, office: {} }
  assert.ok(parseManifest(toBytes(JSON.stringify(ok))))
  const bads = [
    { ...base, bots: { 개발팀장: { name: '개발팀장', files: { 'MEMORY.md': '../../../secret' } } }, office: {} },
    { ...base, bots: {}, office: { 'guides.json': 'nothex' } },
    { ...base, bots: {}, office: {}, resolved: { k: 'zz' } },
    { ...base, bots: {}, office: {}, seen: { 'pc-aaaa': { k: ['../x', 1] } } }
  ]
  for (const m of bads) assert.equal(parseManifest(toBytes(JSON.stringify(m))), null)
  // 폴더 저장 위치: 틀린 목록의 칸은 objects/를 읽지 않고 partial로, 죽지 않음
  const shared = memoryStoreFs()
  const reads: string[] = []
  const fs: StoreFs = { ...shared.fs, read: async (p) => (reads.push(p), shared.fs.read(p)) }
  await shared.fs.write('/shared/orcaboard-sync/computers/pc-bbbb/manifest.json', toBytes(JSON.stringify(bads[0])))
  const store = new FolderStore('시험 폴더', '/shared', fs, async () => true)
  const r = await store.remotes('mac-aaaa')
  assert.deepEqual(r.ok, [])
  assert.deepEqual(r.partial, ['pc-bbbb'])
  assert.ok(!reads.some((p) => p.includes('/objects/')))
})
