// @ts-check
import { assert, test } from 'orca/testing'
import { appBarText, checkButton } from './appbar.js'

/** @param {Partial<import('../src/update').AppInfo>} more @returns {import('../src/update').AppInfo} */
const info = (more) => ({ name: 'hossam-orcaboard', version: '0.9.2', status: 'latest', label: '최신', detail: '최신 버전입니다.', latest: '0.9.2', guide: null, auto: true, duplicate: null, sync: null, ...more })

test('0.9.2 「업데이트 확인」은 도는 동안 다시 누를 수 없다(설치 단계는 옆 상태 글이 적음)', () => {
  assert.deepEqual(checkButton(info({}), false), { text: '업데이트 확인', disabled: false })
  assert.deepEqual(checkButton(info({}), true), { text: '확인 중', disabled: true })
  assert.deepEqual(checkButton(info({ status: 'checking' }), false), { text: '확인 중', disabled: true })
  assert.deepEqual(checkButton(info({ status: 'waiting' }), true), { text: '업데이트 확인', disabled: true })
  assert.deepEqual(checkButton(info({ status: 'installing' }), true), { text: '업데이트 확인', disabled: true })
  // 끝난 결과에서는 다시 누를 수 있다
  for (const status of /** @type {const} */ (['latest', 'installed', 'approval', 'failed', 'offline', 'available'])) {
    assert.equal(checkButton(info({ status }), false).disabled, false, status)
  }
})

test('상태 글은 누르면 확인한다고 적지 않는다(확인은 단추가 함)', () => {
  assert.ok(!appBarText(info({})).title.includes('누르면 지금 확인'))
})
