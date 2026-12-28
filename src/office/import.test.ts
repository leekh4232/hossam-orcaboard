// HOM 자료 가져오기. 실제 Orca 자료 폴더는 읽지 않고 메모리의 가짜 파일로 돌린다.
import { assert, test } from 'orca/testing'
import { afterImport, CARRY_KEY, carryOverInstall, IMPORT_KEY, importOfficeData, type ImportFs } from './import'
import { slashed } from './testdata'

const ROOT = '/data/plugins-data'

function fakeFs(files: Record<string, { text: string; at: number }>): ImportFs {
  return slashed({
    list: async (dir: string) => [...new Set(Object.keys(files).filter((p) => p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1).split('/')[0]))],
    read: async (path: string) => files[path]?.text ?? null,
    modified: async (path: string) => files[path]?.at ?? null
  })
}

function fakeStore(stored: Record<string, unknown> = {}) {
  const storage = new Map<string, unknown>(Object.entries(stored))
  const settings = new Map<string, unknown>()
  return {
    storage,
    settings,
    api: {
      storage: {
        get: async (key: string) => (storage.has(key) ? storage.get(key) : null),
        set: async (key: string, value: unknown) => void storage.set(key, value)
      },
      settings: {
        set: async (key: string, value: unknown) => void settings.set(key, value)
      }
    } as never
  }
}

test('HOM 저장소와 바꾼 설정을 한 번 가져오고, 이미 있는 키와 마지막 탭은 두며, HOM 파일은 고치지 않는다', async () => {
  const hom = {
    journal: { version: 1, entries: [{ id: 'j1' }] },
    botRecords: { version: 1, bots: {} },
    tab: 'projects',
    view: { every: 60 }
  }
  const files = {
    [`${ROOT}/local.hossam-office-manager/storage.json`]: { text: JSON.stringify(hom), at: 10 },
    [`${ROOT}/local.hossam-office-manager/settings.json`]: { text: JSON.stringify({ warn5h: 70, backupDir: '/sync/backups', other: 1 }), at: 10 },
    // 더 오래된 다른 출처의 HOM은 고르지 않는다.
    [`${ROOT}/someone.hossam-office-manager/storage.json`]: { text: JSON.stringify({ journal: { version: 1, entries: [] } }), at: 5 },
    [`${ROOT}/local.other/storage.json`]: { text: '{"journal":1}', at: 99 }
  }
  const before = JSON.stringify(files)
  const store = fakeStore({ view: { every: 30 } })
  await importOfficeData(store.api, 1000, ROOT, fakeFs(files))
  assert.deepEqual(store.storage.get('journal'), hom.journal)
  assert.deepEqual(store.storage.get('botRecords'), hom.botRecords)
  // 작업 현황이 쓰던 값(view)은 덮어쓰지 않고, 마지막으로 본 탭은 가져오지 않는다.
  assert.deepEqual(store.storage.get('view'), { every: 30 })
  assert.equal(store.storage.has('tab'), false)
  assert.deepEqual([...store.settings], [['warn5h', 70], ['backupDir', '/sync/backups']])
  assert.deepEqual(store.storage.get(IMPORT_KEY), { version: 1, at: 1000, found: true, storage: ['journal', 'botRecords'], settings: ['warn5h', 'backupDir'] })
  assert.equal(JSON.stringify(files), before)

  // 두 번째부터는 다시 가져오지 않는다.
  store.storage.delete('journal')
  await importOfficeData(store.api, 2000, ROOT, fakeFs(files))
  assert.equal(store.storage.has('journal'), false)
})

test('HOM 자료가 없으면 아무것도 쓰지 않고 다 했다고만 남긴다', async () => {
  const store = fakeStore()
  await importOfficeData(store.api, 1000, ROOT, fakeFs({}))
  assert.deepEqual([...store.storage.keys()], [IMPORT_KEY])
  assert.equal(store.settings.size, 0)
})

test('가져오기가 끝나기 전에는 사무실 쪽의 저장소 읽기가 기다린다', async () => {
  let finish = () => {}
  const ready = new Promise<void>((resolve) => (finish = resolve))
  const order: string[] = []
  const orca = {
    storage: { get: async () => void order.push('get') },
    settings: { get: async () => ({}) },
    log: () => {}
  } as never
  const gated = afterImport(orca, ready)
  const reading = gated.storage.get('journal').then(() => order.push('done'))
  await Promise.resolve()
  assert.deepEqual(order, [])
  finish()
  await reading
  assert.deepEqual(order, ['get', 'done'])
})

test('HOM에서 고른 워커 기준 0도 값 그대로 가져옴', async () => {
  const files = { [`${ROOT}/local.hossam-office-manager/settings.json`]: { text: JSON.stringify({ workerLimit: 0 }), at: 10 } }
  const store = fakeStore()
  await importOfficeData(store.api, 1000, ROOT, fakeFs(files))
  assert.deepEqual([...store.settings], [['workerLimit', 0]])
})

// 0.9.0 폴더 설치(local.*)를 GitHub 설치(<주인>.*)로 바꾸면 플러그인 key가 달라져 저장소·설정이 새로 시작함
test('설치 방식이 바뀌면 옛 설치본의 저장소·바꾼 설정을 한 번 이어받고, 옛 파일은 읽기만 함', async () => {
  const old = { journal: { version: 1, entries: [{ id: 'j9' }] }, officeImport: { version: 1 }, tab: 'org', update: { version: 1, ran: '0.9.0' } }
  const files = {
    [`${ROOT}/local.hossam-orcaboard/storage.json`]: { text: JSON.stringify(old), at: 20 },
    [`${ROOT}/local.hossam-orcaboard/settings.json`]: { text: JSON.stringify({ backupDir: '/sync', autoUpdate: false, receiveOrg: false, unknown: 1 }), at: 20 },
    [`${ROOT}/leekh4232.hossam-orcaboard/storage.json`]: { text: '{}', at: 30 }
  }
  const before = JSON.stringify(files)
  const store = fakeStore({ view: { every: 30 } })
  await carryOverInstall(store.api, 'leekh4232.hossam-orcaboard', 1000, ROOT, fakeFs(files))
  assert.deepEqual(store.storage.get('journal'), old.journal)
  // HOM 가져오기 표시도 이어받아 다시 가져오지 않음. 마지막 탭은 가져오지 않음
  assert.deepEqual(store.storage.get(IMPORT_KEY), old.officeImport)
  assert.equal(store.storage.has('tab'), false)
  assert.deepEqual([...store.settings], [['backupDir', '/sync'], ['autoUpdate', false], ['receiveOrg', false]])
  assert.deepEqual(store.storage.get(CARRY_KEY), { version: 1, at: 1000, from: 'local.hossam-orcaboard', storage: ['journal', 'officeImport', 'update'], settings: ['backupDir', 'autoUpdate', 'receiveOrg'] })
  assert.equal(JSON.stringify(files), before)
  // 두 번째부터는 하지 않음
  store.storage.delete('journal')
  await carryOverInstall(store.api, 'leekh4232.hossam-orcaboard', 2000, ROOT, fakeFs(files))
  assert.equal(store.storage.has('journal'), false)
  // 개발판(자기 key 모름)은 아무것도 하지 않음
  const dev = fakeStore()
  await carryOverInstall(dev.api, null, 1000, ROOT, fakeFs(files))
  assert.equal(dev.storage.size, 0)
})
