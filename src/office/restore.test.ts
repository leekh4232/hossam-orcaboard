import { assert, test } from 'orca/testing'
import { automationCreateArgs } from './restore'

test('자동화는 언제나 꺼진 채로 만듦', () => {
  const spec = { name: 'x', bot: 'b', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', timezone: 'Asia/Seoul', eventOnly: false, prompt: 'p', agent: 'claude', model: null, effort: null, runsIn: 'new', resultsTo: 'chat', enabled: true, workspace: null } as never
  const args = automationCreateArgs({ spec, runsIn: 'new', agent: 'claude' })
  assert.equal(args.at(-1), '--disabled')
  assert.ok(!args.includes('--enabled'))
})
