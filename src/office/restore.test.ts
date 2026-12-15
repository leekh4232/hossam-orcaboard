import { assert, test } from 'orca/testing'
import { automationCreateArgs, undoStep } from './restore'
import { createRun } from './cli'
import { memoryFs } from './testdata'

const ctx = (settings: Record<string, unknown>) => ({
  run: createRun(async () => ({})),
  fs: memoryFs(new Map()),
  botsDir: '/home/me/.orca/bots',
  botIds: new Set<string>(),
  pointDir: '/p',
  getSetting: async (key: string) => settings[key],
  setSetting: async (key: string, value: unknown) => void (settings[key] = value)
})

test('설정 되돌리기: 적용한 값 그대로면 이전 값으로, 또 바뀌었으면 손대지 않음', async () => {
  const settings: Record<string, unknown> = { workerLimit: 6 }
  const ok = await undoStep({ type: 'setting', key: 'workerLimit', before: 4, after: 6 }, ctx(settings) as never)
  assert.equal(ok.ok, true)
  assert.equal(settings.workerLimit, 4)
  const later: Record<string, unknown> = { workerLimit: 8 }
  const no = await undoStep({ type: 'setting', key: 'workerLimit', before: 4, after: 6 }, ctx(later) as never)
  assert.deepEqual([no.ok, no.manual, later.workerLimit], [false, true, 8])
})

test('자동화는 언제나 꺼진 채로 만듦', () => {
  const spec = { name: 'x', bot: 'b', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', timezone: 'Asia/Seoul', eventOnly: false, prompt: 'p', agent: 'claude', model: null, effort: null, runsIn: 'new', resultsTo: 'chat', enabled: true, workspace: null } as never
  const args = automationCreateArgs({ spec, runsIn: 'new', agent: 'claude' })
  assert.equal(args.at(-1), '--disabled')
  assert.ok(!args.includes('--enabled'))
})

test('설정 되돌리기: 워커 기준 0도 값으로 다룸', async () => {
  const settings: Record<string, unknown> = { workerLimit: 0 }
  const ok = await undoStep({ type: 'setting', key: 'workerLimit', before: 4, after: 0 }, ctx(settings) as never)
  assert.equal(ok.ok, true)
  assert.equal(settings.workerLimit, 4)
  const back: Record<string, unknown> = { workerLimit: 4 }
  await undoStep({ type: 'setting', key: 'workerLimit', before: 0, after: 4 }, ctx(back) as never)
  assert.equal(back.workerLimit, 0)
})
