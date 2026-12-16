import { assert, test } from 'orca/testing'
import { applyBlock, compactDiff, diffLines, END, EXAMPLE_SECTIONS, FOLLOW_UP_LINE, HANDOFF_LINE, findBlock, guideRoleOf, guideText, NOTICE, OLD_END, OLD_NOTICES, OLD_START, outside, refreshNotice, removeBlock, renameMarkers, soulBlock, soulRefusal, START } from './soul'

const N = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }

test('지침 문안: 사용자 파일의 문안을 역할마다 고르고 설정값을 채움, 없으면 일반 예시', () => {
  const sections = [
    { title: '보고', chief: ['맡긴 사실만 알림'], lead: ['결과를 직접 보고함'] },
    { title: '워커', chief: [], lead: ['워커는 {workerLimit}개까지', '5시간 {warn5h}%·주간 {warnWeekly}%면 미룸'] }
  ]
  const chief = guideText('비서실장', { ...N, sections })
  const lead = guideText('팀장', { ...N, sections })
  assert.equal(chief, '## 사무실 지침(비서실장)\n\n### 보고\n\n- 맡긴 사실만 알림')
  assert.match(lead, /### 워커\n\n- 워커는 4개까지\n- 5시간 80%·주간 90%면 미룸/)
  assert.match(guideText('팀장', { ...N, workerLimit: 6, sections }), /6개까지/)
  // 파일이 없으면 일반 예시 문안. 역할 제목은 같아 지침 드롭다운이 역할을 알아봄
  assert.match(guideText('팀장', N), /^## 사무실 지침\(팀장\)/)
  assert.match(guideText('팀장', N), /4개를 넘기지 않음/)
})

test('구간이 없으면 끝에 더하고, 있으면 구간만 바꿈(구간 밖은 그대로)', () => {
  const owner = '# 봇\n\n주인 글\n'
  const first = applyBlock(owner, soulBlock('팀장', N))
  assert.equal(first.mode, 'insert')
  assert.ok(first.next.startsWith(owner))
  const withTail = first.next + '\n## 주인이 뒤에 더한 절\n'
  const second = applyBlock(withTail, soulBlock('비서실장', N))
  assert.equal(second.mode, 'replace')
  assert.equal(outside(second.next), outside(withTail))
  assert.match(second.next, /주인이 뒤에 더한 절/)
  assert.equal(applyBlock(second.next, soulBlock('비서실장', N)).mode, 'same')
})

test('안내는 합친 플러그인의 조직 탭을 가리키고, 구간 표시는 0.8.9부터 새 표시이며, 옛 안내만 다른 구간은 같음으로 봄', () => {
  assert.match(NOTICE, /Hossam OrcaBoard 조직 탭/)
  assert.equal(START, '<!-- 사무실 지침 시작 -->')
  assert.equal(END, '<!-- 사무실 지침 끝 -->')
  assert.equal(soulBlock('팀장', N).includes('HOM'), false)
  assert.equal(/HOM 지침 탭|Hossam Office Manager/.test(soulBlock('팀장', N)), false)
  const fresh = applyBlock('# 봇\n', soulBlock('팀장', N)).next
  for (const notice of [
    '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 지침 탭에서 반영하세요. -->',
    '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 사무실 관리의 봇 상세 화면에서 바꾸세요. -->',
    '<!-- 이 구간은 hossam-orcaboard가 관리합니다. 고치려면 hossam-orcaboard 조직 탭에서 봇을 눌러 바꾸세요. -->'
  ]) {
    const old = fresh.replace(NOTICE, notice)
    assert.equal(applyBlock(old, soulBlock('팀장', N)).mode, 'same')
    assert.equal(refreshNotice(old), fresh)
  }
})

// 0.9.6: 안내 글의 이름을 Hossam OrcaBoard로 바꿈. 0.9.5까지의 컴퓨터가 쓴(또는 동기화로 받은) SOUL.md도 같은 구간 하나로 읽는다
test('0.9.5까지의 안내가 든 SOUL.md는 같음으로 보고, 다시 넣어도 구간이 하나뿐임', () => {
  const OLD = '<!-- 이 구간은 hossam-orcaboard가 관리합니다. 고치려면 hossam-orcaboard 조직 탭에서 봇을 눌러 바꾸세요. -->'
  assert.ok(OLD_NOTICES.includes(OLD))
  const owner = '# 봇\n\n주인 글\n'
  const old = applyBlock(owner, soulBlock('팀장', N)).next.replace(NOTICE, OLD)
  assert.ok(old.includes(OLD) && !old.includes(NOTICE))
  assert.equal(applyBlock(old, soulBlock('팀장', N)).mode, 'same')
  const again = applyBlock(old, soulBlock('비서실장', N)).next
  assert.equal(again.split(START).length - 1, 1)
  assert.equal(again.split(END).length - 1, 1)
  assert.ok(again.includes(NOTICE) && !again.includes(OLD))
  assert.equal(outside(again), outside(old))
  assert.equal(refreshNotice(old).includes(OLD), false)
})

test('예시 문안에 채팅으로 답을 받으면 항목 상태를 되돌리는 줄이 있음', () => {
  const line = '채팅에서 답을 받으면 다른 일보다 먼저 항목 상태를 진행 중으로 되돌리고 답 내용을 기록에 남김'
  const asking = EXAMPLE_SECTIONS.find((s) => s.title === '주인에게 묻는 방법')
  assert.deepEqual([asking?.chief, asking?.lead], [[line], [line]])
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
  assert.match(guideText('팀장', n), new RegExp(`### 주인에게 묻는 방법\n\n- ${line}`))
  assert.match(guideText('비서실장', n), new RegExp(`- ${line}`))
})

test('예시 문안에 「이어서 지시」 표시를 받으면 새 항목을 만들지 않는 줄이 두 역할 모두 있음(0.9.8)', () => {
  const follow = EXAMPLE_SECTIONS.find((s) => s.title === '이어서 지시')
  assert.deepEqual([follow?.chief, follow?.lead], [[FOLLOW_UP_LINE], [FOLLOW_UP_LINE]])
  // 카드가 붙이는 표시와 같은 모양
  assert.ok(FOLLOW_UP_LINE.startsWith('`[항목 #N에 이어서]`'))
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
  for (const role of ['팀장', '비서실장'] as const) assert.ok(guideText(role, n).includes(`### 이어서 지시\n\n- ${FOLLOW_UP_LINE}`))
})

test('예시 문안의 「보고」 절에 메시지 번호를 항목 기록에 적는 줄이 두 역할 모두 있음', () => {
  const report = EXAMPLE_SECTIONS.find((s) => s.title === '보고')
  assert.ok(report?.chief.includes(HANDOFF_LINE) && report.lead.includes(HANDOFF_LINE))
  assert.ok(HANDOFF_LINE.includes('`msg_…`'))
  const n = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
  for (const role of ['팀장', '비서실장'] as const) assert.ok(guideText(role, n).includes(`- ${HANDOFF_LINE}`))
})

test('CRLF 파일은 CRLF로 더함, 빈 파일도 됨', () => {
  const { next } = applyBlock('# 봇\r\n', soulBlock('팀장', N))
  assert.equal(next.replace(/\r\n/g, '').includes('\n'), false)
  assert.ok(applyBlock('', soulBlock('팀장', N)).next.startsWith(START))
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
  const sections = [{ title: '워커', chief: [], lead: ['코드는 워커에게 맡김', '워커는 {workerLimit}개를 넘기지 않음'] }]
  const off = guideText('팀장', { ...N, workerLimit: 0, sections })
  assert.equal(off, '## 사무실 지침(팀장)\n\n### 워커\n\n- 코드는 워커에게 맡김')
  assert.ok(!/0개/.test(guideText('팀장', { ...N, workerLimit: 0 })))
  assert.match(guideText('팀장', { ...N, sections }), /- 워커는 4개를 넘기지 않음/)
})

test('0.8.9 구간 표시: 옛 표시도 구간으로 읽고, 다시 쓰면 새 표시', () => {
  const old = `# 봇\n\n${OLD_START}\n<!-- 안내 -->\n\n## 사무실 지침(팀장)\n\n- 지침\n\n${OLD_END}\n뒤 글\n`
  assert.ok(findBlock(old))
  assert.equal(guideRoleOf(old), '팀장')
  assert.equal(removeBlock(old), '# 봇\n뒤 글\n')
  assert.equal(outside(old), outside(old.split(OLD_START).join(START).split(OLD_END).join(END)))
  const { next, mode } = applyBlock(old, soulBlock('비서실장', N))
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
