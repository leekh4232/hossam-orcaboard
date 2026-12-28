// 답글 보내기. CLI는 가짜로 대신하고, 마지막 시험은 진짜 프로세스로 인자가 글자 그대로 가는지 본다
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { runWith, tooLong } from './cli'
import { replyHead, replyNote, replyText, sendReply, type Replying } from './reply'

const BOT = '11111111-2222-3333-4444-555555555555'
const CHAT = '22222222-3333-4444-8555-666666666666'
const HOME = '99999999-8888-7777-6666-555555555555'
const TRICKY = `따옴표 " ' 와 줄바꿈\n$(rm -rf ~) \`whoami\` ; && | > * \\ 끝`
const replying = (): Replying =>
  new Map([
    ['t1', { number: 100, botId: BOT, chatId: CHAT, computer: null, on: null }],
    ['t3', { number: 3, botId: BOT, chatId: null, computer: null, on: null }],
    ['chat:c1', { number: null, botId: BOT, chatId: CHAT, computer: null, on: null }],
    ['r7', { number: 7, botId: BOT, chatId: CHAT, computer: '윈도우', on: 'windows' }],
    ['r8', { number: 8, botId: null, chatId: null, computer: '윈도우', on: 'windows' }]
  ])

/** agents: agent list가 돌려줄 대화 id들. delivery: agent send의 결과. home: bot chats의 홈 대화 */
function fake({ agents = [CHAT, HOME], delivery = 'admitted_submitted', fail = '', home = HOME as string | null } = {}) {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    if (fail && args.slice(0, 2).join(' ') === fail) throw new Error('거절됨')
    if (args[0] === 'agent' && args[1] === 'list') return { agents: agents.map((orcaSessionId) => ({ orcaSessionId })), truncated: false }
    if (args[0] === 'agent' && args[1] === 'send') return { status: 'accepted', receipt: { requestId: 'r1', delivery } }
    if (args[0] === 'bot' && args[1] === 'chats' && args[2] === '--bot') return { chats: home ? [{ id: 'other' }, { id: home, home: true }] : [{ id: 'other' }] }
    return {}
  }
  return { run, calls }
}

const noOpen = async () => undefined

test('머리말은 지침 예시의 표시와 같고, 항목이 없으면 쓴 글 그대로다', () => {
  assert.equal(replyHead(121), '[항목 #121에 이어서] ')
  assert.equal(replyText(100, '  출판사 필터도 넣어 주세요\n'), `[항목 #100에 이어서] 출판사 필터도 넣어 주세요\n\n${replyNote(100)}`)
  assert.match(replyNote(100), /항목 #100은 이미 있는 Orca 작업 항목입니다/)
  assert.equal(replyText(null, ' 그대로 \n'), '그대로')
})

test('항목 카드는 머리말을 붙여 그 대화에 보내고 그 대화를 연다', async () => {
  const { run, calls } = fake()
  const opened: [string, string][] = []
  const result = await sendReply(run, replying(), 't1', TRICKY, async (botId, chatId) => void opened.push([botId, chatId]))
  assert.deepEqual(result, { queued: false, opened: true, note: null, computer: null })
  assert.deepEqual(calls.at(-1), ['agent', 'send', `orca_session_id:${CHAT}`, replyText(100, TRICKY), '--now'])
  assert.deepEqual(opened, [[BOT, CHAT]])
})

test('항목 없는 대화는 머리말 없이 보낸다', async () => {
  const { run, calls } = fake()
  await sendReply(run, replying(), 'chat:c1', '그대로 보냄', noOpen)
  assert.deepEqual(calls.at(-1), ['agent', 'send', `orca_session_id:${CHAT}`, '그대로 보냄', '--now'])
})

test('대화 id를 모르는 항목은 그 봇의 홈 대화로 보내고, 홈 대화가 없으면 보내지 않는다', async () => {
  const found = fake()
  await sendReply(found.run, replying(), 't3', '홈으로', noOpen)
  assert.deepEqual(found.calls[0], ['bot', 'chats', '--bot', BOT])
  assert.deepEqual(found.calls.at(-1), ['agent', 'send', `orca_session_id:${HOME}`, replyText(3, '홈으로'), '--now'])
  const none = fake({ home: null })
  await assert.rejects(() => sendReply(none.run, replying(), 't3', '홈으로', noOpen), /홈 대화를 찾지 못해 보내지 않았습니다/)
  assert.ok(!none.calls.some((call) => call[1] === 'send'))
})

test('다른 컴퓨터 카드는 그 컴퓨터로 보내고 이 컴퓨터에서는 열지 않는다', async () => {
  const { run, calls } = fake({ delivery: 'admitted_queued' })
  let opened = 0
  const result = await sendReply(run, replying(), 'r7', '원격', async () => void opened++)
  assert.deepEqual(result, { queued: true, opened: false, note: null, computer: '윈도우' })
  assert.deepEqual(calls.at(-1), ['agent', 'send', `orca_session_id:${CHAT}`, replyText(7, '원격'), '--now', '--environment', 'windows'])
  assert.ok(calls.every((call) => call.includes('--environment')))
  assert.equal(opened, 0)
  await assert.rejects(() => sendReply(run, replying(), 'r8', '글', noOpen), /윈도우의 Orca에서 답하세요/)
})

test('닫힌 대화는 먼저 연 뒤 보낸다', async () => {
  const { run, calls } = fake({ agents: [] })
  await sendReply(run, replying(), 't1', '글', noOpen)
  assert.deepEqual(calls.map((call) => call.slice(0, 3).join(' ')), ['agent list', `bot chats open`, `agent send orca_session_id:${CHAT}`])
})

test('빈 글, 모르는 카드, 열기·보내기 실패는 보내지 않고 까닭을 알린다', async () => {
  await assert.rejects(() => sendReply(fake().run, replying(), 't1', '  \n ', noOpen), /보낼 글을 써 주세요/)
  await assert.rejects(() => sendReply(fake().run, replying(), 'x', '글', noOpen), /새로고침한 뒤 다시 눌러/)
  await assert.rejects(() => sendReply(fake({ agents: [], fail: 'bot chats' }).run, replying(), 't1', '글', noOpen), /대화를 열지 못해 보내지 않았습니다/)
  await assert.rejects(() => sendReply(fake({ fail: 'agent send' }).run, replying(), 't1', '글', noOpen), /보내지 못했습니다. \(거절됨\)/)
})

test('--now를 모르는 옛 CLI면 줄 서는 보내기로 한 번만 다시 보내고, 다른 거절은 다시 보내지 않는다', async () => {
  const calls: string[][] = []
  const old = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'agent' && args[1] === 'list') return { agents: [{ orcaSessionId: CHAT }] }
    if (args.includes('--now')) throw new Error('Unknown flag --now for command: agent send')
    return { status: 'accepted', receipt: { delivery: 'admitted_queued' } }
  }
  const result = await sendReply(old, replying(), 't1', '글', noOpen)
  assert.equal(result.queued, true)
  const sends = calls.filter((call) => call[1] === 'send')
  assert.deepEqual(sends, [
    ['agent', 'send', `orca_session_id:${CHAT}`, replyText(100, '글'), '--now'],
    ['agent', 'send', `orca_session_id:${CHAT}`, replyText(100, '글')]
  ])
  const refused = fake({ fail: 'agent send' })
  await assert.rejects(() => sendReply(refused.run, replying(), 't1', '글', noOpen), /거절됨/)
  assert.equal(refused.calls.filter((call) => call[1] === 'send').length, 1)
})

test('보낸 뒤 대화를 열지 못해도 보낸 것은 성공으로 돌려주고 까닭을 남긴다', async () => {
  const result = await sendReply(fake().run, replying(), 't1', '글', async () => {
    throw new Error('앞으로 가져오지 못함')
  })
  assert.deepEqual(result, { queued: false, opened: false, note: '앞으로 가져오지 못함', computer: null })
})

test('진짜 프로세스로 실행해도 따옴표·줄바꿈·$()·백틱이 셸 해석 없이 글자 그대로 간다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orcaboard-reply-'))
  try {
    // 받은 인자를 그대로 JSON으로 돌려주는 가짜 CLI
    const cli = join(dir, 'cli.mjs')
    writeFileSync(cli, 'process.stdout.write(JSON.stringify({ ok: true, result: { agents: [{ orcaSessionId: process.env.CHAT }], argv: process.argv.slice(2) } }))')
    process.env.CHAT = CHAT
    const seen: string[][] = []
    const run = async (args: string[]) => {
      const answer = (await runWith({ file: process.execPath, prefix: [cli], env: process.env }, args)) as { argv: string[] }
      seen.push(answer.argv)
      return answer
    }
    await sendReply(run, replying(), 't1', TRICKY, noOpen)
    assert.deepEqual(seen[1], ['agent', 'send', `orca_session_id:${CHAT}`, replyText(100, TRICKY), '--now', '--json'])
  } finally {
    delete process.env.CHAT
    rmSync(dir, { recursive: true, force: true })
  }
})

test('제한 시간을 넘긴 보내기는 「확인하지 못함」으로 알리고, 명령과 보낸 글을 화면에 내지 않는다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orcaboard-slow-'))
  try {
    const cli = join(dir, 'cli.mjs')
    const say = (code: string) => writeFileSync(cli, code)
    const run = async (args: string[]) =>
      args[1] === 'list' ? { agents: [{ orcaSessionId: CHAT }] } : runWith({ file: process.execPath, prefix: [cli], env: process.env }, args, undefined, 300)
    const failed = () => sendReply(run, replying(), 't1', '비밀 답글', noOpen).then(() => '', (error: Error) => error.message)
    say('setTimeout(() => {}, 60_000)')
    const slow = await failed()
    assert.match(slow, /보냈는지 확인하지 못했습니다/)
    assert.ok(!/비밀 답글|Command failed|보내지 못했습니다/.test(slow))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('까닭 없이 끝난 명령은 종료 코드만 알린다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orcaboard-exit-'))
  try {
    const cli = join(dir, 'cli.mjs')
    writeFileSync(cli, 'process.exitCode = 7')
    const failed = await runWith({ file: process.execPath, prefix: [cli], env: process.env }, ['비밀 답글']).then(() => '', (error: Error) => error.message)
    assert.equal(failed, 'Orca 명령이 답 없이 끝났습니다(종료 코드 7).')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('윈도우가 받지 못할 만큼 긴 글은 보내기 전에 까닭을 알리고, 맥에서는 막지 않는다', () => {
  assert.equal(tooLong(['orca', '가'.repeat(30_000)], 'win32'), null)
  assert.match(tooLong(['orca', '가'.repeat(33_000)], 'win32') ?? '', /글이 너무 길어/)
  // 따옴표는 \\"로 늘어난다
  assert.match(tooLong(['orca', '"'.repeat(17_000)], 'win32') ?? '', /글이 너무 길어/)
  assert.equal(tooLong(['orca', '가'.repeat(100_000)], 'darwin'), null)
})
