import { assert, test } from 'orca/testing'
import { automationCreateArgs, movedPath, outsideFolders } from './restore'

test('자동화는 언제나 꺼진 채로 만듦', () => {
  const spec = { name: 'x', bot: 'b', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', timezone: 'Asia/Seoul', eventOnly: false, prompt: 'p', agent: 'claude', model: null, effort: null, runsIn: 'new', resultsTo: 'chat', enabled: true, workspace: null } as never
  const args = automationCreateArgs({ spec, runsIn: 'new', agent: 'claude' })
  assert.equal(args.at(-1), '--disabled')
  assert.ok(!args.includes('--enabled'))
})

test('0.9.55 홈 폴더 밖 프로젝트: 바로 위 폴더를 모으고, 짝지은 폴더 아래로만 옮겨 봄', () => {
  assert.deepEqual(outsideFolders([{ home: '~/a', path: null }, { home: null, path: 'D:\\work\\app' }, { home: null, path: 'D:\\work\\web' }, { home: null, path: '/srv/x/' }]), ['D:\\work\\', '/srv/'])
  const pairs = [{ from: 'D:\\work\\', to: '/mnt/work/' }]
  assert.equal(movedPath('d:\\Work\\app', pairs, 'linux'), '/mnt/work/app')
  assert.equal(movedPath('D:\\workshop\\app', pairs, 'linux'), null)
  assert.equal(movedPath('D:\\work\\..\\secret', pairs, 'linux'), null)
  assert.equal(movedPath('/srv/x', [{ from: '/srv/', to: 'E:\\srv' }], 'win32'), 'E:\\srv\\x')
})
