// 자동 업데이트(0.9.0). GitHub 확인, 플러그인 목록, 설치 명령은 모두 가짜로 바꿔 돌린다. 실제 Orca 설치본은 건드리지 않는다.
import { assert, test } from 'orca/testing'
import { createBusy } from './busy'
import {
  appInfo,
  compareVersions,
  createUpdater,
  emptyState,
  installedKey,
  installOf,
  parseRun,
  PENDING_STALE_MS,
  retryAfter,
  STATE_KEY,
  updateArgs,
  type Install,
  type UpdateRun,
  type UpdateState
} from './update'

const ROOT = '/data/orca/plugins/leekh4232.hossam-orcaboard/abc123'

test('버전 비교: 자리 수가 달라도 숫자로 비교하고 v와 꼬리는 무시한다', () => {
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0)
  assert.ok(compareVersions('v0.9.1', '0.9.0') > 0)
  assert.equal(compareVersions('v0.9.0', '0.9.0'), 0)
  assert.equal(compareVersions('0.9', '0.9.0'), 0)
  assert.ok(compareVersions('0.8.9', '0.9.0') < 0)
  assert.equal(compareVersions('1.0.0-beta', '1.0.0'), 0)
})

test('설치 출처: 실행 중인 폴더로 자기 항목을 찾아 git·카탈로그·폴더·개발판을 가린다', () => {
  const item = (pluginKey: string, kind: string, extra: object = {}) => ({ pluginKey, source: { kind, contentHash: 'abc123', reference: null }, ...extra })
  assert.deepEqual(installOf([item('leekh4232.hossam-orcaboard', 'git')], ROOT), { kind: 'git', pluginKey: 'leekh4232.hossam-orcaboard' })
  assert.deepEqual(installOf([item('leekh4232.hossam-orcaboard', 'catalog')], ROOT).kind, 'catalog')
  assert.deepEqual(installOf([item('local.hossam-orcaboard', 'local-path')], ROOT), { kind: 'folder', pluginKey: 'local.hossam-orcaboard' })
  // 개발판은 원본 폴더에서 바로 돈다
  const dev = [{ pluginKey: 'local.hossam-orcaboard', isDev: true, source: { kind: 'local-path', contentHash: 'x', reference: '/src/orcaboard' } }]
  assert.deepEqual(installOf(dev, '/src/orcaboard/'), { kind: 'dev', pluginKey: 'local.hossam-orcaboard' })
  // 목록에 없으면 폴더 경로로 key만 짐작하고 출처는 모른다(설치하지 않음)
  assert.deepEqual(installOf([], ROOT), { kind: 'unknown', pluginKey: 'leekh4232.hossam-orcaboard' })
  assert.equal(installedKey(ROOT), 'leekh4232.hossam-orcaboard')
  assert.equal(installedKey('C:\\Users\\me\\AppData\\Roaming\\orca\\plugins\\local.hossam-orcaboard\\h1\\'.replace(/\\/g, '/')), 'local.hossam-orcaboard')
  assert.equal(installedKey('/src/orcaboard'), null)
})

test('설치 명령은 key 하나뿐이고 --approve를 만들지 않는다', () => {
  assert.deepEqual(updateArgs('leekh4232.hossam-orcaboard'), ['plugin', 'update', 'leekh4232.hossam-orcaboard', '--json'])
  assert.ok(!updateArgs('local.hossam-orcaboard').some((a) => a.startsWith('--approve')))
  assert.throws(() => updateArgs('--approve ap1-x'))
  assert.throws(() => updateArgs('a b'))
})

test('설치 결과: 종료 코드 3과 approval_*는 승인 필요, 0은 설치함, 나머지는 실패', () => {
  const approval = JSON.stringify({ ok: false, error: { code: 'approval_required', message: 'needs approval' } })
  assert.equal(parseRun({ code: 3, text: approval }, '0.9.0').kind, 'approval')
  assert.equal(parseRun({ code: 1, text: JSON.stringify({ ok: false, error: { code: 'approval_stale' } }) }, '0.9.0').kind, 'approval')
  assert.deepEqual(parseRun({ code: 0, text: JSON.stringify({ ok: true, result: { version: '0.9.1' } }) }, '0.9.0'), { kind: 'installed', version: '0.9.1' })
  // 같은 버전을 받았으면 새 버전을 찾지 못한 것
  assert.equal(parseRun({ code: 0, text: JSON.stringify({ ok: true, result: { version: '0.9.0' } }) }, '0.9.0').kind, 'failed')
  const failed = parseRun({ code: 1, text: JSON.stringify({ ok: false, error: { code: 'git_auth_failed', message: 'cannot read' } }) }, '0.9.0')
  assert.deepEqual(failed, { kind: 'failed', message: 'cannot read' })
  assert.equal(parseRun({ code: null, text: 'spawn ENOENT' }, '0.9.0').kind, 'failed')
})

test('다시 시도 간격은 6·12·24시간, 그 뒤로 48시간', () => {
  const h = 3_600_000
  assert.deepEqual([1, 2, 3, 4, 9].map(retryAfter), [6 * h, 12 * h, 24 * h, 48 * h, 48 * h])
})

type Harness = ReturnType<typeof harness>

function harness(options: { install?: Install; latest?: string | null | Error; auto?: boolean; runs?: UpdateRun[]; state?: Partial<UpdateState>; version?: string; instance?: { active(): boolean; note(): string | null } } = {}) {
  const store = new Map<string, unknown>()
  if (options.state) store.set(STATE_KEY, { ...emptyState(), ...options.state })
  const calls = { spawn: [] as string[], notify: [] as string[], posts: 0, sleeps: 0, records: [] as string[] }
  const runs = [...(options.runs ?? [{ code: 0, text: JSON.stringify({ ok: true, result: { version: '0.9.1' } }) }])]
  let now = 1_000_000
  const busy = createBusy()
  const h = {
    store,
    calls,
    busy,
    tick: (ms: number) => void (now += ms),
    latest: options.latest === undefined ? 'v0.9.1' : options.latest,
    onSleep: null as null | (() => void),
    updater: null as unknown as ReturnType<typeof createUpdater>,
    state: () => store.get(STATE_KEY) as UpdateState
  }
  h.updater = createUpdater({
    manifest: { name: 'hossam-orcaboard', version: options.version ?? '0.9.0' },
    storage: { get: async (key) => (store.has(key) ? structuredClone(store.get(key)) : null), set: async (key, value) => void store.set(key, structuredClone(value)) },
    autoEnabled: async () => options.auto ?? true,
    now: () => now,
    fetchLatest: async () => {
      if (h.latest instanceof Error) throw h.latest
      return h.latest
    },
    readInstall: async () => options.install ?? { kind: 'git', pluginKey: 'leekh4232.hossam-orcaboard' },
    spawnUpdate: async (key) => {
      calls.spawn.push(updateArgs(key).join(' '))
      return runs.shift() ?? { code: 1, text: '{"ok":false,"error":{"message":"no more"}}' }
    },
    busy,
    notify: async (title) => void calls.notify.push(title),
    post: () => void calls.posts++,
    log: () => undefined,
    sleep: async (ms) => {
      calls.sleeps++
      now += ms
      h.onSleep?.()
    },
    instance: options.instance
  })
  return h
}

const spawned = (h: Harness) => h.calls.spawn.length

test('GitHub 설치에서 새 버전이면 공식 명령으로 설치하고, 승인 지문은 넣지 않는다', async () => {
  const h = harness()
  const info = await h.updater.check(false)
  assert.deepEqual(h.calls.spawn, ['plugin update leekh4232.hossam-orcaboard --json'])
  assert.ok(!h.calls.spawn.join(' ').includes('--approve'))
  assert.equal(info.status, 'installed')
  assert.deepEqual(h.state().pending, { from: '0.9.0', to: '0.9.1', at: 1_000_000 })
  // 워커가 새 버전으로 다시 켜질 때까지 새 쓰기 일을 받지 않는다
  assert.equal(h.busy.locked(), true)
  await assert.rejects(() => h.busy.run(async () => 1))
})

test('최신이면 설치하지 않고 「최신」', async () => {
  const h = harness({ latest: 'v0.9.0' })
  const info = await h.updater.check(false)
  assert.equal(spawned(h), 0)
  assert.equal(info.label, '최신')
  assert.equal(info.version, '0.9.0')
})

test('새 권한이 필요하면 설치하지 않고 알림 한 번, 자동으로는 같은 버전을 다시 시도하지 않음', async () => {
  const approval = { code: 3, text: JSON.stringify({ ok: false, error: { code: 'approval_required', message: 'x' } }) }
  const h = harness({ runs: [approval, approval] })
  const info = await h.updater.check(false)
  assert.equal(info.status, 'approval')
  assert.equal(info.label, '승인 필요')
  assert.match(info.detail, /직접 승인/)
  assert.equal(h.calls.notify.length, 1)
  assert.equal(h.busy.locked(), false)
  h.tick(7 * 3_600_000)
  await h.updater.check(false)
  assert.equal(spawned(h), 1)
  assert.equal(h.calls.notify.length, 1)
  // 주인이 누르면 다시 시도한다. 그래도 --approve는 넣지 않는다
  await h.updater.check(true)
  assert.equal(spawned(h), 2)
  assert.ok(!h.calls.spawn.join(' ').includes('--approve'))
  assert.equal(h.calls.notify.length, 1)
})

test('실패하면 지금 버전을 두고, 같은 버전은 간격(6·12시간)이 지나야 다시 시도', async () => {
  const fail = { code: 1, text: JSON.stringify({ ok: false, error: { message: 'network down' } }) }
  const h = harness({ runs: [fail, fail, fail] })
  assert.equal((await h.updater.check(false)).status, 'failed')
  assert.equal(h.state().pending, null)
  assert.deepEqual(h.state().failures['0.9.1'], { count: 1, at: 1_000_000 })
  h.tick(5 * 3_600_000)
  assert.equal((await h.updater.check(false)).status, 'failed')
  assert.equal(spawned(h), 1)
  h.tick(1 * 3_600_000)
  await h.updater.check(false)
  assert.equal(spawned(h), 2)
  // 두 번째 실패 뒤에는 12시간
  h.tick(11 * 3_600_000)
  await h.updater.check(false)
  assert.equal(spawned(h), 2)
  h.tick(1 * 3_600_000)
  await h.updater.check(false)
  assert.equal(spawned(h), 3)
  // 더 새 버전이 나오면 기다리지 않는다
  h.latest = 'v0.9.2'
  await h.updater.check(false)
  assert.equal(spawned(h), 4)
})

test('폴더 설치는 받지 못한다고 알리고 바꾸는 명령을 보이며 설치하지 않는다', async () => {
  const h = harness({ install: { kind: 'folder', pluginKey: 'local.hossam-orcaboard' } })
  const info = await h.updater.check(false)
  assert.equal(spawned(h), 0)
  assert.equal(info.status, 'available')
  assert.equal(info.label, '새 버전 있음')
  assert.ok(info.guide)
  assert.ok(info.guide?.includes('orca plugin install leekh4232/hossam-orcaboard'))
  assert.ok(info.guide?.includes('orca plugin disable local.hossam-orcaboard'))
  assert.ok(info.guide?.every((line) => !/--approve ap1/.test(line)))
  assert.equal(h.calls.notify.length, 1)
  await h.updater.check(false)
  assert.equal(h.calls.notify.length, 1)
  // 새 버전이 없어도 폴더 설치라는 것은 보인다
  const latest = harness({ install: { kind: 'folder', pluginKey: 'local.hossam-orcaboard' }, latest: 'v0.9.0' })
  const same = await latest.updater.check(false)
  assert.equal(same.label, '수동 설치')
  assert.ok(same.guide)
})

test('개발판과 자동 업데이트 끔은 설치하지 않는다. 끄면 새 버전 알림은 보인다', async () => {
  const dev = harness({ install: { kind: 'dev', pluginKey: 'local.hossam-orcaboard' } })
  assert.equal((await dev.updater.check(true)).label, '개발판')
  assert.equal(spawned(dev), 0)
  const off = harness({ auto: false })
  const info = await off.updater.check(false)
  assert.equal(spawned(off), 0)
  assert.equal(info.label, '새 버전 있음')
  assert.match(info.detail, /자동 업데이트가 꺼져/)
  assert.equal(off.calls.notify.length, 1)
})

test('백업·복원 같은 일이 진행 중이면 끝날 때까지 미루고 그 뒤에 설치', async () => {
  const h = harness()
  let release!: () => void
  const job = h.busy.run(() => new Promise<void>((resolve) => (release = resolve)))
  let statusWhileWaiting = ''
  h.onSleep = () => {
    statusWhileWaiting = h.state().status
    if (h.calls.sleeps === 2) release()
  }
  const checking = h.updater.check(false)
  await job
  const info = await checking
  assert.equal(statusWhileWaiting, 'waiting')
  assert.ok(h.calls.sleeps >= 2)
  assert.equal(spawned(h), 1)
  assert.equal(info.status, 'installed')
})

test('네트워크가 없으면 자동 확인은 조용히 넘기고, 직접 누르면 「확인 실패」', async () => {
  const h = harness({ latest: new Error('ENOTFOUND') })
  await h.updater.check(false)
  assert.equal(h.state(), undefined)
  assert.equal(h.calls.notify.length, 0)
  assert.equal((await h.updater.check(true)).label, '확인 실패')
})

test('켤 때 버전이 바뀌었으면 알림 한 번과 기록 한 줄을 남기고, 다시 켜도 되풀이하지 않음', async () => {
  const h = harness({ state: { ran: '0.8.9', pending: { from: '0.8.9', to: '0.9.0', at: 1 }, status: 'installed', latest: '0.9.0' } })
  const records: string[] = []
  await h.updater.start({ record: async (m) => void records.push(m) }, false)
  assert.deepEqual(records, ['hossam-orcaboard를 v0.8.9에서 v0.9.0으로 업데이트했습니다.'])
  assert.deepEqual(h.calls.notify, ['hossam-orcaboard 업데이트'])
  assert.equal(h.state().pending, null)
  assert.equal(h.state().ran, '0.9.0')
  assert.equal(h.state().status, 'latest')
  await h.updater.start({ record: async (m) => void records.push(m) }, false)
  assert.equal(records.length, 1)
  assert.equal(h.calls.notify.length, 1)
})

test('설치를 시작하고 오래 새 버전으로 켜지지 않으면 실패로 보고 간격을 둔다', async () => {
  const h = harness({ state: { ran: '0.9.0', pending: { from: '0.9.0', to: '0.9.1', at: 1_000_000 - PENDING_STALE_MS - 1 }, status: 'installing', latest: '0.9.1' } })
  await h.updater.start({ record: async () => undefined }, false)
  assert.equal(h.state().status, 'failed')
  assert.equal(h.state().failures['0.9.1'].count, 1)
  await h.updater.check(false)
  assert.equal(spawned(h), 0)
})

test('화면 값: 이름과 버전은 매니페스트 값을 그대로 씀', () => {
  const info = appInfo({ name: 'hossam-orcaboard', version: '1.2.3' }, { ...emptyState(), status: 'latest' }, true)
  assert.deepEqual([info.name, info.version, info.label, info.guide], ['hossam-orcaboard', '1.2.3', '최신', null])
})

test('플러그인 key는 실행 중인 자기 설치의 것을 쓴다(local.·leekh4232. 모두)', async () => {
  for (const key of ['leekh4232.hossam-orcaboard', 'local.hossam-orcaboard']) {
    const h = harness({ install: { kind: 'git', pluginKey: key } })
    await h.updater.check(false)
    assert.deepEqual(h.calls.spawn, [`plugin update ${key} --json`])
  }
  const folder = harness({ install: { kind: 'folder', pluginKey: 'local.hossam-orcaboard' } })
  const info = await folder.updater.check(false)
  assert.ok(info.guide?.some((line) => line.includes('orca plugin disable local.hossam-orcaboard')))
  assert.ok(info.guide?.some((line) => line.includes('orca plugin uninstall local.hossam-orcaboard')))
})

test('같은 컴퓨터의 다른 설치가 자동 작업을 맡으면 스스로 설치하지 않고 알림을 보인다', async () => {
  const note = '이 컴퓨터에 hossam-orcaboard가 2개 켜져 있습니다'
  const h = harness({ instance: { active: () => false, note: () => note } })
  const info = await h.updater.check(false)
  assert.equal(spawned(h), 0)
  assert.equal(info.status, 'available')
  assert.equal(info.duplicate, note)
  // 직접 누르면 설치함
  const manual = await h.updater.check(true)
  assert.equal(spawned(h), 1)
  assert.equal(manual.status, 'installed')
})
