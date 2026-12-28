// 전부터 쓰던 설치는 업데이트 뒤에도 그대로, 새 설치는 공유·받기가 꺼진 채로 시작하는지
import { assert, test } from 'orca/testing'
import { createOptions, KEPT_OPTIONS, NEW_OPTIONS, OPTIONS_KEY, parseOptions } from './options'

function fake(stored: Record<string, unknown> = {}) {
  const storage = new Map(Object.entries(stored))
  const settings = new Map<string, unknown>()
  const orca = {
    storage: { get: async (key: string) => storage.get(key) ?? null, set: async (key: string, value: unknown) => void storage.set(key, value) },
    settings: { set: async (key: string, value: unknown) => void settings.set(key, value) }
  } as never
  return { orca, storage, settings }
}

test('0.9.54 이하를 쓰던 설치: 공유·팀 순서·기본 지침을 이어 쓰고, 받기 설정은 건드리지 않는다', async () => {
  const { orca, storage, settings } = fake({ update: { version: 1, ran: '0.9.54' } })
  const options = createOptions(orca, Promise.resolve())
  assert.deepEqual(await options.read(), KEPT_OPTIONS)
  assert.deepEqual([KEPT_OPTIONS.shareUsage, KEPT_OPTIONS.teamOrder, KEPT_OPTIONS.topTeam], [true, ['운영팀', '개발팀', '교무팀', '기획팀'], '운영팀'])
  assert.equal(settings.size, 0)
  // 업데이트 확인이 버전을 고쳐 쓰고 다시 켜져도 그대로다
  storage.set('update', { version: 1, ran: '0.9.55' })
  assert.deepEqual(await createOptions(orca, Promise.resolve()).read(), KEPT_OPTIONS)
  assert.equal(settings.size, 0)
})

test('새 설치이거나 알 수 없으면 공유와 받기를 끄고, 팀 이름을 정해 두지 않는다', async () => {
  for (const stored of [{}, { update: { version: 1, ran: '0.9.56' } }, { update: { version: 1 } }, { journal: { version: 1 } }]) {
    const { orca, storage, settings } = fake(stored)
    const options = createOptions(orca, Promise.resolve())
    assert.deepEqual(await options.read(), NEW_OPTIONS)
    assert.deepEqual([NEW_OPTIONS.shareUsage, NEW_OPTIONS.teamOrder, NEW_OPTIONS.topTeam, NEW_OPTIONS.guideExtras], [false, [], '', []])
    assert.deepEqual([...settings], [['receiveGuides', false], ['receiveOrg', false]])
    // 사용자가 나중에 켠 받기를 다시 끄지 않는다
    settings.clear()
    await createOptions(orca, Promise.resolve()).read()
    assert.equal(settings.size, 0)
    assert.ok(storage.has(OPTIONS_KEY))
  }
})

test('옛 설치본에서 이어받기가 끝난 뒤에 판정한다', async () => {
  const { orca, storage, settings } = fake()
  const carried = Promise.resolve().then(() => void storage.set('update', { version: 1, ran: '0.9.54' }))
  assert.deepEqual(await createOptions(orca, carried).read(), KEPT_OPTIONS)
  assert.equal(settings.size, 0)
})

test('설정 값 검사: 틀린 칸은 새 설치의 값으로 두고, 빈 봇 칸은 지운다', async () => {
  assert.deepEqual(parseOptions({ shareUsage: 'yes', weekStart: 'fri', teamOrder: 'x', guideExtras: ['없음'], bots: null }), { ...NEW_OPTIONS, language: 'ko' })
  const { orca } = fake({ [OPTIONS_KEY]: NEW_OPTIONS })
  const saved = await createOptions(orca, Promise.resolve()).write({ ...NEW_OPTIONS, weekStart: 'sun', teamOrder: [' 나 ', '가', '나', ''], bots: { a: { team: ' 가 ', intro: '' }, b: { team: '', intro: ' ' } } })
  assert.deepEqual([saved.weekStart, saved.teamOrder, saved.bots], ['sun', ['나', '가'], { a: { team: '가' } }])
})
