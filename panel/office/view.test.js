import { assert, test } from 'orca/testing'
import { bareName, botStates, orgSortOf, sortBots, afterSave, agoText, changedLabels, draftOf, editOf, memoryLines, restoreDraft, splitSoul, patchBots, effortChoices, effortOptions, exportSummary, guideChoices, initial, KEEP, modelChoices, modelLine, modelOptions, orNull, projectGuard, projectMeta, projectState, projectTags, resultLines, saveRequest, toggle, workerCount } from './view.js'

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

test('결과·요약·체크', () => {
  assert.deepEqual(resultLines({ name: 'a', ok: true, message: '됨' }), { ok: true, lines: ['a: 됨'] })
  assert.equal(resultLines([{ name: 'a', ok: true, message: '' }, { name: 'b', ok: false, message: '' }]).ok, false)
  assert.match(exportSummary({ bots: 4, automations: 2, projects: 6, plugins: 4, tools: 4, files: 15, bytes: 2048 }), /봇 4 .* 파일 15개\(2KB\)/)
  assert.deepEqual(toggle(['a'], 'b', true), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a', false), ['b'])
})

test('봇 상세 드롭다운: 그대로 없이 지금 값에 ✓, 기본값·지침 없음', () => {
  const cur = (list) => list.filter((c) => c.current).map((c) => c.value)
  assert.deepEqual(modelChoices(CATALOG, 'claude', 'sonnet').map((c) => c.value), ['opus', 'sonnet'])
  assert.deepEqual(cur(modelChoices(CATALOG, 'claude', 'sonnet')), ['sonnet'])
  assert.deepEqual(modelChoices(CATALOG, 'claude', null)[0], { value: '', label: 'Orca 기본값', current: true })
  assert.deepEqual(cur(effortChoices(CATALOG, 'claude', 'opus', 'high', 'opus')), ['high'])
  assert.deepEqual(cur(effortChoices(CATALOG, 'claude', 'sonnet', 'high', 'opus')), [])
  assert.deepEqual(guideChoices(null).map((c) => [c.label, c.current]), [['팀장 지침', false], ['비서실장 지침', false], ['없음', true]])
  assert.equal(guideChoices('broken')[0].label, '표시 깨짐')
  const d = { name: '봇', model: 'opus', effort: 'high', guide: '팀장', soul: 'a', soulHash: 's', memoryHash: 'm' }
  const keep = { soulHash: 's', forget: [], add: [], memoryHash: 'm' }
  assert.deepEqual(saveRequest(d, { model: 'opus', effort: 'high', guide: '팀장', soul: 'a', forget: [], add: '' }), { bot: '봇', model: null, effort: null, purpose: null, guide: 'keep', soul: null, ...keep })
  assert.deepEqual(saveRequest(d, { model: 'opus', effort: 'low', guide: 'none', soul: 'b', forget: [], add: '' }), { bot: '봇', model: null, effort: 'low', purpose: null, guide: 'none', soul: 'b', ...keep })
})

test('프로젝트 두 줄', () => {
  const row = { name: 'a', path: '/home/me/w/a', home: '~/w/a', kind: 'folder', hidden: true, candidate: false, idleHours: 1, lastUsedAt: 0, protections: ['일하는 워커 1개'], unregisterBlocks: [] }
  assert.deepEqual(projectTags(row), ['숨김', '보호'])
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

// 조직 탭 정렬(0.9.2). 이 컴퓨터 봇과 연결된 컴퓨터(윈도우) 봇이 섞여 있음
const SORT_BOTS = [
  { id: 'r1', name: '[3팀] 기획', role: '그 밖', paused: false, computer: '윈도우' },
  { id: 'l1', name: '비서실장', role: '비서실장', paused: false, computer: null },
  { id: 'l2', name: '[1팀] 팀장', role: '팀장', paused: false, computer: null },
  { id: 'r2', name: '[2팀] 디자인', role: '그 밖', paused: false, computer: '윈도우' },
  { id: 'l3', name: '[1팀] 개발', role: '그 밖', paused: true, computer: null },
  { id: 'l4', name: '[10팀] 가나', role: '그 밖', paused: false, computer: null },
  { id: 'm1', name: '[2팀] 다라', role: '팀장', paused: false, computer: '맥' }
]
const names = (list) => list.map((b) => b.name)

test('정렬: 기존 순서는 그대로, 팀순은 말머리 숫자순이고 말머리 없는 봇은 맨 뒤', () => {
  assert.deepEqual(names(sortBots(SORT_BOTS, 'given')), names(SORT_BOTS))
  assert.deepEqual(names(sortBots(SORT_BOTS, 'team')), ['[1팀] 개발', '[1팀] 팀장', '[2팀] 다라', '[2팀] 디자인', '[3팀] 기획', '[10팀] 가나', '비서실장'])
  // 원래 목록은 바꾸지 않는다
  assert.equal(SORT_BOTS[0].id, 'r1')
  assert.equal(orgSortOf('없는 값'), 'given')
  assert.equal(orgSortOf('status'), 'status')
})

test('정렬: 이름순은 말머리를 뺀 가나다순, 직책순은 비서실장·팀장·그 밖', () => {
  assert.equal(bareName('[1팀] 개발'), '개발')
  assert.deepEqual(names(sortBots(SORT_BOTS, 'name')), ['[10팀] 가나', '[1팀] 개발', '[3팀] 기획', '[2팀] 다라', '[2팀] 디자인', '비서실장', '[1팀] 팀장'])
  assert.deepEqual(names(sortBots(SORT_BOTS, 'role')), ['비서실장', '[2팀] 다라', '[1팀] 팀장', '[10팀] 가나', '[1팀] 개발', '[3팀] 기획', '[2팀] 디자인'])
  // 누를 때마다 같은 순서
  assert.deepEqual(names(sortBots([...SORT_BOTS].reverse(), 'role')), names(sortBots(SORT_BOTS, 'role')))
})

test('정렬: 작업 상태순은 작업 중·답 대기·선행 대기·시작 전·쉬는 중·멈춤·상태 모름', () => {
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
  assert.deepEqual(names(sortBots(SORT_BOTS, 'status', states)), ['[3팀] 기획', '[1팀] 팀장', '[10팀] 가나', '[2팀] 디자인', '비서실장', '[1팀] 개발', '[2팀] 다라'])
  // 대화를 다 읽지 못한 컴퓨터의 일 없는 봇도 상태 모름. 일이 보인 봇은 그 상태
  const partial = botStates({ ...board, offline: [], chatsUnread: ['윈도우'] }, SORT_BOTS)
  assert.equal(partial.get('r1'), 'working')
  assert.equal(partial.get('m1'), 'idle')
  // 작업 현황을 아직 읽지 못했으면 모두 상태 모름이고, 카드는 하나도 빠지지 않는다
  const none = botStates(null, SORT_BOTS)
  assert.ok([...none.values()].every((v) => v === 'unknown'))
  assert.equal(sortBots(SORT_BOTS, 'status', none).length, SORT_BOTS.length)
  assert.equal(sortBots(SORT_BOTS, 'status', new Map()).length, SORT_BOTS.length)
})
