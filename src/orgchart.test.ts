import { assert, test } from 'orca/testing'
import { nameParts, readChart } from './orgchart'

test('조직도 이름: [팀] 이름ㅣ직책을 팀과 직책으로 나눔', () => {
  assert.deepEqual(nameParts('[1팀] 민재ㅣ개발'), { team: '1팀', position: '개발' })
  assert.deepEqual(nameParts('[총괄] 똘똘이ㅣ팀장'), { team: '총괄', position: '팀장' })
})

test('조직도 이름: 팀 머리가 없으면 기타, ㅣ가 없으면 직책은 빈 글', () => {
  assert.deepEqual(nameParts('쭈비서'), { team: '기타', position: '' })
})

test('조직도 자료: 연결되지 않은 컴퓨터의 봇은 빼고, 컴퓨터는 시스템 설정 이름을 쓰되 남기지 않은 컴퓨터는 server 이름을 씀', async () => {
  const run = async () => ({
    bots: [
      { id: 'a', name: '[1팀] 민재ㅣ개발', specialty: 'OrcaBoard 개발' },
      { id: 'b', name: '[2팀] 하린ㅣ교무', server: { name: 'team2-macbook', on: 'team2-macbook' } },
      { id: 'd', name: '[3팀] 옛판ㅣ운영', server: { name: 'old-board', on: 'old-board' } },
      { id: 'c', name: '[4팀] 끊김ㅣ운영', server: { name: 'parallels', on: 'parallels' } }
    ],
    unreachable: [{ name: 'parallels' }]
  })
  const remote = async () => [
    { computer: 'team2-macbook', name: 'MacBook Air', state: 'ok' as const, at: 1, report: null },
    { computer: 'old-board', state: 'none' as const, at: null, report: null }
  ]
  const chart = await readChart(run, 1, { here: async () => 'Mac Studio', remote })
  assert.deepEqual(chart.offline, ['parallels'])
  assert.deepEqual(
    chart.bots.map((b) => [b.id, b.computer, b.role]),
    [
      ['a', 'Mac Studio', 'OrcaBoard 개발'],
      ['b', 'MacBook Air', ''],
      ['d', 'old-board', '']
    ]
  )
})
