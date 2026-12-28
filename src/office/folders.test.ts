import { assert, test } from 'orca/testing'
import { candidatesOf, missingFolders, type ScanInput } from './folders'
import { pathKey } from './projects'
import { slash } from './testdata'

const HOME = '/home/me'
const ROOT = '/home/me/workspace'

function input(over: Partial<ScanInput> = {}): ScanInput {
  return {
    root: ROOT,
    entries: [
      { name: 'app', isDirectory: true },
      { name: 'notes', isDirectory: true },
      { name: 'old', isDirectory: true },
      { name: '.cache', isDirectory: true },
      { name: 'README.md', isDirectory: false }
    ],
    registered: new Set(['/home/me/workspace/old']),
    realOf: slash,
    isGit: (path) => slash(path).endsWith('/app'),
    home: HOME,
    dismissed: [],
    protectedPaths: [],
    ...over
  }
}

test('바로 아래 폴더 중 Orca에 없는 것만, git이면 git·아니면 폴더', () => {
  assert.deepEqual(
    candidatesOf(input()).map((c) => [c.name, c.kind, c.home]),
    [
      ['app', 'git', '~/workspace/app'],
      ['notes', 'folder', '~/workspace/notes']
    ]
  )
})

test('숨김 처리한 후보와 보호 목록은 뺌', () => {
  assert.deepEqual(candidatesOf(input({ dismissed: ['~/workspace/notes'] })).map((c) => c.name), ['app'])
  assert.deepEqual(candidatesOf(input({ protectedPaths: ['~/workspace/app'] })).map((c) => c.name), ['notes'])
})

test('등록된 경로가 실제 경로로만 같아도 후보가 아님(/private/tmp 등)', () => {
  const real = candidatesOf(
    input({ realOf: (path) => (slash(path).endsWith('/app') ? '/Volumes/data/app' : slash(path)), registered: new Set(['/home/me/workspace/old', '/Volumes/data/app']) })
  )
  assert.deepEqual(real.map((c) => c.name), ['notes'])
})

test('윈도우 경로: 이름은 마지막 폴더만, 대소문자가 달라도 등록·숨김·보호로 봄', () => {
  const windows = (over: Partial<ScanInput> = {}) =>
    candidatesOf(input({ home: 'C:\\Users\\홍길동', root: 'C:/Users/홍길동/workspace', realOf: (path) => pathKey(path, ''), registered: new Set(['c:/users/홍길동/workspace/old']), ...over })).map((c) => [c.name, c.home])
  assert.deepEqual(windows(), [['app', '~/workspace/app'], ['notes', '~/workspace/notes']])
  assert.deepEqual(windows({ dismissed: ['C:\\Users\\홍길동\\Workspace\\App'], protectedPaths: ['~\\workspace\\Notes'] }), [])
})

test('0.9.59 없는 폴더: ENOENT·ENOTDIR만 넣고, 답하지 않는 경로가 있으면 그때까지 찾은 것만 준다', async () => {
  const look = (path: string) => (path === '/ok' ? Promise.resolve() : path === '/slow' ? new Promise(() => {}) : Promise.reject(Object.assign(new Error(path), { code: path.slice(1) })))
  assert.deepEqual([...(await missingFolders(['/ok', '/ENOENT', '/EACCES', '/ENOTDIR'], look))], ['/ENOENT', '/ENOTDIR'])
  assert.deepEqual([...(await missingFolders(['/ENOENT', '/slow', '/ENOTDIR'], look, 20))], ['/ENOENT'])
})
