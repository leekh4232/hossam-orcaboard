// 0.9.0 다른 컴퓨터 봇과의 짝(복구 대상·동기화)
import { assert, test } from 'orca/testing'
import { choiceProblems, defaultChoices, recommendTarget, renameSelf, stripTag } from './pairing'

test('말머리를 뺀 이름으로 짝을 추천하고, 같은 이름이 먼저이며, 후보가 둘이면 고르지 않음', () => {
  assert.equal(stripTag('[1팀] 개발팀장'), '개발팀장')
  assert.equal(stripTag('개발팀장'), '개발팀장')
  const local = ['[2팀] 개발팀장', '[2팀] 교무팀장', '[1팀] 교무팀장']
  assert.equal(recommendTarget('[1팀] 개발팀장', local), '[2팀] 개발팀장')
  assert.equal(recommendTarget('[1팀] 교무팀장', local), '[1팀] 교무팀장')
  assert.equal(recommendTarget('[3팀] 교무팀장', local), null)
  assert.equal(recommendTarget('비서실장', local), null)
  assert.deepEqual(defaultChoices(['[1팀] 개발팀장', '비서실장'], local), [
    { source: '[1팀] 개발팀장', mode: 'append', target: '[2팀] 개발팀장', newName: null },
    { source: '비서실장', mode: 'skip', target: null, newName: null }
  ])
})

test('고른 값 검사: 같은 대상 두 번, 이 컴퓨터에 없는 대상, 연결된 컴퓨터와 겹치는 새 이름', () => {
  const local = ['[2팀] 개발팀장', '[2팀] 비서실장']
  const all = [...local, '[1팀] 개발팀장']
  const sources = ['[1팀] 개발팀장', '[1팀] 비서실장']
  const pick = (a: object, b: object) => [{ source: sources[0], target: null, newName: null, mode: 'skip', ...a }, { source: sources[1], target: null, newName: null, mode: 'skip', ...b }] as never
  assert.deepEqual(choiceProblems(pick({ mode: 'append', target: '[2팀] 개발팀장' }, { mode: 'overwrite', target: '[2팀] 비서실장' }), sources, local, all), [])
  assert.match(choiceProblems(pick({ mode: 'append', target: '[2팀] 개발팀장' }, { mode: 'overwrite', target: '[2팀] 개발팀장' }), sources, local, all).join(), /같은 봇/)
  assert.match(choiceProblems(pick({ mode: 'append', target: '[1팀] 개발팀장' }, {}), sources, local, all).join(), /이 컴퓨터의 봇이 아닙니다/)
  assert.match(choiceProblems(pick({ mode: 'append' }, {}), sources, local, all).join(), /대상 봇을 골라/)
  assert.match(choiceProblems(pick({ mode: 'new', newName: '[1팀] 개발팀장' }, {}), sources, local, all).join(), /이미 있는 이름/)
  assert.match(choiceProblems(pick({ mode: 'new', newName: '' }, {}), sources, local, all).join(), /이름을 적어/)
  assert.match(choiceProblems(pick({ mode: 'new', newName: '새봇' }, { mode: 'new', newName: '새봇' }), sources, local, all).join(), /두 번/)
})

test('글 안의 자기 이름만 대상 이름으로 바꿈', () => {
  assert.equal(renameSelf('# [1팀] 개발팀장\n나는 [1팀] 개발팀장, [1팀] 비서실장과 일함', '[1팀] 개발팀장', '[2팀] 개발팀장'), '# [2팀] 개발팀장\n나는 [2팀] 개발팀장, [1팀] 비서실장과 일함')
  assert.equal(renameSelf('그대로', '같음', '같음'), '그대로')
})
