// 일정 글과 모델 읽기 우선순위
import { assert, test } from 'orca/testing'
import { botModel, scheduleText } from './org'
import { launchesOf, openCounts, userDataPath } from './orcastate'
import { slash } from './testdata'

test('일정: 평일·매일·요일·모르는 모양', () => {
  assert.equal(scheduleText('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=18;BYMINUTE=0'), '평일 18:00')
  assert.equal(scheduleText('FREQ=DAILY;BYHOUR=9;BYMINUTE=0'), '매일 09:00')
  assert.equal(scheduleText('FREQ=WEEKLY;BYDAY=SA'), '토')
  assert.equal(scheduleText(null), '일정 없음')
  assert.equal(scheduleText('FREQ=MONTHLY'), 'FREQ=MONTHLY')
})

test('모델: Orca 값이 있으면 그것, launch 없으면 기본값(null), 못 읽으면 HOM 기록', () => {
  const launches = launchesOf(JSON.stringify([{ id: 'b1', launch: { model: 'm', options: { effort: 'xhigh' } } }, { id: 'b2' }]))
  const recs = { version: 1 as const, bots: { 둘: { model: 'old', effort: 'low', at: 0 } } }
  assert.deepEqual(botModel('b1', '하나', launches, recs), { model: 'm', effort: 'xhigh' })
  assert.deepEqual(botModel('b2', '둘', launches, recs), { model: null, effort: null })
  assert.deepEqual(botModel('b2', '둘', null, recs), { model: 'old', effort: 'low' })
  assert.deepEqual([...openCounts([{ owner: 'b1', n: 2 }, { owner: null, n: 5 }])], [['b1', 2]])
  assert.equal(slash(userDataPath({}, 'darwin', '/home/me')), '/home/me/Library/Application Support/orca')
  assert.equal(userDataPath({ ORCA_USER_DATA_PATH: '/x' }, 'darwin', '/home/me'), '/x')
})
