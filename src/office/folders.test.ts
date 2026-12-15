import { assert, test } from 'orca/testing'
import { candidatesOf, type ScanInput } from './folders'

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
    realOf: (path) => path,
    isGit: (path) => path.endsWith('/app'),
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
    input({ realOf: (path) => (path.endsWith('/app') ? '/Volumes/data/app' : path), registered: new Set(['/home/me/workspace/old', '/Volumes/data/app']) })
  )
  assert.deepEqual(real.map((c) => c.name), ['notes'])
})
