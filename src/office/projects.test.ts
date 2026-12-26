import { assert, test } from 'orca/testing'
import { buildRows, homePath, lastUsedAt, normalizePath, pathKey, planRows, protectionsOf, type ProjectInput } from './projects'

const HOME = '/home/me'
const NOW = Date.UTC(2026, 11, 15, 6, 0, 0)
const H = 3_600_000

function input(over: Partial<ProjectInput> = {}): ProjectInput {
  return {
    repos: [
      { id: 'a', path: '/home/me/workspace/a', displayName: 'a', kind: 'git', addedAt: NOW - 100 * H },
      { id: 'b', path: '/home/me/workspace/b', displayName: 'b', kind: 'folder', addedAt: NOW - 100 * H }
    ],
    worktrees: [
      { id: 'a::/home/me/workspace/a', repoId: 'a', projectId: 'github:me/a', path: '/home/me/workspace/a', lastActivityAt: NOW - 30 * H, isMainWorktree: true },
      { id: 'b::/home/me/workspace/b', repoId: 'b', projectId: 'repo:b', path: '/home/me/workspace/b', lastActivityAt: NOW - 2 * H, isMainWorktree: true }
    ],
    ps: [],
    workers: [],
    automations: [],
    now: NOW,
    idleHours: 24,
    home: HOME,
    protectedPaths: [],
    unregisterEnabled: true,
    ...over
  }
}

const row = (rows: ReturnType<typeof buildRows>, id: string) => rows.find((r) => r.id === id)!

test('마지막 사용 시각은 워크스페이스 lastActivityAt 최댓값, 0이면 등록 시각', () => {
  const repo = { id: 'a', path: '/x', displayName: 'a', addedAt: 5 }
  assert.equal(lastUsedAt(repo, [{ id: '1', repoId: 'a', path: '/x', lastActivityAt: 0 }], []), 5)
  assert.equal(
    lastUsedAt(repo, [{ id: '1', repoId: 'a', path: '/x', lastActivityAt: 10 }, { id: '2', repoId: 'a', path: '/y', lastActivityAt: 30 }], [
      { worktreeId: '1', repoId: 'a', lastActivityAt: 20 }
    ]),
    30
  )
})

test('24시간 판정: 30시간 안 쓴 a만 후보, 2시간 전에 쓴 b는 아님', () => {
  const rows = buildRows(input())
  assert.equal(row(rows, 'a').candidate, true)
  assert.equal(row(rows, 'a').idleHours, 30)
  assert.equal(row(rows, 'b').candidate, false)
  // 기준을 48시간으로 올리면 a도 후보가 아님
  assert.equal(row(buildRows(input({ idleHours: 48 })), 'a').candidate, false)
})

test('보호 규칙: 일하는 워커·에이전트·항목·자동화·고정·보호 목록·~/.orca는 후보에서 빠짐', () => {
  const cases: [string, Partial<ProjectInput>, RegExp][] = [
    ['워커', { workers: [{ workspace: 'a::/home/me/orca/a/x', liveness: 'live', host: 'local' }] }, /일하는 워커 1개/],
    ['에이전트', { ps: [{ worktreeId: 'a::/home/me/workspace/a', repoId: 'a', status: 'inactive', agents: [{ state: 'blocked' }] }] }, /에이전트/],
    ['자동화', { automations: [{ name: '매일 정리', projectId: 'github:me/a' }] }, /자동화 대상\(매일 정리\)/],
    ['보호 목록', { protectedPaths: ['~/workspace/a'] }, /보호 목록/]
  ]
  for (const [name, over, pattern] of cases) {
    const a = row(buildRows(input(over)), 'a')
    assert.match(a.protections.join(','), pattern, name)
    assert.equal(a.candidate, false, name)
  }
  const linked = input()
  linked.worktrees[0] = { ...linked.worktrees[0], linkedItems: [{ id: 1 }], isPinned: true }
  assert.deepEqual(row(buildRows(linked), 'a').protections, ['연결된 항목', '고정된 워크스페이스'])

  const bots = input({ repos: [{ id: 'c', path: '/home/me/.orca/bots/bot-1', displayName: '봇', addedAt: 0 }] })
  assert.deepEqual(row(buildRows(bots), 'c').protections, ['Orca 폴더(봇 홈 등)'])
})

test('다른 컴퓨터 워커와 끝난 워커는 보호 사유가 아님', () => {
  const a = row(
    buildRows(
      input({
        workers: [
          { workspace: 'a::/x', liveness: 'exited', host: 'local' },
          { workspace: 'a::/x', host: 'windows' }
        ]
      })
    ),
    'a'
  )
  assert.deepEqual(a.protections, [])
})

test('등록 해제만 막는 사유: 열린 터미널, Orca 워크트리, 검증 표시 없음', () => {
  const base = input({
    ps: [{ worktreeId: 'a::/home/me/workspace/a', repoId: 'a', status: 'inactive', liveTerminalCount: 2 }]
  })
  base.worktrees.push({ id: 'a::/home/me/orca/a/wt', repoId: 'a', path: '/home/me/orca/a/wt', lastActivityAt: 1, isMainWorktree: false })
  assert.deepEqual(row(buildRows(base), 'a').unregisterBlocks, ['열린 터미널 2개', 'Orca 워크트리 1개'])
  assert.deepEqual(row(buildRows(input({ unregisterEnabled: false })), 'a').unregisterBlocks, ['0단계 검증 표시 없음'])
})

test('미리보기: 보호된 줄과 이미 그 상태인 줄은 적용하지 않음', () => {
  const rows = buildRows(input({ protectedPaths: ['~/workspace/b'] }))
  const hide = planRows('hide', ['a', 'b', 'zz'], rows).rows
  assert.deepEqual(
    hide.map((r) => [r.id, r.ok, r.before, r.after, r.reason]),
    [
      ['a', true, '보임', '숨김', ''],
      ['b', false, '보임', '보임', '보호 목록'],
      ['zz', false, '-', '-', '지금 등록된 프로젝트가 아님']
    ]
  )
  assert.equal(planRows('unhide', ['a'], rows).rows[0].reason, '이미 보임')
  const unregister = planRows('unregister', ['a'], rows)
  assert.equal(unregister.rows[0].after, '등록 해제(파일은 그대로)')
  assert.match(unregister.notes.join(' '), /새 id/)
})

test('경로 비교: ~, 끝 /, macOS /private/tmp를 맞춤', () => {
  assert.equal(normalizePath('~/workspace/a/', HOME), '/home/me/workspace/a')
  assert.equal(normalizePath('/private/tmp/x', HOME), '/tmp/x')
  assert.equal(homePath('/home/me/workspace/my-app', HOME), '~/workspace/my-app')
  assert.equal(homePath('/opt/x', HOME), '/opt/x')
  // 대소문자와 한글 자소 분리(NFD)는 어느 운영체제에서나 가리지 않음(보호하는 쪽으로 틀림)
  assert.equal(pathKey('/home/me/App', HOME), pathKey('/home/me/app', HOME))
  assert.equal(pathKey('/home/me/작업'.normalize('NFD'), HOME), pathKey('/home/me/작업', HOME))
  assert.equal(homePath('/Users/홍길동/작업/A'.normalize('NFD'), '/users/홍길동'), `~/${'작업'.normalize('NFD')}/A`)
  assert.equal(homePath('c:/users/홍길동/workspace/My-App', 'C:\\Users\\홍길동'), '~/workspace/My-App')
})

test('보호 목록: 윈도우에서는 \\ 구분자와 대소문자가 달라도 같은 폴더', () => {
  const repo = { id: 'a', path: 'C:/Users/홍길동/workspace/My-App', displayName: 'a', addedAt: 5 }
  const reasons = (path: string) => protectionsOf(repo, input({ home: 'C:\\Users\\홍길동', protectedPaths: [path] }))
  for (const path of ['~\\workspace\\My-App', '~\\Workspace', '~/workspace/my-app/', 'c:\\users\\홍길동\\WORKSPACE\\my-app']) assert.deepEqual(reasons(path), ['보호 목록'], path)
  for (const path of ['~\\workspace\\My', 'D:\\Users\\홍길동\\workspace']) assert.deepEqual(reasons(path), [], path)
})

test('보호 목록: 한글 자소 분리(NFD)와 대소문자가 달라도 지키고 정리 후보로 삼지 않음', () => {
  const HOME_MAC = '/Users/홍길동'
  const rowOf = (path: string, protectedPaths: string[]) =>
    buildRows(input({ home: HOME_MAC, protectedPaths, repos: [{ id: 'a', path, displayName: 'a', addedAt: 5 }], worktrees: [] }))[0]
  for (const [path, guard] of [
    ['/Users/홍길동/작업/자료'.normalize('NFD'), '/Users/홍길동/작업/자료'],
    ['/Users/홍길동/작업/자료', '~/작업'.normalize('NFD')],
    ['/Users/홍길동/Work/a', '/Users/홍길동/work'],
    ['/users/홍길동/work/a', '~/Work/A/']
  ]) {
    const made = rowOf(path, [guard])
    assert.deepEqual([made.candidate, made.protections], [false, ['보호 목록']], `${path} ${guard}`)
  }
  assert.deepEqual(rowOf('/Users/홍길동/.Orca/bots/x', []).protections, ['Orca 폴더(봇 홈 등)'])
  assert.deepEqual(rowOf('/Users/홍길동/작업실/a', ['~/작업']).protections, [])
})
