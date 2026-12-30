import { assert, test } from 'orca/testing'
import { ASK_TAG, createDoor, DONE_TAG, DOOR_TAG, pageOf, ticketOf, type AwayPage } from './door'

const PAGE: AwayPage = { file: 'flow', worktree: 'folder:79ad', id: null, worker: null, server: null }
const TICKET = 'a'.repeat(43)

test('접수 서버는 주소를 직접 연 GET만 받고, 웹 페이지가 보낸 요청과 다른 이름으로 온 요청은 거른다', () => {
  const headers = { host: '127.0.0.1:5000', 'sec-fetch-site': 'none' }
  const req = { method: 'GET', url: `/${TICKET}`, headers }
  assert.equal(ticketOf(req, 5000), TICKET)
  assert.equal(ticketOf({ ...req, method: 'POST' }, 5000), null)
  assert.equal(ticketOf({ ...req, url: '/favicon.ico' }, 5000), null)
  assert.equal(ticketOf({ ...req, headers: { ...headers, host: 'evil.example:5000' } }, 5000), null)
  assert.equal(ticketOf({ ...req, headers: { ...headers, origin: 'https://evil.example' } }, 5000), null)
  assert.equal(ticketOf({ ...req, headers: { ...headers, 'sec-fetch-site': 'cross-site' } }, 5000), null)
})

test('정해진 화면만 연다', () => {
  assert.deepEqual(pageOf(PAGE), PAGE)
  assert.equal(pageOf({ ...PAGE, file: '../secret' }), null)
  assert.equal(pageOf({ ...PAGE, worktree: '--url' }), null)
  assert.equal(pageOf({ ...PAGE, id: 3 }), null)
})

/** 상대 컴퓨터의 기록이 lines이고, 부탁이 오면 ok로 답하는 것처럼 꾸민다 */
async function ask(lines: string[], ok: boolean) {
  const logged: string[] = []
  const calls: string[] = []
  const door = createDoor({
    keyOn: async () => 'local.hossam-orcaboard',
    log: (line) => void logged.push(line),
    runOrca: async (args) => {
      calls.push(args.slice(0, 2).join(' '))
      if (args[0] === 'open-url') {
        lines.push(DONE_TAG + JSON.stringify({ hash: JSON.parse(logged[0].slice(ASK_TAG.length)).hash, ok }))
        // 열쇠 원문은 기록에 남기지 않는다
        assert.ok(!logged.join().includes(args[2].split('/').at(-1)!))
        return { browserPageId: 'p1' }
      }
      return { lines: lines.map((line) => ({ line })) }
    }
  })
  const error = await door.ask('0e5e', PAGE).then(() => null, (reason: Error) => reason.message)
  return { calls, error }
}

test('상대가 화면이 붙었다고 남기면 끝나고, 열지 못했으면 탭을 닫고 던진다', async () => {
  const port = DOOR_TAG + JSON.stringify({ port: 5000 })
  assert.equal((await ask([port], true)).error, null)
  const failed = await ask([port], false)
  assert.match(failed.error ?? '', /열지 못함/)
  assert.equal(failed.calls.at(-1), 'tab close')
  // 0.9.62보다 옛 버전이면 탭을 열지 않는다
  assert.deepEqual((await ask([], true)).calls, ['plugin logs'])
})
