import { assert, test } from 'orca/testing'
import { buildOrg, roleFromGuide } from './org'
import { parseProfile } from './profile'
import { buildUsage, newAlerts, statusText } from './usage'

test('역할: 이름은 보지 않고 SOUL.md 지침 구간으로 가름(0.9.5)', () => {
  assert.equal(roleFromGuide('총괄 팀장'), '총괄 팀장')
  assert.equal(roleFromGuide('팀원'), '팀원')
  // 옛 구간: 비서실장은 이름만 바뀐 총괄 팀장, 팀장은 옛 지침으로 그대로 보임
  assert.equal(roleFromGuide('비서실장'), '총괄 팀장')
  assert.equal(roleFromGuide('팀장'), '팀장')
  assert.equal(roleFromGuide(null), '그 밖')
  assert.equal(roleFromGuide('broken'), '그 밖')
  assert.equal(roleFromGuide(undefined), null)
  // 이름에 「팀장」이 들어 있어도 지침 구간을 읽지 못했으면 모름
  const org = buildOrg([{ id: 'b1', name: '개발팀장', agent: 'claude' }, { id: 'b2', name: '도우미', agent: 'claude' }], [], null, 10, null, new Map([['b2', '총괄 팀장' as const]]))
  assert.deepEqual(org.bots.map((b) => b.role), [null, '총괄 팀장'])
})

test('조직: 어느 AI도 기준으로 삼지 않아 AI가 달라도 어긋남으로 세지 않음', () => {
  const bots = [
    { id: 'b1', name: '비서실장', agent: 'claude' },
    { id: 'b2', name: '개발팀장', agent: 'claude' }
  ]
  const autos = [
    { id: 'a1', name: '작업일지 검토', agentId: 'codex', bot: { botId: 'b1' } },
    { id: 'a2', name: '매일 업데이트', agentId: null, bot: { botId: 'b2', agentSetup: { agent: 'claude' } } }
  ]
  const records = { version: 1 as const, bots: { 개발팀장: { model: 'claude-opus-5-5', effort: 'high', at: 1 } } }
  const org = buildOrg(bots, autos, records, 10)
  assert.deepEqual(Object.keys(org).sort(), ['automations', 'bots', 'readAt'])
  assert.deepEqual(org.automations.map((a) => a.agent), ['codex', 'claude'])
  assert.equal(org.automations[1].bot, '개발팀장')
  assert.equal(org.bots[1].model, 'claude-opus-5-5')
  assert.equal(org.bots[0].model, null)
})

test('지침 파일: 예전 정책의 chiefAgent·automationAgent가 남아 있어도 오류 없이 읽지 않음', () => {
  const profile = parseProfile(JSON.stringify({ policy: { chiefAgent: 'codex', automationAgent: 'claude', notes: ['메모'] } }))
  assert.deepEqual(profile?.policy, { notes: ['메모'] })
})

const SETTINGS = { warn5h: 80, warnWeekly: 90, workerLimit: 4 }
const NOW = 1_000_000

test('사용량 경고: 5시간 80%, 주간 90%, 워커 4개 초과', () => {
  const usage = buildUsage(
    {
      rateLimits: {
        claude: { session: { usedPercent: 34, resetsAt: NOW + 1 }, weekly: { usedPercent: 91, resetsAt: NOW + 2 } },
        codex: { session: { usedPercent: 80, resetsAt: NOW + 3 }, weekly: { usedPercent: 22, resetsAt: NOW + 4 } },
        gemini: { session: null, weekly: null, status: 'unavailable' }
      }
    },
    5,
    SETTINGS,
    NOW
  )
  assert.deepEqual(usage.warnings, ['Claude 주간 91% (기준 90%)', 'Codex 5시간 80% (기준 80%)', '일하는 워커 5개 (기준 4개)'])
  assert.deepEqual(usage.missing, [])
  assert.equal(statusText(usage, 2).text, '봇 관리 경고 3 · 미사용 2')
  assert.equal(statusText(usage, 2).tone, 'warning')
})

test('풀리는 시각이 지난 옛 값은 경고하지 않고, 값이 없는 AI는 확인 불가', () => {
  const usage = buildUsage({ rateLimits: { claude: { session: { usedPercent: 99, resetsAt: NOW - 1 } } } }, 0, SETTINGS, NOW)
  assert.deepEqual(usage.warnings, [])
  assert.deepEqual(usage.missing, ['Codex'])
  assert.equal(statusText(usage, 0).text, '봇 관리')
})

test('0.9.55 월간 한도도 주간 기준으로 경고하고, 5시간이 아닌 짧은 창은 실제 길이로 적음', () => {
  const usage = buildUsage(
    { rateLimits: { other: { session: { usedPercent: 85, resetsAt: NOW + 1, windowMinutes: 180 }, monthly: { usedPercent: 95, resetsAt: NOW + 2 } } } } as never,
    0,
    SETTINGS,
    NOW
  )
  assert.deepEqual(usage.warnings, ['other 3시간 85% (기준 80%)', 'other 월간 95% (기준 90%)'])
  // 알림을 기억하는 열쇠는 0.9.54와 같아 업데이트 뒤에 같은 알림이 다시 뜨지 않음
  const claude = buildUsage({ rateLimits: { claude: { session: { usedPercent: 85, resetsAt: NOW + 9 } } } }, 0, SETTINGS, NOW)
  assert.deepEqual(Object.keys(newAlerts(claude, {}).keys), ['Claude:5시간'])
})

test('알림은 같은 창에서 한 번만', () => {
  const usage = buildUsage({ rateLimits: { claude: { session: { usedPercent: 85, resetsAt: NOW + 9 } } } }, 0, SETTINGS, NOW)
  const first = newAlerts(usage, {})
  assert.equal(first.messages.length, 1)
  assert.equal(newAlerts(usage, first.keys).messages.length, 0)
  // 풀리는 시각이 조금 밀린 것은 같은 창이다
  const moved = buildUsage({ rateLimits: { claude: { session: { usedPercent: 85, resetsAt: NOW + 65_000 } } } }, 0, SETTINGS, NOW)
  assert.equal(newAlerts(moved, first.keys).messages.length, 0)
  // 다음 창(풀리는 시각이 바뀜)에서는 다시 알림
  const next = buildUsage({ rateLimits: { claude: { session: { usedPercent: 85, resetsAt: NOW + 5 * 3_600_000 } } } }, 0, SETTINGS, NOW)
  assert.equal(newAlerts(next, first.keys).messages.length, 1)
})

test('워커 기준 0은 제한 없음: 워커가 많아도 경고와 알림을 내지 않고, 4면 그대로 알림', () => {
  const off = buildUsage({ rateLimits: {} }, 9, { ...SETTINGS, workerLimit: 0 }, NOW)
  assert.deepEqual(off.warnings, [])
  assert.equal(off.workerLimit, 0)
  assert.deepEqual(newAlerts(off, {}).messages, [])
  assert.equal(statusText(off, 0).tone, 'neutral')
  const on = buildUsage({ rateLimits: {} }, 5, SETTINGS, NOW)
  assert.deepEqual(on.warnings, ['일하는 워커 5개 (기준 4개)'])
  assert.deepEqual(newAlerts(on, {}).messages, ['일하는 워커 5개 (기준 4개)'])
})

test('지침 파일: BOM으로 시작해도 읽음', () => {
  assert.deepEqual(parseProfile('\ufeff{"sections":[{"title":"보고","chief":["가"],"member":["나"]}]}')?.sections, [{ title: '보고', chief: ['가'], member: ['나'] }])
})

test('지침 파일: 팀원 문안(member)이 없는 옛 절은 팀장 문안(lead)을 팀원 문안으로 읽음', () => {
  const profile = parseProfile(
    JSON.stringify({
      sections: [
        { title: '옛 절', chief: ['가'], lead: ['나'] },
        { title: '새 절', chief: ['다'], lead: ['쓰지 않음'], member: ['라'] },
        { title: '팀원 뺌', chief: ['마'], lead: ['쓰지 않음'], member: [] }
      ]
    })
  )
  assert.deepEqual(profile?.sections, [
    { title: '옛 절', chief: ['가'], member: ['나'] },
    { title: '새 절', chief: ['다'], member: ['라'] },
    { title: '팀원 뺌', chief: ['마'], member: [] }
  ])
})
