import { assert, test } from 'orca/testing'
import { allowOwnLogs, createRun, GUARDED_COMMANDS, refusal } from './cli'

test('허용 목록: 읽기와 기록되는 쓰기만 통과', () => {
  for (const args of [
    ['repo', 'list'],
    ['worktree', 'ps'],
    ['account', 'list'],
    ['orchestration', 'worker-list'],
    ['orchestration', 'run-list'],
    ['repo', 'hide', '--repo', 'id:x'],
    ['automations', 'show', 'id'],
    ['agent', 'models', '--agent', 'claude'],
    ['status'],
    ['mcp', 'list'],
    ['bot', 'tools', '--bot', 'x'],
    ['google', 'status']
  ]) {
    assert.equal(refusal(args), null, args.join(' '))
  }
})

test('허용 목록: 지우는 명령은 언제나 막음', () => {
  for (const args of [
    ['worktree', 'rm', '--worktree', 'id:x'],
    ['repo', 'delete'],
    ['automations', 'remove', 'id'],
    ['bot', 'create'],
    ['bot', 'tools', 'connect', 'x'],
    ['gh', 'repo']
  ]) {
    assert.match(refusal(args) ?? '', /허용 목록에 없는/, args.join(' '))
  }
  // terminal close는 0.9.43부터 AI 사용량 탭의 로그인에서 연 터미널 하나에만 열림
  assert.match(refusal(['terminal', 'close', '--all']) ?? '', /로그인 동작에서만/)
  assert.match(refusal(['terminal', 'close', '--all'], { purpose: 'account-manage' }) ?? '', /받지 않는 인자/)
  assert.match(refusal(['repo', 'add', '--delete-branch'], { purpose: 'register' }) ?? '', /허용하지 않는 인자/)
})

test('0.2.0 쓰기는 각 적용 경로에서만, 정한 인자만', () => {
  const cases: [string[], 'bot' | 'automation' | 'register'][] = [
    [['bot', 'set', '--bot', 'x', '--model', 'y', '--effort', 'high'], 'bot'],
    [['automations', 'edit', 'id', '--agent', 'codex', '--model', 'm', '--effort', 'low'], 'automation'],
    [['repo', 'add', '--path', '/x', '--kind', 'git'], 'register']
  ]
  for (const [args, purpose] of cases) {
    assert.match(refusal(args) ?? '', /동작에서만/, args.join(' '))
    assert.match(refusal(args, { purpose: purpose === 'bot' ? 'automation' : 'bot' }) ?? '', /동작에서만/, args.join(' '))
    assert.equal(refusal(args, { purpose }), null, args.join(' '))
  }
  // 0.9.2 변경 기록의 되돌리기를 없애며 다시 등록(reregister)은 닫음
  assert.notEqual(refusal(['repo', 'add', '--path', '/x', '--kind', 'git'], { purpose: 'reregister' as never }), null)
  // 자동화를 끄거나 프롬프트·일정을 바꾸는 인자는 막음
  for (const flag of ['--disabled', '--enabled', '--prompt', '--trigger', '--name', '--runs-in']) {
    assert.match(refusal(['automations', 'edit', 'id', flag, 'x'], { purpose: 'automation' }) ?? '', /받지 않는 인자/, flag)
  }
  assert.match(refusal(['bot', 'set', '--bot', 'x', '--pairing-code', 'y'], { purpose: 'bot' }) ?? '', /받지 않는 인자/)
})

test('0.3.0 쓰기: 꺼진 자동화 만들기, 메모리 줄 빼기, 워커 정리는 각 경로에서만', () => {
  const create = ['automations', 'create', '--bot', 'b', '--name', 'x', '--trigger', 'FREQ=DAILY', '--prompt', 'p', '--disabled']
  assert.match(refusal(create) ?? '', /동작에서만/)
  assert.equal(refusal(create, { purpose: 'restore' }), null)
  // 켜진 채로 만들거나 봇 없이 만드는 것은 막음
  assert.notEqual(refusal(create.slice(0, -1), { purpose: 'restore' }), null)
  assert.notEqual(refusal(['automations', 'create', '--name', 'x', '--disabled'], { purpose: 'restore' }), null)

  const forget = ['bot', 'memory', 'forget', '--bot', 'b', '--fact', '한 줄']
  assert.match(refusal(forget) ?? '', /동작에서만/)
  assert.equal(refusal(forget, { purpose: 'memory' }), null)
  assert.notEqual(refusal(['bot', 'memory', 'remember', '--bot', 'b', '--fact', 'x'], { purpose: 'memory' }), null)
  assert.notEqual(refusal(forget, { purpose: 'memory-undo' as never }), null)

  assert.equal(refusal(['orchestration', 'worker-release', '--dispatch', 'd1'], { purpose: 'cleanup' }), null)
  assert.equal(refusal(['worktree', 'set', '--worktree', 'id:w', '--workspace-status', 'completed'], { purpose: 'cleanup' }), null)
  assert.notEqual(refusal(['worktree', 'set', '--worktree', 'id:w', '--comment', 'x'], { purpose: 'cleanup' }), null)
  assert.notEqual(refusal(['worktree', 'set', '--worktree', 'id:w', '--workspace-status', 'completed']), null)
  // 읽기 명령에 하위 명령을 붙인 쓰기는 막음
  assert.notEqual(refusal(['bot', 'tools', 'add', '--bot', 'x']), null)
})

test('project setup-delete는 등록 해제 경로에서 검증 표시가 있을 때만', () => {
  const args = ['project', 'setup-delete', '--setup', 's', '--force']
  assert.match(refusal(args) ?? '', /등록 해제 동작에서만/)
  assert.match(refusal(args, { purpose: 'unregister' }) ?? '', /0단계 검증/)
  assert.match(refusal(args, { purpose: 'unregister', verified: false }) ?? '', /0단계 검증/)
  assert.equal(refusal(args, { purpose: 'unregister', verified: true }), null)
})

test('막힌 명령은 실행 함수까지 가지 않음', async () => {
  const called: string[][] = []
  const run = createRun(async (args) => {
    called.push(args)
    return { ok: true }
  })
  await assert.rejects(run(['worktree', 'rm']), /허용 목록/)
  await run(['repo', 'list'])
  assert.deepEqual(called, [['repo', 'list']])
})

test('봇 화면 열기: bot chats 목록과 open만, 봇 화면 열기에서만', () => {
  assert.equal(refusal(['bot', 'chats', '--bot', 'x'], { purpose: 'open-bot' }), null)
  assert.equal(refusal(['bot', 'chats', 'open', 'chat-1', '--bot', 'x', '--focus'], { purpose: 'open-bot' }), null)
  assert.ok(refusal(['bot', 'chats', '--bot', 'x']))
  assert.ok(refusal(['bot', 'chats', 'close', 'chat-1'], { purpose: 'open-bot' }))
  assert.ok(refusal(['bot', 'chats', '--all'], { purpose: 'open-bot' }))
  // 0.9.40 조직 설정 명령의 요청자 확인은 목록만
  assert.equal(refusal(['bot', 'chats', '--bot', 'x'], { purpose: 'org-caller' }), null)
  assert.ok(refusal(['bot', 'chats', 'open', 'chat-1', '--bot', 'x', '--focus'], { purpose: 'org-caller' }))
})

test('0.8.0 봇 상세: 도구 더하기·빼기, 메모리 줄 지우기는 각 경로에서만. 0.9.2 둘러보기는 어떤 용도로도 막음', () => {
  const add = ['bot', 'tools', 'add', 'npx -y some-mcp', '--name', 'n', '--bot', 'b']
  const rm = ['bot', 'tools', 'rm', 'n', '--bot', 'b']
  for (const args of [add, rm]) {
    assert.match(refusal(args) ?? '', /도구 더하기·빼기에서만/, args.join(' '))
    assert.match(refusal(args, { purpose: 'bot' }) ?? '', /도구 더하기·빼기에서만/, args.join(' '))
    assert.equal(refusal(args, { purpose: 'tools' }), null, args.join(' '))
  }
  assert.match(refusal([...rm, '--environment', 'x'], { purpose: 'tools' }) ?? '', /받지 않는 인자/)
  const look = ['bot', 'look-around', 'set', '--bot', 'b', '--on', '--every', 'every-4h', '--weekdays-only', '--focus', '']
  for (const purpose of [undefined, 'bot', 'tools'] as const) assert.match(refusal(look, { purpose }) ?? '', /허용 목록에 없는/)
  assert.equal('bot look-around' in GUARDED_COMMANDS, false)
  const forget = ['bot', 'memory', 'forget', '--bot', 'b', '--fact', '- 줄']
  assert.equal(refusal(forget, { purpose: 'memory' }), null)
  assert.match(refusal(forget, { purpose: 'tools' }) ?? '', /동작에서만/)
})

test('0.9.1 plugin logs는 원격 봇 그림 읽기에서 자기 key만 연다', () => {
  allowOwnLogs(null)
  assert.match(refusal(['plugin', 'logs', 'me.board'], { purpose: 'avatar' }) ?? '', /자신의 기록만/)
  allowOwnLogs('me.board')
  assert.equal(refusal(['plugin', 'logs', 'me.board'], { purpose: 'avatar' }), null)
  assert.equal(refusal(['plugin', 'logs', 'me.board', '--environment', 'studio'], { purpose: 'avatar' }), null)
  assert.match(refusal(['plugin', 'logs', 'other.plugin'], { purpose: 'avatar' }) ?? '', /자신의 기록만/)
  assert.match(refusal(['plugin', 'logs', 'me.board']) ?? '', /동작에서만/)
  assert.match(refusal(['plugin', 'logs', 'me.board'], { purpose: 'bot' }) ?? '', /동작에서만/)
  assert.match(refusal(['plugin', 'logs', 'me.board', '--pairing-code', 'x'], { purpose: 'avatar' }) ?? '', /받지 않는 인자/)
  assert.match(refusal(['plugin', 'logs', 'me.board', 'extra'], { purpose: 'avatar' }) ?? '', /--environment 하나만/)
  assert.match(refusal(['plugin', 'update', 'me.board'], { purpose: 'avatar' }) ?? '', /허용 목록에 없는/)
  allowOwnLogs(null)
})
