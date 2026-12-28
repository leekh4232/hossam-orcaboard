// 비밀값 거르기. 값은 모두 지어낸 것
import { assert, test } from 'orca/testing'
import { cleanCommand, cleanJson, cleanText, cleanUrl, HIDDEN_LINE, isSameButRemoved, keepSecrets, stripCredentials } from './secrets'

const isRemoved = (line: string) => cleanText(line).removed === 1

test('비밀값 줄: 한국어 이름, 나뉜 인자, 주소에 든 값을 뺌', () => {
  for (const line of [
    '- 비밀번호: Zq8vN2mK4xW7',
    '비밀 번호 = 1234',
    '**암호**: swordfish',
    '암호는 hunter2입니다.',
    '- 관리자 비번은 abc123!로 로그인',
    '비밀번호(와이파이): cafe2468',
    '비밀번호 → ab12cd34',
    '| 비밀번호 | ab12cd34 |',
    '토큰은 Hj5tR9pL3cY6',
    'API 키: Hj5tR9pL3cY6 (운영)',
    '인증키 Hj5tR9pL3cY6 사용',
    'API key: Hj5tR9pL3cY6',
    'password is hunter22',
    'npx srv --api-key Hj5tR9pL3cY6 --port 80',
    '"args": ["srv", "--api-key", "Hj5tR9pL3cY6"]',
    'curl https://api.example.com/v1?key=Hj5tR9pL3cY6',
    'https://hooks.slack.com/services/T0AAAA/B0BBBB/Zq8vN2mK4xW7',
    'redis://:Hj5tR9pL3cY6@cache.example.com',
    'token = "Hj5tR9pL3cY6"',
    'password = os.environ.get("PW", "swordfish")',
    'password: hunterhunter',
    '{"chief":["암호: Zq8vN2mK4xW7","한 줄"]}',
    'token = eyJabc.def.ghi'
  ]) assert.ok(isRemoved(line), line)
})

test('비밀값이 아닌 줄: 지침 문장, 방식·앱 이름, AI 토큰 수, 코드는 그대로 둠', () => {
  for (const line of [
    '비밀번호는 묻지 않음',
    '- 비밀번호, 토큰, API 키는 글에 적지 않습니다.',
    '암호: 없음',
    '비밀번호는 8자 이상으로 정함',
    '토큰은 1Password에 보관함',
    '토큰: Keychain에 보관',
    '토큰은 GitHub Settings에서 만듦',
    '암호화: AES-256 사용',
    '비밀번호는 SHA-256 방식으로 저장',
    '토큰: 200000',
    '토큰은 120k 이하로 씀',
    'API 키는 OPENAI_API_KEY 환경 변수에서 읽음',
    '비밀번호: <비밀번호>',
    '비밀번호는 2026-12-26 전에 바꿈',
    'password 바꾸기 알림',
    'orca bot tools add srv --token <TOKEN> --name x',
    'curl --max-tokens 4096abc https://example.com/docs?page=2',
    'https://github.com/me/app/commit/0123456789abcdef0123456789abcdef01234567',
    'token = os.environ["API_TOKEN"]',
    'token = os.environ.get("API_TOKEN")  # 환경 변수',
    'token = get_token()',
    'password = get_password()',
    'const token = process.env.API_TOKEN;',
    'headers = {"Authorization": f"Bearer {token}"}',
    'def login(token: string, name):',
    'client = Client(token=token)',
    'TOKEN="${API_TOKEN}"',
    'pw = input("비밀번호: ")'
  ]) assert.ok(!isRemoved(line), line)
})

test('도구 명령과 주소: 값만 가리고 이름을 남기며, 다시 걸러도 그대로임', () => {
  const cases: [string, string[], string, number][] = [
    ['npx', ['srv', '--api-key', 'abc', '--verbose'], 'npx srv --api-key <값 뺌> --verbose', 1],
    ['npx srv --password "my pass word" --port 80', [], 'npx srv --password <값 뺌> --port 80', 1],
    ['npx', ['srv', '--token=Hj5tR9pL3cY6', '--header', 'X-Key: a b'], 'npx srv --token=<값 뺌> --header <값 뺌>', 2],
    ['/usr/bin/env A=1 /opt/uv/a1b2c3d4e5f6a7b8/bin/python3 m.py --key-file /a/b', [], '/usr/bin/env A=<값 뺌> /opt/uv/a1b2c3d4e5f6a7b8/bin/python3 m.py --key-file /a/b', 1],
    ['npx', ['-y', '@scope/server-files@2025.12.18', '/Users/me/work', 'a1b2c3d4e5f6a7b8c9'], 'npx -y @scope/server-files@2025.12.18 /Users/me/work <값 뺌>', 1],
    ['npx', ['mcp-remote', 'https://mcp.example.com/s/a1b2c3d4/mcp'], 'npx mcp-remote https://mcp.example.com/s/<값 뺌>/mcp', 1]
  ]
  for (const [command, args, want, removed] of cases) {
    assert.deepEqual(cleanCommand(command, args), { text: want, removed })
    assert.deepEqual(cleanCommand(want), { text: want, removed: 0 })
  }
  assert.deepEqual(cleanUrl('https://mcp.example.com/v1/mcp'), { text: 'https://mcp.example.com/v1/mcp', removed: 0 })
  assert.deepEqual(cleanUrl('https://u:p@ss/w@example.com/token/abcd?x=1'), { text: 'https://example.com/token/<값 뺌>', removed: 3 })
  assert.equal(stripCredentials('http://localhost:8080/@scope/a'), 'http://localhost:8080/@scope/a')
})

test('뺀 자리: 스크립트에는 표시를 남기고, JSON은 모양을 지키며, 복원은 지금 비밀값 줄을 제자리에 둠', () => {
  const code = 'a()\ntoken = "Hj5tR9pL3cY6"\nb()'
  const marked = cleanText(code, true)
  assert.equal(marked.text, `a()\n${HIDDEN_LINE}\nb()`)
  assert.ok(isSameButRemoved(code, marked.text, 1))
  assert.ok(isSameButRemoved(code, 'a()\nb()', 1))
  assert.ok(!isSameButRemoved(code, 'a()\nc()', 1))
  assert.deepEqual(cleanJson('{"a":["비밀번호: ab12cd34","남음"],"token":"Hj5tR9pL3cY6"}').removed, 2)
  assert.deepEqual(JSON.parse(cleanJson('{"a":["비밀번호: ab12cd34","남음"]}').text), { a: ['남음'] })
  assert.equal(cleanJson('{"a":1}').text, '{"a":1}')
  assert.deepEqual(keepSecrets('# 접속\n- 암호: ab12cd34\n- 옛 줄', '# 접속\n- 새 줄'), { text: '# 접속\n- 암호: ab12cd34\n- 새 줄', kept: 1 })
})

test('아주 긴 줄도 오래 걸리지 않음', () => {
  const at = Date.now()
  for (const piece of ['token ', 'a.b(', '비밀번호 (', '--key ', 'https://a:', 'secret="', "'\"", 'aA1-']) cleanCommand(cleanText(piece.repeat(20_000)).text.slice(0, 20_000))
  assert.ok(Date.now() - at < 5_000, `${Date.now() - at}ms`)
})

test('0.9.55 이름을 모르는 언어로 적어도 열쇠처럼 보이는 긴 값은 빼고, 해시와 경로는 둠', () => {
  for (const line of ['パスワード: Zq8vN2mK4xW7Hj5tR9pL3cY6', 'mot de passe Zq8vN2mK4xW7Hj5tR9pL3cY6', 'Schlüssel = "aB3dE6gH9jK2mN5pQ8sT"']) assert.ok(isRemoved(line), line)
  for (const line of [
    'commit 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b',
    'integrity sha512-Zq8vN2mK4xW7Hj5tR9pL3cY6aB3dE6gH9jK2',
    'https://example.com/a/Zq8vN2mK4xW7Hj5tR9pL3cY6',
    'id 11111111-2222-3333-4444-555555555555',
    'const readRemoteUsageFromLines = parseUsageLine',
    'src/office/Zq8vN2mK4xW7Hj5tR9pL3cY6/index.ts'
  ]) assert.ok(!isRemoved(line), line)
})
