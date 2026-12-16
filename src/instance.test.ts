// 같은 컴퓨터에 이 플러그인이 둘 켜졌을 때 자동 작업을 한쪽만 맡는지(0.9.0). 파일은 메모리의 가짜 폴더로 대신한다
import { assert, test } from 'orca/testing'
import { createInstance, duplicateNote, STALE_MS, type LeaseFs } from './instance'

function memoryFs() {
  const files = new Map<string, string>()
  const fs: LeaseFs = {
    read: async (path) => files.get(path) ?? null,
    write: async (path, text) => void files.set(path, text),
    list: async (dir) => [...files.keys()].filter((p) => p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1))
  }
  return { files, fs }
}

const join = (...parts: string[]) => parts.join('/')

test('먼저 켜진 설치가 자동 작업을 맡고, 다른 설치는 쉬며 서로를 본다', async () => {
  const { fs } = memoryFs()
  let now = 1_000
  const local = createInstance({ fs, dir: '/d', join, key: 'local.hossam-orcaboard', version: '0.9.0', now: () => now })
  const git = createInstance({ fs, dir: '/d', join, key: 'leekh4232.hossam-orcaboard', version: '0.9.0', now: () => now })
  assert.equal(await local.tick(), true)
  assert.equal(await git.tick(), false)
  assert.equal(git.other()?.key, 'local.hossam-orcaboard')
  // 다음 차례에 맡은 쪽도 다른 설치를 봄
  now += 60_000
  assert.equal(await local.tick(), true)
  assert.deepEqual(local.others().map((o) => o.key), ['leekh4232.hossam-orcaboard'])
  assert.deepEqual(git.others().map((o) => o.key), ['local.hossam-orcaboard'])
  // 알림은 폴더 설치(local.)를 끄라고 권함
  const note = duplicateNote('leekh4232.hossam-orcaboard', false, git.others())
  assert.ok(note?.includes('orca plugin disable local.hossam-orcaboard'))
  assert.equal(duplicateNote('leekh4232.hossam-orcaboard', true, []), null)
})

test('맡은 설치가 3분 넘게 소식이 없으면 다른 설치가 이어받는다', async () => {
  const { fs } = memoryFs()
  let now = 1_000
  const a = createInstance({ fs, dir: '/d', join, key: 'local.hossam-orcaboard', version: '0.9.0', now: () => now })
  const b = createInstance({ fs, dir: '/d', join, key: 'leekh4232.hossam-orcaboard', version: '0.9.0', now: () => now })
  await a.tick()
  now += STALE_MS - 1
  assert.equal(await b.tick(), false)
  now += 2
  assert.equal(await b.tick(), true)
  assert.deepEqual(b.others(), [])
})

test('설치가 하나뿐이면 늘 맡고 알림이 없다', async () => {
  const { fs } = memoryFs()
  const one = createInstance({ fs, dir: '/d', join, key: 'leekh4232.hossam-orcaboard', version: '0.9.0', now: () => 5 })
  assert.equal(await one.tick(), true)
  assert.equal(await one.tick(), true)
  assert.equal(duplicateNote('leekh4232.hossam-orcaboard', one.active(), one.others()), null)
})
