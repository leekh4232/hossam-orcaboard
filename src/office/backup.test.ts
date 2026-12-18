import { assert, test } from 'orca/testing'
import {
  appendLines,
  backupFolderName,
  cleanText,
  computerName,
  fromHomePath,
  isSecretFile,
  missingLines,
  remoteOf,
  safeName,
  stripCredentials,
  toHomePath,
  versionNotes,
  withEol,
  type Manifest
} from './backup'
import { hideEnvValues } from './office'
import { guideRoleOf, removeBlock, setSoulPurpose, soulBlock, soulPurpose, applyBlock } from './soul'

test('비밀값처럼 보이는 줄만 빼고 수를 셈', () => {
  const { text, removed } = cleanText('# 메모\r\n- 보고는 개발팀장에게\r\n- api_key: abcdef123456\r\n- ghp_' + 'a'.repeat(30) + '\r\n- password 바꾸기 알림\r\n')
  assert.equal(removed, 2)
  assert.equal(text, '# 메모\n- 보고는 개발팀장에게\n- password 바꾸기 알림\n')
  assert.ok(isSecretFile('.env'))
  assert.ok(isSecretFile('id_ed25519'))
  assert.ok(!isSecretFile('SKILL.md'))
})

test('맥 ↔ 윈도우 경로: 홈 기준으로 바꾸고 각 컴퓨터 모양으로 되돌림', () => {
  assert.equal(toHomePath('/home/me/workspace/app', '/home/me'), '~/workspace/app')
  assert.equal(toHomePath('/home/me', '/home/me'), '~')
  assert.equal(toHomePath('/home/other/app', '/home/me'), null)
  assert.equal(toHomePath('/private/tmp/x', '/home/me'), null)
  assert.equal(toHomePath('C:\\Users\\Me\\workspace\\App\\', 'C:\\Users\\me'), '~/workspace/App')
  assert.equal(toHomePath('%USERPROFILE%\\Dropbox', 'C:\\Users\\me'), '~/Dropbox')
  assert.equal(fromHomePath('~/workspace/app', 'C:\\Users\\me', 'win32'), 'C:\\Users\\me\\workspace\\app')
  assert.equal(fromHomePath('~/workspace/app', '/home/me/', 'darwin'), '/home/me/workspace/app')
  assert.equal(fromHomePath('~', '/home/me', 'darwin'), '/home/me')
  assert.equal(fromHomePath('~/../etc', '/home/me', 'darwin'), null)
  assert.equal(fromHomePath('/etc/passwd', '/home/me', 'darwin'), null)
})

test('폴더 이름: 컴퓨터 이름과 시각, 쓸 수 없는 글자는 바꿈', () => {
  assert.equal(computerName('Studio.local'), 'Studio')
  assert.equal(computerName('Kim MacBook'), 'Kim-MacBook')
  assert.equal(safeName('a/b:c'), 'a_b_c')
  assert.equal(safeName('...'), '_')
  assert.match(backupFolderName('Studio.local', Date.UTC(2026, 11, 15, 6, 0)), /^orcaboard-backup-Studio-\d{8}-\d{4}$/)
})

test('MEMORY.md: 없는 줄만 더하고 줄바꿈은 원래 파일을 따름', () => {
  assert.deepEqual(missingLines('# M\n- a\n', '# M\r\n- a\r\n- b  \r\n\r\n- b\r\n'), ['- b'])
  assert.equal(appendLines('# M\r\n- a', ['- b']), '# M\r\n- a\r\n- b\r\n')
  assert.equal(appendLines('# M\n', []), '# M\n')
  assert.equal(withEol('a\nb\n', 'x\r\n'), 'a\r\nb\r\n')
})

test('git 원격: 자격 정보는 빼고 origin을 먼저', () => {
  const config = '[remote "upstream"]\n\turl = https://example.com/u.git\n[remote "origin"]\n\turl = https://user:tok123@github.com/me/app.git\n'
  assert.equal(remoteOf(config), 'https://github.com/me/app.git')
  assert.equal(stripCredentials('git@github.com:me/app.git'), 'git@github.com:me/app.git')
  assert.equal(remoteOf('[core]\n'), null)
})

test('버전: 더 새 형식은 거부, 다른 HOM·Orca 버전은 경고', () => {
  const m = { format: 'hom-backup', formatVersion: 1, hom: '0.4.0', orca: '1.4.300' } as Manifest
  assert.equal(versionNotes(m, { hom: '0.3.0', orca: '1.4.310' }).length, 2)
  assert.throws(() => versionNotes({ ...m, formatVersion: 2 }, { hom: '0.3.0', orca: '' }))
})

test('SOUL.md 하는 일 문단과 지침 구간', () => {
  const soul = '# 개발팀장\n\n플러그인을 만듭니다.\n\n## How I work\n\n- 원래 줄\n'
  assert.equal(soulPurpose(soul), '플러그인을 만듭니다.')
  const next = setSoulPurpose(soul, '화면도 맡습니다.')
  assert.equal(next, '# 개발팀장\n\n화면도 맡습니다.\n\n## How I work\n\n- 원래 줄\n')
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4, idleHours: 24 }
  const withGuide = applyBlock(next, soulBlock('팀원', n as never)).next
  assert.equal(guideRoleOf(withGuide), '팀원')
  assert.equal(guideRoleOf(next), null)
  assert.equal(removeBlock(withGuide), next)
})

test('도구 명령: 환경 변수 값은 빼고 이름만 남김', () => {
  assert.equal(hideEnvValues('/usr/bin/env A_URL=http://x DATA_DIR="/a b" /usr/bin/python3 m.py --x=1'), '/usr/bin/env A_URL=<값 뺌> DATA_DIR=<값 뺌> /usr/bin/python3 m.py --x=1')
})
