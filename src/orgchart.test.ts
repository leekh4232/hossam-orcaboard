import { assert, test } from 'orca/testing'
import { KEPT_OPTIONS } from './options'
import { readChart, teamOf } from './orgchart'

test('조직도 이름: [팀] 머리로 팀을 정하고 ㅣ 뒤(컴퓨터)는 보지 않음', () => {
  assert.equal(teamOf('[개발팀] 민재ㅣMac Studio'), '개발팀')
  assert.equal(teamOf('[운영팀] 똘똘이ㅣ팀장'), '운영팀')
})

test('조직도 이름: 팀 머리가 없으면 팀을 모름', () => {
  assert.equal(teamOf('쭈비서'), null)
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
  const chart = await readChart(run, 1, {
    here: async () => 'Mac Studio',
    remote,
    options: async () => ({ ...KEPT_OPTIONS, bots: { d: { team: '9팀', intro: '짧은 소개' } } }),
    isChief: async (id) => id === 'a'
  })
  // 0.9.55 쓰던 설치는 0.9.54까지의 팀 순서와 맨 위 팀을 그대로 이어 씀
  assert.deepEqual([chart.teamOrder, chart.topTeam], [['운영팀', '개발팀', '교무팀', '기획팀'], '운영팀'])
  assert.deepEqual(
    chart.bots.map((b) => [b.id, b.team, b.lead, b.intro]),
    [
      ['a', '1팀', true, ''],
      ['b', '2팀', false, ''],
      ['d', '9팀', false, '짧은 소개']
    ]
  )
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
