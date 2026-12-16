// 「이어서 지시」(0.9.8). CLI는 가짜로 대신하고, 마지막 시험은 진짜 프로세스로 인자가 글자 그대로 가는지 본다
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { runWith } from './cli'
import { followUpText, sendFollowUp, type Follow } from './followup'

const CHAT = '0568f206-83b5-443f-86fc-723f5d436c71'
const BOT = '11111111-2222-3333-4444-555555555555'
const follow = (): Follow => new Map([['t1', { botId: BOT, chatId: CHAT, number: 100 }]])
const TRICKY = `따옴표 " ' 와 줄바꿈\n$(rm -rf ~) \`whoami\` ; && | > * \\ 끝`

/** agents: agent list가 돌려줄 대화 id들. delivery: agent send의 결과 */
function fake({ agents = [CHAT], delivery = 'admitted_submitted', fail = '' }: { agents?: string[]; delivery?: string; fail?: string } = {}) {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    if (fail && args.slice(0, 2).join(' ') === fail) throw new Error('거절됨')
    if (args[0] === 'agent' && args[1] === 'list') return { agents: agents.map((orcaSessionId) => ({ orcaSessionId })), truncated: false }
    if (args[0] === 'agent' && args[1] === 'send') return { status: 'accepted', receipt: { requestId: 'r1', delivery } }
    return {}
  }
  return { run, calls }
}

test('글 앞에 항목 번호 표시를 붙이고 앞뒤 빈칸만 지운다', () => {
  assert.equal(followUpText(100, '  출판사 필터도 넣어 주세요\n'), '[항목 #100에 이어서] 출판사 필터도 넣어 주세요')
})

test('열린 대화에는 바로 보내고, 글은 인자 하나로 그대로 넘긴 뒤 대화를 연다', async () => {
  const { run, calls } = fake()
  let opened = 0
  const result = await sendFollowUp(run, follow(), 't1', TRICKY, async () => void opened++)
  assert.deepEqual(calls, [
    ['agent', 'list'],
    ['agent', 'send', `orca_session_id:${CHAT}`, `[항목 #100에 이어서] ${TRICKY}`]
  ])
  assert.equal(opened, 1)
  assert.deepEqual(result, { queued: false, opened: true, note: null })
})

test('닫힌 대화는 먼저 열고 보낸다. 바쁜 대화면 차례를 기다린다고 알린다', async () => {
  const { run, calls } = fake({ agents: [], delivery: 'admitted_queued' })
  const result = await sendFollowUp(run, follow(), 't1', '이어서', async () => undefined)
  assert.deepEqual(calls.map((args) => args.slice(0, 3).join(' ')), ['agent list', `bot chats open`, 'agent send orca_session_id:' + CHAT])
  assert.deepEqual(calls[1], ['bot', 'chats', 'open', CHAT, '--bot', BOT])
  assert.equal(result.queued, true)
})

test('빈 글, 모르는 작업, 열지 못한 대화, 보내지 못한 글은 까닭과 함께 실패하고 대화를 열지 않는다', async () => {
  const opened: string[] = []
  const open = async () => void opened.push('열림')
  await assert.rejects(() => sendFollowUp(fake().run, follow(), 't1', '  \n ', open), /보낼 글을 써 주세요/)
  await assert.rejects(() => sendFollowUp(fake().run, follow(), 't2', '글', open), /이어서 지시할 수 있는 작업이 아닙니다/)
  await assert.rejects(() => sendFollowUp(fake({ agents: [], fail: 'bot chats' }).run, follow(), 't1', '글', open), /대화를 열지 못해 보내지 않았습니다/)
  await assert.rejects(() => sendFollowUp(fake({ fail: 'agent send' }).run, follow(), 't1', '글', open), /보내지 못했습니다. \(거절됨\)/)
  assert.deepEqual(opened, [])
})

test('보낸 뒤 대화를 열지 못해도 보낸 것은 성공으로 돌려주고 까닭을 남긴다', async () => {
  const result = await sendFollowUp(fake().run, follow(), 't1', '글', async () => {
    throw new Error('앞으로 가져오지 못함')
  })
  assert.deepEqual(result, { queued: false, opened: false, note: '앞으로 가져오지 못함' })
})

test('진짜 프로세스로 실행해도 따옴표·줄바꿈·$()·백틱이 셸 해석 없이 글자 그대로 간다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orcaboard-followup-'))
  try {
    // 받은 인자를 그대로 JSON으로 돌려주는 가짜 CLI
    const cli = join(dir, 'cli.mjs')
    writeFileSync(cli, 'process.stdout.write(JSON.stringify({ ok: true, result: { agents: [{ orcaSessionId: process.env.CHAT }], delivery: "admitted", argv: process.argv.slice(2) } }))')
    process.env.CHAT = CHAT
    const seen: string[][] = []
    const run = async (args: string[]) => {
      const answer = (await runWith(process.execPath, [cli], args)) as { argv: string[] }
      seen.push(answer.argv)
      return answer
    }
    await sendFollowUp(run, follow(), 't1', TRICKY, async () => undefined)
    assert.deepEqual(seen[1], ['agent', 'send', `orca_session_id:${CHAT}`, `[항목 #100에 이어서] ${TRICKY}`, '--json'])
  } finally {
    delete process.env.CHAT
    rmSync(dir, { recursive: true, force: true })
  }
})
