import { assert, test } from 'orca/testing'
import { GUIDE_EXTRAS, applyBlock, compactDiff, diffLines, END, EXAMPLE_SECTIONS, FOLLOW_UP_LINE, HANDOFF_LINE, findBlock, guideRoleOf, guideText, NOTICE, OLD_END, OLD_NOTICES, OLD_START, outside, reapplyBlock, refreshNotice, removeBlock, renameMarkers, setSoulPurpose, soulBlock, soulPurpose, soulRefusal, START } from './soul'

const N = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
/** 0.9.54까지 쓰던 설치: 골라 더하는 지침이 모두 켜져 있음 */
const KEPT = { ...N, extras: GUIDE_EXTRAS.map(({ id }) => id) }

test('지침 문안: 사용자 파일의 문안을 역할마다 고르고 설정값을 채움, 없으면 일반 예시', () => {
  const sections = [
    { title: '보고', chief: ['맡긴 사실만 알림'], member: ['결과를 직접 보고함'] },
    { title: '워커', chief: [], member: ['워커는 {workerLimit}개까지', '5시간 {warn5h}%·주간 {warnWeekly}%면 미룸'] }
  ]
  const chief = guideText('총괄 팀장', { ...N, sections })
  const member = guideText('팀원', { ...N, sections })
  assert.equal(chief, '## 사무실 지침(총괄 팀장)\n\n### 보고\n\n- 맡긴 사실만 알림')
  assert.match(member, /### 워커\n\n- 워커는 4개까지\n- 5시간 80%·주간 90%면 미룸/)
  assert.match(guideText('팀원', { ...N, workerLimit: 6, sections }), /6개까지/)
  // 파일이 없으면 일반 예시 문안. 역할 제목은 같아 지침 드롭다운이 역할을 알아봄
  assert.match(guideText('팀원', N), /^## 사무실 지침\(팀원\)/)
  assert.ok(!guideText('팀원', N).includes('4개를 넘기지 않음'))
  assert.match(guideText('팀원', KEPT), /4개를 넘기지 않음/)
  // 문안 파일이 있으면 고른 것을 더하지 않고 그 문안만 씀(0.9.55)
  assert.equal(guideText('팀원', { ...KEPT, sections }), member)
})

test('구간이 없으면 끝에 더하고, 있으면 구간만 바꿈(구간 밖은 그대로)', () => {
  const owner = '# 봇\n\n주인 글\n'
  const first = applyBlock(owner, soulBlock('팀원', N))
  assert.equal(first.mode, 'insert')
  assert.ok(first.next.startsWith(owner))
  const withTail = first.next + '\n## 주인이 뒤에 더한 절\n'
  const second = applyBlock(withTail, soulBlock('총괄 팀장', N))
  assert.equal(second.mode, 'replace')
  assert.equal(outside(second.next), outside(withTail))
  assert.match(second.next, /주인이 뒤에 더한 절/)
  assert.equal(applyBlock(second.next, soulBlock('총괄 팀장', N)).mode, 'same')
})

test('안내는 합친 플러그인의 조직 탭을 가리키고, 구간 표시는 0.8.9부터 새 표시이며, 옛 안내만 다른 구간은 같음으로 봄', () => {
  assert.match(NOTICE, /Hossam OrcaBoard 조직 탭/)
  assert.equal(START, '<!-- 사무실 지침 시작 -->')
  assert.equal(END, '<!-- 사무실 지침 끝 -->')
  assert.equal(soulBlock('팀원', N).includes('HOM'), false)
  assert.equal(/HOM 지침 탭|Hossam Office Manager/.test(soulBlock('팀원', N)), false)
  const fresh = applyBlock('# 봇\n', soulBlock('팀원', N)).next
  for (const notice of [
    '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 지침 탭에서 반영하세요. -->',
    '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 사무실 관리의 봇 상세 화면에서 바꾸세요. -->',
    '<!-- 이 구간은 hossam-orcaboard가 관리합니다. 고치려면 hossam-orcaboard 조직 탭에서 봇을 눌러 바꾸세요. -->'
  ]) {
    const old = fresh.replace(NOTICE, notice)
    assert.equal(applyBlock(old, soulBlock('팀원', N)).mode, 'same')
    assert.equal(refreshNotice(old), fresh)
  }
})

// 0.9.6: 안내 글의 이름을 Hossam OrcaBoard로 바꿈. 0.9.5까지의 컴퓨터가 쓴 SOUL.md도 같은 구간 하나로 읽는다
test('0.9.5까지의 안내가 든 SOUL.md는 같음으로 보고, 다시 넣어도 구간이 하나뿐임', () => {
  const OLD = '<!-- 이 구간은 hossam-orcaboard가 관리합니다. 고치려면 hossam-orcaboard 조직 탭에서 봇을 눌러 바꾸세요. -->'
  assert.ok(OLD_NOTICES.includes(OLD))
  const owner = '# 봇\n\n주인 글\n'
  const old = applyBlock(owner, soulBlock('팀원', N)).next.replace(NOTICE, OLD)
  assert.ok(old.includes(OLD) && !old.includes(NOTICE))
  assert.equal(applyBlock(old, soulBlock('팀원', N)).mode, 'same')
  const again = applyBlock(old, soulBlock('총괄 팀장', N)).next
  assert.equal(again.split(START).length - 1, 1)
  assert.equal(again.split(END).length - 1, 1)
  assert.ok(again.includes(NOTICE) && !again.includes(OLD))
  assert.equal(outside(again), outside(old))
  assert.equal(refreshNotice(old).includes(OLD), false)
})

test('예시 문안에 채팅으로 답을 받으면 항목 상태를 되돌리는 줄이 있음', () => {
  const line = '채팅에서 답을 받으면 다른 일보다 먼저 항목 상태를 진행 중으로 되돌리고 답 내용을 기록에 남김'
  const asking = EXAMPLE_SECTIONS.find((s) => s.title === '사용자에게 묻는 방법')
  assert.deepEqual([asking?.chief, asking?.member], [[line], [line]])
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
  assert.match(guideText('팀원', n), new RegExp(`### 사용자에게 묻는 방법\n\n- ${line}`))
  assert.match(guideText('총괄 팀장', n), new RegExp(`- ${line}`))
})

test('예시 문안에 「이어서 지시」 표시를 받으면 새 항목을 만들지 않는 줄이 두 역할 모두 있음(0.9.8)', () => {
  const follow = EXAMPLE_SECTIONS.find((s) => s.title === '이어서 지시')
  assert.deepEqual([follow?.chief, follow?.member], [[FOLLOW_UP_LINE], [FOLLOW_UP_LINE]])
  // 카드가 붙이는 표시와 같은 모양
  assert.ok(FOLLOW_UP_LINE.startsWith('`[항목 #N에 이어서]`'))
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
  for (const role of ['팀원', '총괄 팀장'] as const) assert.ok(guideText(role, n).includes(`### 이어서 지시\n\n- ${FOLLOW_UP_LINE}`))
})

test('예시 문안의 「보고」 절에 메시지 번호를 항목 기록에 적는 줄이 두 역할 모두 있음', () => {
  const report = EXAMPLE_SECTIONS.find((s) => s.title === '보고')
  assert.ok(report?.chief.includes(HANDOFF_LINE) && report.member.includes(HANDOFF_LINE))
  assert.ok(HANDOFF_LINE.includes('`msg_…`'))
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
  for (const role of ['팀원', '총괄 팀장'] as const) assert.ok(guideText(role, n).includes(`- ${HANDOFF_LINE}`))
})

test('CRLF 파일은 CRLF로 더함, 빈 파일도 됨', () => {
  const { next } = applyBlock('# 봇\r\n', soulBlock('팀원', N))
  assert.equal(next.replace(/\r\n/g, '').includes('\n'), false)
  assert.ok(applyBlock('', soulBlock('팀원', N)).next.startsWith(START))
})

test('깨진 구간 표시는 거부', () => {
  assert.throws(() => findBlock(`${START}\n${START}\n${END}`), /깨졌습니다/)
  assert.throws(() => findBlock(`${START}\n`), /깨졌습니다/)
  assert.throws(() => findBlock(`${END}\n${START}`), /앞에 있습니다/)
  assert.equal(findBlock('구간 없음'), null)
})

test('줄 차이와 줄임', () => {
  const lines = diffLines('a\nb\nc\nd\ne\nf\ng', 'a\nb\nc\nX\ne\nf\ng')
  assert.deepEqual(lines.filter((l) => l.op !== ' '), [
    { op: '-', text: 'd' },
    { op: '+', text: 'X' }
  ])
  assert.deepEqual(compactDiff(lines, 1).map((l) => l.op + l.text), [' …', ' c', '-d', '+X', ' e', ' …'])
})

test('쓰기 허용: 봇 홈 바로 아래 SOUL.md가 아니면 파일을 보기도 전에 거부', async () => {
  const bots = '/home/me/.orca/bots'
  const ids = new Set(['b1'])
  for (const path of [
    '/home/me/.orca/bots/bot-1/AGENTS.md',
    '/home/me/.orca/bots/SOUL.md',
    '/home/me/.orca/bots/bot-1/memory/SOUL.md',
    '/home/me/.orca/bots/../x/SOUL.md',
    '/home/me/workspace/app/SOUL.md'
  ]) {
    assert.match((await soulRefusal(path, bots, ids)) ?? '', /SOUL.md만/, path)
  }
})

test('워커 기준 0이면 {workerLimit}이 든 지침 줄을 빼고 나머지는 그대로 둠', () => {
  const sections = [{ title: '워커', chief: [], member: ['코드는 워커에게 맡김', '워커는 {workerLimit}개를 넘기지 않음'] }]
  const off = guideText('팀원', { ...N, workerLimit: 0, sections })
  assert.equal(off, '## 사무실 지침(팀원)\n\n### 워커\n\n- 코드는 워커에게 맡김')
  assert.ok(!/0개/.test(guideText('팀원', { ...N, workerLimit: 0 })))
  assert.match(guideText('팀원', { ...N, sections }), /- 워커는 4개를 넘기지 않음/)
})

test('0.8.9 구간 표시: 옛 표시도 구간으로 읽고, 다시 쓰면 새 표시', () => {
  const old = `# 봇\n\n${OLD_START}\n<!-- 안내 -->\n\n## 사무실 지침(팀장)\n\n- 지침\n\n${OLD_END}\n뒤 글\n`
  assert.ok(findBlock(old))
  assert.equal(guideRoleOf(old), '팀장')
  assert.equal(removeBlock(old), '# 봇\n뒤 글\n')
  assert.equal(outside(old), outside(old.split(OLD_START).join(START).split(OLD_END).join(END)))
  const { next, mode } = applyBlock(old, soulBlock('총괄 팀장', N))
  assert.equal(mode, 'replace')
  assert.ok(next.includes(START) && next.includes(END) && !next.includes(OLD_START) && !next.includes(OLD_END))
  // 새·옛 표시를 합쳐 한 쌍이 아니면 깨진 것
  assert.throws(() => findBlock(`${OLD_START}\n${START}\n${END}`), /깨졌습니다/)
})

test('0.8.9 표시 바꾸기: 옛 표시 두 줄만 바꾸고 나머지는 한 글자도 그대로, 두 번 해도 같음', () => {
  const body = '# 봇\r\n\r\n주인 글 <!-- 주석 -->\r\n\r\n'
  const inner = '\r\n<!-- 안내 -->\r\n\r\n## 사무실 지침(팀장)\r\n\r\n- 지침 HOM 그대로\r\n\r\n'
  const old = `${body}${OLD_START}${inner}${OLD_END}\r\n끝\r\n`
  const first = renameMarkers(old)
  assert.ok('next' in first)
  assert.equal(first.next, `${body}${START}${inner}${END}\r\n끝\r\n`)
  // 두 번째는 옛 표시가 없어 건너뜀(결과 같음)
  assert.deepEqual(renameMarkers(first.next), { skip: '옛 표시가 없습니다.' })
  // 새·옛이 섞인 한 쌍은 옛 쪽만 바꿈
  const mixed = renameMarkers(`${OLD_START}\n가\n${END}\n`)
  assert.deepEqual(mixed, { next: `${START}\n가\n${END}\n` })
})

test('0.8.9 표시 바꾸기: 표시 없음·시작만·두 쌍·끝이 앞이면 바꾸지 않음', () => {
  assert.deepEqual(renameMarkers('# 봇\n'), { skip: '옛 표시가 없습니다.' })
  assert.deepEqual(renameMarkers(''), { skip: '옛 표시가 없습니다.' })
  for (const text of [`${OLD_START}\n가\n`, `${OLD_START}\n가\n${OLD_END}\n${OLD_START}\n나\n${OLD_END}\n`, `${OLD_END}\n가\n${OLD_START}\n`, `${START}\n${OLD_END}\n${OLD_END}\n`]) {
    const out = renameMarkers(text)
    assert.ok('skip' in out, text)
  }
})

test('옛 지침 구간: 비서실장·팀장 제목은 읽기만 하고, 팀장 지침은 새로 만들지 않음', () => {
  const block = (title: string) => `# 봇\n\n${START}\n${NOTICE}\n\n## 사무실 지침(${title})\n\n- 지침\n\n${END}\n`
  assert.equal(guideRoleOf(block('비서실장')), '비서실장')
  assert.equal(guideRoleOf(block('팀장')), '팀장')
  assert.equal(guideRoleOf(block('총괄 팀장')), '총괄 팀장')
  assert.equal(guideRoleOf(block('팀원')), '팀원')
  assert.throws(() => soulBlock('팀장' as never, N), /새로 지정할 수 없습니다/)
  assert.throws(() => guideText('비서실장' as never, N), /새로 지정할 수 없습니다/)
  // 옛 비서실장 구간에 총괄 팀장을 고르면 새 제목으로 바뀜
  const next = applyBlock(block('비서실장'), soulBlock('총괄 팀장', N))
  assert.equal(next.mode, 'replace')
  assert.equal(guideRoleOf(next.next), '총괄 팀장')
})

test('예시 문안: 총괄 팀장은 팀원에게 직접 지시하고, 팀원은 지시하지 않고 넘기며 사용자에게 직접 보고함', () => {
  const chief = guideText('총괄 팀장', KEPT)
  const member = guideText('팀원', KEPT)
  assert.match(chief, /^## 사무실 지침\(총괄 팀장\)/)
  assert.match(chief, /담당 팀원에게 직접 지시/)
  assert.match(member, /^## 사무실 지침\(팀원\)/)
  for (const line of ['다른 봇에게 업무를 지시하지 않음', '담당 밖의 일과 업무지침 관련 지시는 총괄 팀장에게 넘김', '결과는 사용자에게 직접 보고함', '등록 프로젝트의 워커', '5시간 80% 이상이거나 주간 90% 이상', '같은 시험은 최대 3번']) {
    assert.ok(member.includes(line), line)
  }
})

test('지침 다시 적용: 저장된 역할 그대로 구간만 새 문안으로, 같으면 null, 쓸 수 없으면 까닭', () => {
  const sections = [{ title: '보고', chief: ['새 총괄 줄'], member: ['새 팀원 줄'] }]
  const n = { ...N, sections }
  const old = (role: string) => `# 봇\n\n주인 글\n\n${START}\n${NOTICE}\n\n## 사무실 지침(${role})\n\n- 옛 줄\n\n${END}\n\n뒤 주인 글\n`
  for (const role of ['팀원', '총괄 팀장'] as const) {
    const out = reapplyBlock(old(role), n)
    assert.ok('next' in out && out.next !== null)
    assert.equal(out.role, role)
    assert.equal(outside(out.next), outside(old(role)))
    assert.ok(out.next.includes(role === '팀원' ? '새 팀원 줄' : '새 총괄 줄') && !out.next.includes('옛 줄'))
    assert.deepEqual(reapplyBlock(out.next, n), { role, next: null })
  }
  const skip = (text: string) => {
    const out = reapplyBlock(text, n)
    return 'skip' in out ? out.skip : ''
  }
  assert.match(skip('# 봇\n'), /구간 표시가 없습니다/)
  assert.match(skip(`${START}\n${START}\n${END}\n`), /깨졌습니다/)
  assert.match(skip(`${START}\n- 역할 없는 구간\n${END}\n`), /역할이 적혀 있지 않습니다/)
  assert.match(skip(old('팀장')), /옛 역할\(팀장\)/)
  assert.match(skip(old('비서실장')), /옛 역할\(비서실장\)/)
})

test('BOM이 있는 SOUL.md도 제목과 하는 일을 바로 읽고, 고쳐도 제목과 BOM이 남음', () => {
  const text = '\uFEFF# 봇\r\n\r\n옛 일\r\n\r\n뒤 글\r\n'
  assert.equal(soulPurpose(text), '옛 일')
  assert.equal(setSoulPurpose(text, '새 일'), '\uFEFF# 봇\r\n\r\n새 일\r\n\r\n뒤 글\r\n')
})
