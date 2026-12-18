import { assert, test } from 'orca/testing'
import type { AiAccount, RemoteUsage, UsageReport } from './protocol'
import { askAccount, askText, selectAccount, switchWarnOf, targetsOf } from './accounts'
import { refusal } from './office/cli'

// 예시 주소와 지어낸 id만 쓴다
const account = (more: Partial<AiAccount> = {}): AiAccount => ({
  agent: 'claude',
  id: 'c2',
  email: 'spare@example.com',
  org: 'org-b',
  provider: null,
  workspace: null,
  plan: null,
  system: false,
  active: false,
  needsSignIn: false,
  usage: null,
  ...more
})
const report = (accounts: AiAccount[], failed = false): UsageReport => ({ failed, ais: [], accounts })

test('이 컴퓨터 전환: 지금 읽은 쓰지 않는 계정일 때만 account select를 부른다', async () => {
  const calls: string[][] = []
  const run = async (args: string[], context?: { purpose?: string }) => {
    assert.equal(refusal(args, context as never), null)
    calls.push(args)
    return {}
  }
  const list = [account({ id: 'c1', email: 'team@example.com', active: true }), account(), account({ id: 'c3', needsSignIn: true }), account({ id: 'system', system: true })]
  const after = report([account({ active: true })])
  let reads = 0
  const read = async () => (reads++ === 0 ? report(list) : after)
  assert.deepEqual(await selectAccount(run, read, 'claude', 'c2'), after)
  assert.deepEqual(calls, [['account', 'select', '--agent', 'claude', '--account', 'c2']])
  for (const [agent, id, why] of [
    ['gemini', 'c2', /알 수 없습니다/],
    ['claude', 'gone', /없는 계정/],
    ['claude', 'c1', /이미/],
    ['claude', 'c3', /다시 로그인/]
  ] as const) {
    await assert.rejects(selectAccount(run, async () => report(list), agent, id), why)
  }
  await assert.rejects(selectAccount(run, async () => report(list, true), 'claude', 'c2'), /읽지 못해/)
  assert.equal(calls.length, 1)
  // 시스템 기본은 'system'으로 고른다
  await selectAccount(run, async () => report(list), 'claude', 'system')
  assert.deepEqual(calls[1], ['account', 'select', '--agent', 'claude', '--account', 'system'])
})

test('account select는 계정 바꾸기 용도와 정한 인자로만 열린다', () => {
  assert.match(String(refusal(['account', 'select', '--agent', 'claude', '--account', 'c2'])), /계정 바꾸기/)
  assert.match(String(refusal(['account', 'select', '--agent', 'claude', '--account', 'c2', '--environment', 'x'], { purpose: 'account' })), /--environment/)
  assert.match(String(refusal(['account', 'rm', '--agent', 'claude', '--account', 'c2'], { purpose: 'account' })), /허용 목록/)
})

test('경고 기준은 설정값(1~100 정수), 아니면 97', () => {
  assert.equal(switchWarnOf(90), 90)
  for (const wrong of [undefined, 0, 101, 9.5, '90']) assert.equal(switchWarnOf(wrong), 97)
})

test('부탁할 봇은 연결된 컴퓨터마다 이름순이고 이 컴퓨터 봇은 넣지 않는다', () => {
  const rows = [
    { id: 'b1', name: '나', server: { name: 'mac', on: 'env-1' } },
    { id: 'b2', name: '가', server: { name: 'mac', on: 'env-1' } },
    { id: 'b3', name: '여기' },
    { id: 'b4', server: { name: 'win', on: 'env-2' } }
  ]
  assert.deepEqual(targetsOf(rows, (name) => (name === 'mac' ? '맥' : name), 97), {
    warn: 97,
    bots: [
      { computer: 'win', bots: [{ id: 'b4', name: 'b4' }] },
      { computer: '맥', bots: [{ id: 'b2', name: '가' }, { id: 'b1', name: '나' }] }
    ]
  })
})

test('부탁 글은 명령과 원본 id를 담는다', () => {
  const text = askText(account())
  assert.match(text, /orca account select --agent claude --account spare@example\.com/)
  assert.match(text, /organizationUuid org-b/)
  assert.match(askText(account({ system: true, org: null })), /--account system$/m)
})

test('다른 컴퓨터 부탁: 그 컴퓨터가 남긴 계정과 그 컴퓨터의 봇일 때만 그 봇 홈 대화에 보낸다', async () => {
  const calls: string[][] = []
  const runOrca = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'bot') return { chats: [{ id: 'chat-1', home: true }] }
    if (args[1] === 'list') return { agents: [{ orcaSessionId: 'chat-1' }] }
    return { receipt: { delivery: 'admitted_submitted' } }
  }
  const rows = [{ id: 'b1', name: '가', server: { name: 'mac', on: 'env-1' } }, { id: 'b9', name: '여기' }]
  const remotes: RemoteUsage[] = [{ computer: '맥', state: 'ok', at: 1, report: { failed: false, ais: [], accounts: [account({ id: null }), account({ id: null, email: 'team@example.com', active: true })] } }]
  const asked = { agent: 'claude', email: 'spare@example.com', org: 'org-b', provider: null, workspace: null, system: false }
  const name = (server: string) => (server === 'mac' ? '맥' : server)
  assert.deepEqual(await askAccount(runOrca, rows, name, remotes, { computer: '맥', botId: 'b1', account: asked }), { queued: false })
  const sent = calls.find((args) => args[1] === 'send')
  assert.ok(sent && sent.includes('--environment') && sent.includes('env-1') && sent[2] === 'orca_session_id:chat-1')
  // 패널이 다른 값을 보내도 그 컴퓨터가 남긴 값에 없으면 보내지 않는다
  const count = calls.length
  await assert.rejects(askAccount(runOrca, rows, name, remotes, { computer: '맥', botId: 'b1', account: { ...asked, email: 'x; rm -rf ~' } }), /받은 계정이 아닙니다/)
  await assert.rejects(askAccount(runOrca, rows, name, remotes, { computer: '맥', botId: 'b1', account: { ...asked, email: 'team@example.com' } }), /이미/)
  await assert.rejects(askAccount(runOrca, rows, name, remotes, { computer: '맥', botId: 'b9', account: asked }), /봇을 찾지 못했습니다/)
  assert.equal(calls.length, count)
})
