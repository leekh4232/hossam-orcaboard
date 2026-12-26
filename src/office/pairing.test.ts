// 0.9.0 다른 컴퓨터 봇과의 짝(복구 대상)
import { assert, test } from 'orca/testing'
import { choiceProblems, defaultChoices, recommendTarget, renameSelf } from './pairing'

test('이름이 똑같은 봇만 추천하고, 이름을 잘라 비교하지 않음(0.9.5)', () => {
  const local = ['[2팀] 개발팀장', '[2팀] 교무팀장', '[1팀] 교무팀장', '기획ㅣ팀장']
  assert.equal(recommendTarget('[1팀] 개발팀장', local), null)
  assert.equal(recommendTarget('[1팀] 교무팀장', local), '[1팀] 교무팀장')
  assert.equal(recommendTarget('[3팀] 교무팀장', local), null)
  assert.equal(recommendTarget('기획', local), null)
  assert.equal(recommendTarget('기획ㅣ팀장', local), '기획ㅣ팀장')
  assert.deepEqual(defaultChoices(['[1팀] 개발팀장', '[1팀] 교무팀장'], local), [
    { source: '[1팀] 개발팀장', mode: 'skip', target: null, newName: null },
    { source: '[1팀] 교무팀장', mode: 'append', target: '[1팀] 교무팀장', newName: null }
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

test('이름 바꾸기: 다른 낱말의 일부는 그대로 두고, 조사가 붙은 이름은 바꿈', () => {
  const swap = (text: string) => renameSelf(text, '조교', '도우미')
  for (const same of ['조교장', '수석조교', '조교_v2', 'x_조교', '조교-2', '조교2', '조교실은']) assert.equal(swap(same), same)
  assert.equal(swap('조교는 조교의 일을 하고, 조교에게만 물음(조교). 「조교」 조교입니다'), '도우미는 도우미의 일을 하고, 도우미에게만 물음(도우미). 「도우미」 도우미입니다')
  // 정규식에서 뜻이 있는 글자도 글자 그대로
  assert.equal(renameSelf('[A+B] 봇과 AAB 봇', '[A+B] 봇', '$& 봇'), '$& 봇과 AAB 봇')
})
