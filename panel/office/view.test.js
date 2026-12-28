import { assert, test } from 'orca/testing'
import { BOT_LOADS, BOT_STATES, ORG_SORTS, botLoads, botStates, botWork, orgSortOf, sortBots, afterSave, agoText, changedLabels, draftOf, editOf, memoryLines, restoreDraft, splitSoul, keepEol, patchBots, effortChoices, effortOptions, exportSummary, guideChoices, initial, KEEP, modelChoices, modelLine, modelOptions, newFailures, orNull, projectGuard, projectMarks, projectMeta, projectState, projectTags, resultLines, saveRequest, toggle, workerCount } from './view.js'

const CATALOG = {
  agents: {
    claude: {
      models: [
        { id: 'opus', label: 'Opus', isDefault: true, efforts: ['low', 'high'] },
        { id: 'sonnet', label: 'Sonnet', isDefault: false, efforts: ['low'] }
      ]
    }
  }
}

test('모델·강도 고르기: 맨 앞은 바꾸지 않음, 모델을 고르면 그 모델의 강도만', () => {
  assert.deepEqual(modelOptions(CATALOG, 'claude', '그대로').map((o) => o.label), ['그대로', 'Opus (기본)', 'Sonnet'])
  assert.deepEqual(effortOptions(CATALOG, 'claude', 'sonnet', '그대로').map((o) => o.value), [KEEP, 'low'])
  assert.deepEqual(effortOptions(CATALOG, 'claude', KEEP, '그대로').map((o) => o.value), [KEEP, 'low', 'high'])
  assert.deepEqual(modelOptions(null, 'codex', '기본').length, 1)
  assert.equal(orNull(KEEP), null)
  assert.equal(orNull('opus'), 'opus')
})

test('카드·프로젝트 글', () => {
  assert.equal(initial('개발팀장'), '개')
  assert.equal(initial(''), '?')
  assert.equal(modelLine({ agent: 'claude', model: null, effort: null }), 'claude · Orca 기본값 / 기본')
  assert.equal(modelLine({ agent: 'claude', model: 'opus', effort: null }), 'claude · opus / 기본')
  const row = { hidden: false, candidate: true, idleHours: 40.6, protections: [], unregisterBlocks: ['열린 터미널 1개'] }
  assert.equal(projectState(row), '보임 · 40시간 안 씀')
  assert.equal(projectGuard(row), '삭제 불가: 열린 터미널 1개')
  assert.equal(projectGuard({ ...row, protections: ['일하는 워커 1개'] }), '일하는 워커 1개')
})

test('0.9.59 새 실패만 한 번 알림: 성공·기다림·더 새 요청은 빼고, 설치 전 자동 적용 실패도 알리지 않음', () => {
  const ask = (id, state, outcomes = []) => ({ id, computer: '맥북', state, outcomes })
  const auto = { at: 5, rows: [{ name: '문서 봇', status: 'failed', reason: '쓰기 거절' }, { name: '비서 봇', status: 'skip', reason: '역할 없음' }] }
  const quiet = [ask('r1', 'sent'), ask('r2', 'older'), ask('r3', 'done', [{ name: '개발 봇', ok: true, message: '' }])]
  assert.deepEqual(newFailures(quiet, null, null), { told: [], list: [] })
  assert.deepEqual(newFailures(quiet, auto, null), { told: ['auto:5'], list: [] })
  const asks = [ask('r4', 'off'), { ...ask('o1', 'timeout'), bot: '자료 봇' }, ask('r5', 'done', [{ name: '개발 봇', ok: true, message: '' }, { name: '연구 봇', ok: false, message: '파일 없음' }])]
  const first = newFailures([...quiet, ...asks], auto, [])
  assert.deepEqual(first.list.map((o) => `${o.name}: ${o.message}`), ['맥북 · 지침 다시 적용: 받기 꺼짐', '맥북 · 자료 봇: 시간 초과(30분 넘게 결과 없음)', '맥북 · 연구 봇: 파일 없음', '문서 봇: 쓰기 거절'])
  assert.deepEqual(newFailures([...quiet, ...asks], auto, first.told), { told: first.told, list: [] })
})

test('결과·요약·체크', () => {
  assert.deepEqual(resultLines({ name: 'a', ok: true, message: '됨' }), { ok: true, lines: ['a: 됨'] })
  assert.equal(resultLines([{ name: 'a', ok: true, message: '' }, { name: 'b', ok: false, message: '' }]).ok, false)
  assert.match(exportSummary({ bots: 4, automations: 2, projects: 6, plugins: 4, tools: 4, files: 15, bytes: 2048 }), /봇 4 .* 파일 15개\(2KB\)/)
  assert.deepEqual(toggle(['a'], 'b', true), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a', false), ['b'])
})

test('봇 상세 드롭다운: 그대로 없이 지금 값에 ✓, 기본값·지침 없음', () => {
  const cur = (list) => list.filter((c) => c.current).map((c) => c.value)
  assert.deepEqual(modelChoices(CATALOG, 'claude', 'sonnet').map((c) => c.value), ['', 'opus', 'sonnet'])
  assert.deepEqual(cur(modelChoices(CATALOG, 'claude', 'sonnet')), ['sonnet'])
  assert.deepEqual(modelChoices(CATALOG, 'claude', null)[0], { value: '', label: 'Orca 기본값', current: true })
  assert.deepEqual(cur(effortChoices(CATALOG, 'claude', 'opus', 'high', 'opus')), ['high'])
  assert.deepEqual(cur(effortChoices(CATALOG, 'claude', 'sonnet', 'high', 'opus')), [])
  assert.equal(effortChoices(CATALOG, 'claude', 'sonnet', 'high', 'opus')[0].label, '기본')
  assert.deepEqual(guideChoices(null).map((c) => [c.label, c.current]), [['총괄 팀장 지침', false], ['팀원 지침', false], ['없음', true]])
  assert.equal(guideChoices('broken')[0].label, '표시 깨짐')
  // 옛 구간은 지금 값일 때만 보이고 고를 목록에는 없음
  assert.deepEqual(guideChoices('팀장').map((c) => [c.value, c.label, c.current]), [['팀장', '팀장 지침(옛 문안)', true], ['총괄 팀장', '총괄 팀장 지침', false], ['팀원', '팀원 지침', false], ['none', '없음', false]])
  assert.equal(guideChoices('비서실장')[0].label, '총괄 팀장 지침(옛 문안)')
  const d = { name: '봇', model: 'opus', effort: 'high', guide: '팀장', soul: 'a', soulHash: 's', memoryHash: 'm' }
  const keep = { soulHash: 's', forget: [], add: [], memoryHash: 'm' }
  assert.deepEqual(saveRequest(d, { model: 'opus', effort: 'high', guide: '팀장', soul: 'a', forget: [], add: '' }), { bot: '봇', model: null, effort: null, purpose: null, guide: 'keep', soul: null, ...keep })
  assert.deepEqual(saveRequest(d, { model: 'opus', effort: 'low', guide: 'none', soul: 'b', forget: [], add: '' }), { bot: '봇', model: null, effort: 'low', purpose: null, guide: 'none', soul: 'b', ...keep })
})

test('봇 상세: 정해 둔 모델과 강도를 Orca 기본값으로 되돌려 저장', () => {
  const d = { name: '봇', model: 'opus', effort: 'high', guide: null, soul: 'a', soulHash: 's', memoryHash: 'm' }
  const send = (model, effort) => {
    const req = saveRequest(d, { ...editOf(d), model, effort })
    return [req.model, req.effort]
  }
  assert.deepEqual(send('', ''), ['default', 'default'])
  assert.deepEqual(send('opus', ''), [null, 'default'])
  assert.deepEqual(send('', 'high'), ['default', 'high'])
  assert.deepEqual(changedLabels(d, { ...editOf(d), model: '', effort: '' }), ['모델', '추론 강도'])
})

test('프로젝트 두 줄', () => {
  const row = { name: 'a', path: '/home/me/w/a', home: '~/w/a', kind: 'folder', hidden: true, candidate: false, idleHours: 1, lastUsedAt: 0, protections: ['일하는 워커 1개'], unregisterBlocks: [] }
  assert.deepEqual(projectTags(row), ['보호'])
  assert.deepEqual(projectMarks({ missing: true, protections: [], unregisterBlocks: ['열린 터미널 1개'] }), [{ mark: '⚠️', text: '폴더를 찾을 수 없음' }, { mark: '🚫', text: '삭제할 수 없음: 열린 터미널 1개' }])
  assert.deepEqual(projectMarks({ missing: false, protections: [], unregisterBlocks: [] }), [])
  assert.equal(projectMeta(row, 1), '~/w/a · 폴더 · 쓴 적 없음')
  assert.equal(projectMeta({ ...row, lastUsedAt: 1 }, 1 + 3 * 86_400_000), '~/w/a · 폴더 · 3일 전')
  assert.equal(agoText(90 * 60_000), '1시간 전')
})

test('0.6.0 저장 줄: 바뀐 항목, 저장 뒤 값, 목록 카드', () => {
  const d = { name: '봇', model: 'opus', effort: 'high', guide: '팀장', soul: 'a', purpose: '일' }
  assert.deepEqual(changedLabels(d, editOf(d)), [])
  assert.deepEqual(changedLabels(d, { ...editOf(d), model: 'sonnet', effort: 'low' }), ['모델', '추론 강도'])
  assert.deepEqual(changedLabels(d, { ...editOf(d), guide: 'none', soul: 'b' }), ['지침', 'SOUL.md'])
  // 저장 성공: 워커가 돌려준 새 값으로, ✓도 새 값(current)
  const saved = { ...d, model: 'sonnet', effort: 'low' }
  const ok = afterSave({ ...editOf(d), model: 'sonnet', effort: 'low' }, { detail: saved, failed: [] })
  assert.deepEqual([ok.model, ok.effort], ['sonnet', 'low'])
  assert.deepEqual(modelChoices(CATALOG, 'claude', saved.model).filter((c) => c.current).map((c) => c.value), ['sonnet'])
  assert.deepEqual(changedLabels(saved, ok), [])
  // 모델 실패: 모델·강도는 저장 전 값, SOUL.md 실패: 지침은 되돌리고 쓴 글은 남김
  const fail = afterSave({ ...editOf(d), model: 'sonnet', guide: 'none', soul: 'b' }, { detail: d, failed: ['model', 'soul'] })
  assert.deepEqual([fail.model, fail.guide, fail.soul], ['opus', '팀장', 'b'])
  assert.deepEqual(afterSave(editOf(d), { detail: null, failed: [] }), editOf(d))
  assert.deepEqual(patchBots([{ name: '봇', model: 'opus', effort: 'high' }, { name: '남', model: null }], saved).map((b) => b.model), ['sonnet', null])
})

test('0.8.0 봇 상세: SOUL.md 지침 구간 나누기, MEMORY.md 줄 지우기·더하기, 밖에서 바뀐 글, 초안', () => {
  const block = '<!-- HOM 지침 시작 -->\n지침\n<!-- HOM 지침 끝 -->'
  assert.deepEqual(splitSoul(`앞\n${block}\n뒤\n`), { before: '앞\n', block, after: '\n뒤\n' })
  assert.deepEqual(splitSoul('구간 없음'), { before: '구간 없음', block: '', after: '' })
  // 표시가 깨지면(시작이 둘) 나누지 않음
  assert.equal(splitSoul(`${block}\n<!-- HOM 지침 시작 -->`).block, '')
  // 0.8.9 새 표시도 같게 나누고, 새·옛 표시를 합쳐 한 쌍이 아니면 나누지 않음
  const newBlock = '<!-- 사무실 지침 시작 -->\n지침\n<!-- 사무실 지침 끝 -->'
  assert.deepEqual(splitSoul(`앞\n${newBlock}\n뒤\n`), { before: '앞\n', block: newBlock, after: '\n뒤\n' })
  assert.equal(splitSoul(`${newBlock}\n${block}`).block, '')
  assert.deepEqual(memoryLines('# M\r\n- 가\n\n- 나\n'), ['# M', '- 가', '- 나'])
  assert.deepEqual(memoryLines(null), [])
  const d = { name: '봇', model: 'opus', effort: 'high', guide: '팀장', soul: 'a', memory: '- 가\n- 나\n', soulHash: 's1', memoryHash: 'm1' }
  const e = { ...editOf(d), forget: ['- 가'], add: ' - 다 \n\n' }
  assert.deepEqual([saveRequest(d, e).forget, saveRequest(d, e).add], [['- 가'], ['- 다']])
  assert.deepEqual(changedLabels(d, e), ['MEMORY.md'])
  // SOUL.md가 밖에서 바뀜: 새 글을 보이고 고친 글은 lost로
  const fresh = { ...d, soul: 'z', soulHash: 's2' }
  const lost = afterSave({ ...editOf(d), soul: '내 글' }, { detail: fresh, failed: ['soul'], changed: ['soul'] })
  assert.deepEqual([lost.soul, lost.lost], ['z', '내 글'])
  // MEMORY.md 실패: 아직 있는 줄의 지우기 표시와 더할 글은 남김
  const mem = afterSave(e, { detail: { ...d, memory: '- 나\n' }, failed: ['memory'] })
  assert.deepEqual([mem.forget, mem.add], [[], ' - 다 \n\n'])
  // 초안: 파일이 그대로면 되살리고, 바뀌었으면 SOUL.md 글만 lost로
  const draft = draftOf(d, { ...editOf(d), soul: '초안' })
  assert.equal(restoreDraft(d, draft).edit.soul, '초안')
  const moved = restoreDraft(fresh, draft)
  assert.deepEqual([moved.edit.soul, moved.edit.lost], ['z', '초안'])
  assert.deepEqual(restoreDraft(d, { ...draft, bot: '남' }).edit, editOf(d))
  assert.deepEqual(restoreDraft(d, null).edit, editOf(d))
})

test('일하는 워커 계기판: 기준 0이면 수만, 넘으면 warn', () => {
  assert.deepEqual(workerCount(9, 0), { text: '9개', warn: false })
  assert.deepEqual(workerCount(5, 4), { text: '5개 / 기준 4개', warn: true })
  assert.deepEqual(workerCount(4, 4), { text: '4개 / 기준 4개', warn: false })
})

// 조직 탭 정렬(0.9.2, 0.9.5에 기준을 바꿈). 이 컴퓨터 봇과 연결된 컴퓨터(윈도우·맥) 봇이 섞여 있음.
// 이름에 괄호가 있어도 자르지 않는다
const SORT_BOTS = [
  { id: 'r1', name: '[3팀] 기획', computer: '윈도우' },
  { id: 'l1', name: '비서실장', computer: null },
  { id: 'l2', name: '[1팀] 팀장', computer: null },
  { id: 'r2', name: '[2팀] 디자인', computer: '윈도우' },
  { id: 'l3', name: '[1팀] 개발', paused: true, computer: null },
  { id: 'l4', name: '[10팀] 가나', computer: null },
  { id: 'm1', name: '[2팀] 다라', computer: '맥' }
]
const names = (list) => list.map((b) => b.name)
const w = (outcome) => ({ outcome })
const LOAD_BOARD = {
  open: [
    // l1: 진행 중 항목에 일하는 워커
    { status: 'in_progress', labels: { botId: 'l1' }, workers: [w('succeeded'), w('running')] },
    // l2: 진행 중 항목이 있지만 워커는 끝남
    { status: 'in_progress', labels: { botId: 'l2' }, workers: [w('succeeded')] },
    // l3: 주인 확인 필요·기다림·시작 전만 있음
    { status: 'needs_you', labels: { botId: 'l3' }, workers: [] },
    { status: 'waiting', labels: { botId: 'l3' }, workers: [w('failed')] },
    { status: 'planned', labels: { botId: 'l3' }, workers: [] },
    // r1: 진행 중이 아닌 항목이어도 일하는 워커가 있으면 바쁨
    { status: 'waiting', labels: { botId: 'r1' }, workers: [w('running')] },
    { status: 'in_progress', labels: { botId: null }, workers: [w('running')] }
  ],
  waitingChats: [],
  // l4: 열린 항목 없이 대화만 일함
  workingChats: [{ labels: { botId: 'l4' } }],
  // 맥은 연결되지 않아 읽지 못함
  offline: [{ name: '맥' }],
  chatsUnread: ['윈도우']
}

test('봇 카드 라벨: 일하는 워커가 있으면 바쁨, 진행 중 항목만 있으면 보통, 둘 다 없으면 한가함, 읽지 못하면 넣지 않음', () => {
  assert.deepEqual(BOT_LOADS.map((s) => s.label), ['바쁨', '보통', '한가함'])
  const loads = botLoads(LOAD_BOARD, SORT_BOTS)
  assert.deepEqual(Object.fromEntries(loads), { r1: 'busy', l1: 'busy', l2: 'normal', r2: 'idle', l3: 'idle', l4: 'normal' })
  assert.equal(loads.has('m1'), false)
  // 작업 현황을 읽지 못했으면 아무 봇에도 라벨이 없다
  assert.equal(botLoads(null, SORT_BOTS).size, 0)
})

test('봇 카드 맡은 일: 열린 항목 제목과 진행률, 단계가 없으면 null, 대표 카드는 펼쳐 각 봇에 넣음, 읽지 못하면 넣지 않음', () => {
  const step = (state) => ({ name: '단계', state, estimate: null })
  const board = {
    open: [
      { title: '로그인 화면 고치기', status: 'in_progress', labels: { botId: 'l2' }, steps: [step('done'), step('now'), step('left')] },
      { title: '문서 정리', status: 'planned', labels: { botId: 'l2' }, steps: [] },
      { title: '주인 확인', status: 'needs_you', labels: { botId: null }, steps: [] },
      // 대표 카드: 대표 항목은 l1, 묶인 실행 항목은 r1(닫힌 것은 뺌). rep 카드는 대표 카드 안에서 세므로 뺌
      {
        title: '새 기능 지시',
        status: 'in_progress',
        ownStatus: 'waiting',
        labels: { botId: 'l1' },
        steps: [step('done'), step('done')],
        members: [
          { closedAt: null, task: { title: '새 기능 만들기', status: 'in_progress', labels: { botId: 'r1' }, steps: [step('done'), step('done')] } },
          { closedAt: 1, task: { title: '끝난 일', status: 'in_progress', labels: { botId: 'r1' }, steps: [] } }
        ]
      },
      { title: '새 기능 만들기', status: 'needs_you', rep: 'x', labels: { botId: 'r1' }, steps: [] },
      { title: '맥 일', status: 'in_progress', labels: { botId: 'm1' }, steps: [] }
    ],
    offline: [{ name: '맥' }]
  }
  const work = botWork(board, SORT_BOTS)
  assert.deepEqual(work.get('l2'), [
    { title: '로그인 화면 고치기', percent: 33 },
    { title: '문서 정리', percent: null }
  ])
  assert.deepEqual(work.get('l1'), [{ title: '새 기능 지시', percent: 100 }])
  assert.deepEqual(work.get('r1'), [{ title: '새 기능 만들기', percent: 100 }])
  // 열린 항목이 없는 봇은 빈 목록(개수 0개)
  assert.deepEqual(work.get('l3'), [])
  // 연결되지 않은 컴퓨터의 봇과 작업 현황을 읽지 못했을 때는 넣지 않음
  assert.equal(work.has('m1'), false)
  assert.equal(botWork(null, SORT_BOTS).size, 0)
})

test('정렬: 고르지 않았거나 기존 순서·모르는 값은 이름 ↑, 0.9.4까지 저장된 팀순·이름순·직책순은 이름 ↑, 작업 상태순은 작업 상태 ↑', () => {
  sortBots(SORT_BOTS, 'name-asc')
  // 원래 목록은 바꾸지 않는다
  assert.equal(SORT_BOTS[0].id, 'r1')
  assert.deepEqual(['given', '없는 값', undefined, null].map(orgSortOf), ['name-asc', 'name-asc', 'name-asc', 'name-asc'])
  assert.deepEqual(ORG_SORTS.map((s) => s.value).map(orgSortOf), ORG_SORTS.map((s) => s.value))
  assert.deepEqual(['team', 'name', 'role', 'status'].map(orgSortOf), ['name-asc', 'name-asc', 'name-asc', 'load-asc'])
  assert.deepEqual(names(sortBots(SORT_BOTS, 'team')), names(sortBots(SORT_BOTS, 'name-asc')))
  assert.deepEqual(ORG_SORTS.map((s) => s.short), ['이름 ↑', '이름 ↓', '작업 상태 ↑', '작업 상태 ↓'])
})

test('배지: 작업 중·답 대기 배지는 0.9.4와 같이 작업 중·답 대기·선행 대기·시작 전·쉬는 중·멈춤·상태 모름', () => {
  assert.deepEqual(BOT_STATES.map((s) => s.label), ['작업 중', '답 대기', '선행 대기', '시작 전', '쉬는 중', '멈춤', '상태 모름'])
  const board = {
    open: [
      { status: 'planned', labels: { botId: 'l2' } },
      { status: 'in_progress', labels: { botId: 'l2' } },
      { status: 'waiting', labels: { botId: 'r2' } },
      { status: 'needs_you', labels: { botId: null } }
    ],
    waitingChats: [{ labels: { botId: 'l4' } }],
    workingChats: [{ labels: { botId: 'r1' } }],
    // 맥은 연결되지 않아 읽지 못함
    offline: [{ name: '맥' }],
    chatsUnread: []
  }
  const states = botStates(board, SORT_BOTS)
  assert.deepEqual(Object.fromEntries(states), { r1: 'working', l1: 'idle', l2: 'working', r2: 'waiting', l3: 'paused', l4: 'asking', m1: 'unknown' })
  // 대화를 다 읽지 못한 컴퓨터의 일 없는 봇도 상태 모름. 일이 보인 봇은 그 상태
  const partial = botStates({ ...board, offline: [], chatsUnread: ['윈도우'] }, SORT_BOTS)
  assert.equal(partial.get('r1'), 'working')
  assert.equal(partial.get('m1'), 'idle')
  // 작업 현황을 아직 읽지 못했으면 모두 상태 모름
  assert.ok([...botStates(null, SORT_BOTS).values()].every((v) => v === 'unknown'))
})

// 0.9.6 「답했음」으로 내린 답 대기 항목만 있는 봇은 답 대기가 아니라 작업 중으로 본다
test('답했음으로 내린 답 대기 항목은 작업 중으로 본다', () => {
  const board = { open: [{ status: 'needs_you', answered: true, labels: { botId: 'l1' } }], waitingChats: [], workingChats: [], offline: [], chatsUnread: [] }
  assert.equal(botStates(board, SORT_BOTS).get('l1'), 'working')
  const asking = { ...board, open: [{ status: 'needs_you', answered: false, labels: { botId: 'l1' } }] }
  assert.equal(botStates(asking, SORT_BOTS).get('l1'), 'asking')
})

test('정렬: 이름은 이름 전체 문자열을 그대로 비교하고 ↓는 그 반대', () => {
  const up = ['[10팀] 가나', '[1팀] 개발', '[1팀] 팀장', '[2팀] 다라', '[2팀] 디자인', '[3팀] 기획', '비서실장']
  assert.deepEqual(names(sortBots(SORT_BOTS, 'name-asc')), up)
  assert.deepEqual(names(sortBots(SORT_BOTS, 'name-desc')), [...up].reverse())
  // 괄호 안을 떼면 「가나」가 앞이지만 전체를 비교하므로 「[다] 나」가 앞. 구분 글자 ㅣ·|도 자르지 않는다
  const odd = [{ id: 'a', name: '가나' }, { id: 'b', name: '[다] 나' }, { id: 'c', name: '나ㅣ가' }, { id: 'd', name: '나|가' }]
  assert.deepEqual(names(sortBots(odd, 'name-asc')), names([...odd].sort((x, y) => x.name.localeCompare(y.name, 'ko'))))
  assert.equal(names(sortBots(odd, 'name-asc'))[0], '[다] 나')
  // 누를 때마다 같은 순서
  assert.deepEqual(names(sortBots([...SORT_BOTS].reverse(), 'name-desc')), names(sortBots(SORT_BOTS, 'name-desc')))
})

test('정렬: 작업 상태는 글자가 아니라 바쁨·보통·한가함 순서, 같으면 이름 ↑, 라벨 없는 봇은 어느 방향이든 맨 뒤', () => {
  const loads = botLoads(LOAD_BOARD, SORT_BOTS)
  assert.deepEqual(names(sortBots(SORT_BOTS, 'load-asc', loads)), ['[3팀] 기획', '비서실장', '[10팀] 가나', '[1팀] 팀장', '[1팀] 개발', '[2팀] 디자인', '[2팀] 다라'])
  assert.deepEqual(names(sortBots(SORT_BOTS, 'load-desc', loads)), ['[1팀] 개발', '[2팀] 디자인', '[10팀] 가나', '[1팀] 팀장', '[3팀] 기획', '비서실장', '[2팀] 다라'])
  // 작업 현황을 아직 읽지 못했으면 모두 라벨이 없어 이름 ↑이고, 카드는 하나도 빠지지 않는다
  const none = botLoads(null, SORT_BOTS)
  assert.deepEqual(names(sortBots(SORT_BOTS, 'load-desc', none)), names(sortBots(SORT_BOTS, 'name-asc')))
  assert.equal(sortBots(SORT_BOTS, 'load-asc').length, SORT_BOTS.length)
})

test('CRLF로 쓴 SOUL.md는 입력 칸에서 고쳐도 줄바꿈이 섞이지 않음', () => {
  assert.equal(keepEol('가\n나\n', '가\r\n'), '가\r\n나\r\n')
  assert.equal(keepEol('가\n나\n', '가\n'), '가\n나\n')
})
