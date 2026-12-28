import { assert, describe, test } from 'orca/testing'
import { estimate, firstLine, minutesIn, parseSteps, stepTimes, type ItemEvent } from './steps'

const MIN = 60_000
const T0 = 1_800_000_000_000

function made(minute: number, description: string, status = 'in_progress'): ItemEvent {
  return { id: 'e0', kind: 'made', at: T0 + minute * MIN, data: { status, description } }
}
function edited(minute: number, to: string): ItemEvent {
  const data = { fields: { description: { from: '', to } } }
  return { id: `e${minute}`, kind: 'edited', at: T0 + minute * MIN, data }
}
function status(minute: number, to: string): ItemEvent {
  return { id: `s${minute}`, kind: 'status', at: T0 + minute * MIN, data: { to } }
}
const plan = (...lines: string[]) => `배경\n\n## 단계\n${lines.map((line) => `- ${line}`).join('\n')}`
const run = (events: ItemEvent[], minute: number, text: string) =>
  estimate(parseSteps(text), events, T0 + minute * MIN)

describe('parseSteps', () => {
  test('정한 형식을 읽는다', () => {
    const text =
      '## 배경\n- [ ] 단계 아님 (3분)\n\n## 단계\n- [x] 맥용 코드 받기 (5분)\n- [ ] 시험 (40분, 진행 중)\n- [ ] 릴리스 (1시간 10분)\n\n## 메모\n- [ ] 이것도 아님'
    assert.deepEqual(
      parseSteps(text).map(({ name, state, estimate }) => [name, state, estimate]),
      [
        ['맥용 코드 받기', 'done', 5],
        ['시험', 'now', 40],
        ['릴리스', 'left', 70]
      ]
    )
  })
  test('예상 시간이 없거나 이름에 괄호가 있어도 읽는다', () => {
    const text = plan('[ ] 빌드(윈도우)', '[ ] 빌드 (맥) (10분)', '[ ] 확인 (진행 중)')
    assert.deepEqual(
      parseSteps(text).map(({ name, state, estimate }) => [name, state, estimate]),
      [
        ['빌드(윈도우)', 'left', null],
        ['빌드 (맥)', 'left', 10],
        ['확인', 'now', null]
      ]
    )
  })
  test('단계가 없으면 빈 목록이다', () => {
    assert.deepEqual(parseSteps(null), [])
    assert.deepEqual(parseSteps('설명만 있음'), [])
  })
})

describe('기록', () => {
  test('시작과 끝을 edited 이벤트에서 찾고, 처음부터 끝나 있던 단계는 모름으로 둔다', () => {
    const times = stepTimes([
      made(0, '단계 없음'),
      edited(5, plan('[x] 가 (5분)', '[ ] 나 (5분, 진행 중)')),
      edited(9, plan('[x] 가 (5분)', '[x] 나 (5분)'))
    ])
    assert.deepEqual(times.get('가#0'), { startedAt: null, endedAt: null, doneAt: null })
    assert.deepEqual(times.get('나#0'), {
      startedAt: T0 + 5 * MIN,
      endedAt: T0 + 9 * MIN,
      doneAt: T0 + 9 * MIN
    })
  })
  test('답을 기다린 시간은 빼고 센다', () => {
    const events = [made(0, ''), status(10, 'needs_you'), status(40, 'in_progress')]
    assert.equal(minutesIn(events, ['in_progress'], T0, T0 + 50 * MIN), 20)
  })
})

describe('estimate', () => {
  test('진행 중인 단계 가운데 가장 긴 것에 남은 단계를 더한다', () => {
    const text = plan('[ ] 가 (40분, 진행 중)', '[ ] 나 (20분, 진행 중)', '[ ] 다 (10분)')
    const { eta, lateMinutes } = run([made(0, text)], 10, text)
    assert.deepEqual(eta, { kind: 'range', low: 32, high: 48 }) // (40-10)+10 = 40분의 ±20%
    assert.equal(lateMinutes, null)
  })
  test('끝난 단계의 실제/예상 비율로 보정한다', () => {
    const after = plan('[x] 가 (10분)', '[ ] 나 (20분)')
    const events = [made(0, plan('[ ] 가 (10분, 진행 중)', '[ ] 나 (20분)')), edited(15, after)]
    assert.deepEqual(run(events, 15, after).eta, { kind: 'range', low: 24, high: 36 }) // 20×1.5
  })
  test('보정 비율은 두 배를 넘지 않는다', () => {
    const after = plan('[x] 가 (1분)', '[ ] 나 (10분)')
    const events = [made(0, plan('[ ] 가 (1분, 진행 중)', '[ ] 나 (10분)')), edited(60, after)]
    assert.deepEqual(run(events, 60, after).eta, { kind: 'range', low: 16, high: 24 })
  })
  test('예상을 넘긴 단계는 늦은 시간을 알리고, 남은 단계만 더한다', () => {
    const text = plan('[ ] 가 (10분, 진행 중)', '[ ] 나 (10분)')
    const late = run([made(0, text)], 15, text)
    assert.equal(late.lateMinutes, 5)
    assert.deepEqual(late.eta, { kind: 'range', low: 8, high: 12 })
  })
  test('마지막 단계가 예상을 넘기면 원래 예상한 시각에 머문다', () => {
    const text = plan('[ ] 가 (10분, 진행 중)')
    for (const minute of [15, 45]) {
      const { eta } = run([made(0, text)], minute, text)
      assert.deepEqual(eta, { kind: 'overdue', at: T0 + 10 * MIN })
    }
  })
  test('앞 단계가 빨리 끝났어도 처음 예상 시간까지는 늦은 것이 아니다', () => {
    const after = plan('[x] 가 (10분)', '[ ] 나 (20분, 진행 중)')
    const events = [made(0, plan('[ ] 가 (10분, 진행 중)', '[ ] 나 (20분)')), edited(5, after)]
    const { eta, lateMinutes } = run(events, 20, after)
    assert.equal(eta.kind, 'range')
    assert.equal(lateMinutes, null)
  })
  test('예상 시간이 없는 단계가 남아 있으면 예상 시각을 지어내지 않는다', () => {
    const text = plan('[ ] 가 (10분)', '[ ] 나')
    assert.deepEqual(run([made(0, text)], 5, text).eta, { kind: 'unknown' })
    assert.deepEqual(run([made(0, '')], 5, '').eta, { kind: 'unknown' })
  })
  test('단계가 모두 끝나면 마무리 중이다', () => {
    const text = plan('[x] 가 (10분)', '[x] 나')
    assert.deepEqual(run([made(0, text)], 5, text).eta, { kind: 'finishing' })
  })
})

test('첫 줄의 Markdown 링크는 글자만 남기고 주소의 #은 지우지 않는다', () => {
  assert.equal(
    firstLine('\n자세한 것은 [README](https://github.com/leekh4232/attention-kind-cards#readme) 참고'),
    '자세한 것은 README 참고'
  )
  assert.equal(firstLine('## **새 저장소** 만듦 #48'), '새 저장소 만듦 #48')
})

test('0.9.55 영어로 적은 단계도 읽는다', () => {
  assert.deepEqual(
    parseSteps('## Steps\n- [x] Build (30 min)\n- [ ] Ship (1 hour, in progress)\n- [ ] Rest').map(({ name, state, estimate }) => [name, state, estimate]),
    [
      ['Build', 'done', 30],
      ['Ship', 'now', 60],
      ['Rest', 'left', null]
    ]
  )
})
