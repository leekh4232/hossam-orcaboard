import { assert, test } from 'orca/testing'
import { startDashboard, type Api } from './server'

const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname)
const api: Api = {
  'task.read': async (input) => ({ asked: input }),
  'task.usage': async () => {
    throw new Error('읽지 못함')
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 시험용 짧은 시간으로 띄운다 */
function start(more: { grace?: number; firstWait?: number } = {}) {
  return startDashboard({ root: ROOT, api, grace: 150, firstWait: 2000, awake: async () => null, ...more })
}

/** SSE 연결을 열고 받은 글을 모은다. close를 부르면 끊는다(탭을 닫음) */
async function open(url: string) {
  const stop = new AbortController()
  const response = await fetch(url, { signal: stop.signal })
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const reading = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        text += decoder.decode(value)
      }
    } catch {}
  })()
  return { response, text: () => text, close: () => (stop.abort(), reading) }
}

test('127.0.0.1의 빈 포트에 띄우고, 토큰이 든 주소로만 대시보드 파일과 자료를 준다', async () => {
  const server = await start()
  try {
    const page = new URL(server.url('u 1'))
    assert.equal(page.hostname, '127.0.0.1')
    assert.equal(page.searchParams.get('id'), 'u 1')
    const html = await fetch(page)
    assert.equal(html.status, 200)
    assert.match(html.headers.get('content-type') ?? '', /text\/html/)
    assert.match(await html.text(), /timeline\.js/)
    // 페이지가 상대 주소로 부르는 파일
    for (const file of ['timeline.js', 'api.js', 'format.js', 'timeline.css', '../panel/format.js']) {
      assert.equal((await fetch(new URL(file, page))).status, 200, file)
    }
    const read = await fetch(new URL('../api/task.read', page), { method: 'POST', body: '{"id":"u1"}' })
    assert.deepEqual(await read.json(), { ok: true, result: { asked: { id: 'u1' } } })
    const failed = await fetch(new URL('../api/task.usage', page), { method: 'POST', body: '{"id":"u1"}' })
    assert.equal(failed.status, 500)
    assert.deepEqual(await failed.json(), { ok: false, error: '읽지 못함' })
    // CORS를 열지 않는다
    assert.equal(read.headers.get('access-control-allow-origin'), null)
  } finally {
    server.close()
  }
})

test('토큰이 없거나 틀린 요청, 내보내지 않는 파일과 요청은 거부한다', async () => {
  const server = await start()
  try {
    const page = new URL(server.url('u1'))
    const root = `${page.origin}/`
    const token = page.pathname.split('/')[1]
    assert.ok(token.length >= 40)
    assert.equal((await fetch(`${root}timeline/index.html`)).status, 403)
    assert.equal((await fetch(`${root}x${token.slice(1)}/timeline/index.html`)).status, 403)
    assert.equal((await fetch(`${root}${token}/events`.replace(token, 'nope'))).status, 403)
    assert.equal((await fetch(`${root}nope/api/task.read`, { method: 'POST', body: '{}' })).status, 403)
    assert.equal((await fetch(`${root}${token}/orca-plugin.json`)).status, 404)
    assert.equal((await fetch(`${root}${token}/src/worker.ts`)).status, 404)
    assert.equal((await fetch(`${root}${token}/timeline/../src/worker.ts`)).status, 404)
    assert.equal((await fetch(`${root}${token}/api/task.open`, { method: 'POST', body: '{}' })).status, 404)
    assert.equal((await fetch(`${root}${token}/api/toString`, { method: 'POST', body: '{}' })).status, 404)
    assert.equal((await fetch(`${root}${token}/api/task.read`)).status, 404) // GET
    // 실행마다 토큰이 새로 생긴다
    const other = await start()
    assert.notEqual(new URL(other.url('u1')).pathname.split('/')[1], token)
    other.close()
  } finally {
    server.close()
  }
})

test('열린 연결이 모두 끊기고 유예가 지나면 서버를 끈다', async () => {
  const server = await start()
  let closed = false
  void server.closed.then(() => (closed = true))
  const events = new URL('../events', server.url('u1')).href
  const tab = await open(events)
  assert.equal(tab.response.status, 200)
  assert.match(tab.response.headers.get('content-type') ?? '', /text\/event-stream/)
  await sleep(30)
  assert.equal(server.clients(), 1)
  // 다른 작업을 누르면 열린 탭에 알린다
  server.show('u2')
  // 흐름 보기 단추를 다시 누르면 열린 탭에 다시 읽으라고 알린다
  server.reread()
  await sleep(30)
  assert.match(tab.text(), /event: show\ndata: {"id":"u2"}/)
  assert.match(tab.text(), /event: reread\ndata: {}/)
  // 흐름 보기 화면도 같은 토큰 아래에서 내보낸다
  assert.equal((await fetch(server.flowUrl())).status, 200)
  assert.match(server.flowUrl(), /\/timeline\/flow\.html$/)
  // 흐름 보기 상세의 워커 줄이 쓰는 AI 이름표(0.8.6)
  assert.equal((await fetch(new URL('../panel/usage.js', server.flowUrl()))).status, 200)
  await tab.close()
  await sleep(50)
  assert.equal(server.clients(), 0)
  assert.equal(closed, false) // 유예 중
  await server.closed
  await assert.rejects(fetch(server.url('u1')))
})

test('유예 중에 다시 붙으면(새로고침) 서버를 끄지 않는다', async () => {
  const server = await start()
  let closed = false
  void server.closed.then(() => (closed = true))
  const events = new URL('../events', server.url('u1')).href
  const first = await open(events)
  await sleep(30)
  await first.close()
  await sleep(50)
  const again = await open(events)
  await sleep(300) // 유예(150ms)보다 길게
  assert.equal(closed, false)
  assert.equal(server.clients(), 1)
  assert.equal((await fetch(server.url('u1'))).status, 200)
  await again.close()
  await server.closed
})

test('페이지가 한 번도 붙지 않으면 기다렸다가 끈다', async () => {
  const server = await start({ firstWait: 100 })
  await server.closed
  assert.equal(server.clients(), 0)
})
