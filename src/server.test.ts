import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { startDashboard, type Api } from './server'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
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

/** 브라우저처럼 한 번짜리 주소로 들어가 쿠키와 페이지 주소를 받는다 */
async function enter(server: { link: (file: 'index', query: { id: string }) => string }, id = 'u1') {
  const link = server.link('index', { id })
  const answer = await fetch(link, { redirect: 'manual' })
  const page = new URL(answer.headers.get('location') ?? '', link)
  const cookie = (answer.headers.get('set-cookie') ?? '').split(';')[0]
  const get = (path: string) => fetch(new URL(path, page), { headers: { cookie } })
  const post = (path: string, origin = page.origin) => fetch(new URL(path, page), { method: 'POST', body: '{"id":"u1"}', headers: { cookie, origin } })
  return { link, answer, page, cookie, get, post }
}

/** SSE 연결을 열고 받은 글을 모은다. close를 부르면 끊는다(탭을 닫음) */
async function open(url: URL, cookie: string) {
  const stop = new AbortController()
  const response = await fetch(url, { signal: stop.signal, headers: { cookie } })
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

test('127.0.0.1의 빈 포트에 띄우고, 한 번짜리 주소로 들어온 브라우저에만 대시보드 파일과 자료를 준다', async () => {
  const server = await start()
  try {
    const { link, answer, page, cookie, get, post } = await enter(server, 'u 1')
    assert.equal(answer.status, 302)
    assert.equal(page.hostname, '127.0.0.1')
    assert.equal(page.searchParams.get('id'), 'u 1')
    // 방문 기록에 남는 페이지 주소에는 토큰이 없고, 한 번 쓴 주소로는 다시 들어오지 못한다
    assert.ok(!page.href.includes(cookie.split('=')[1]))
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 403)
    const html = await get(page.href)
    assert.equal(html.status, 200)
    assert.match(html.headers.get('content-type') ?? '', /text\/html/)
    assert.match(await html.text(), /timeline\.js/)
    // 페이지가 상대 주소로 부르는 파일
    for (const file of ['timeline.js', 'api.js', 'format.js', 'timeline.css', 'flow.html', '../panel/format.js', '../panel/usage.js', '../panel/screen.js', '../panel/office/view.js']) {
      assert.equal((await get(file)).status, 200, file)
    }
    const read = await post('../api/task.read')
    assert.deepEqual(await read.json(), { ok: true, result: { asked: { id: 'u1' } } })
    const failed = await post('../api/task.usage')
    assert.equal(failed.status, 500)
    assert.deepEqual(await failed.json(), { ok: false, error: '읽지 못함' })
    // CORS를 열지 않는다
    assert.equal(read.headers.get('access-control-allow-origin'), null)
  } finally {
    server.close()
  }
})

test('쿠키가 없거나 다른 페이지가 보낸 요청, 내보내지 않는 파일과 요청은 거부한다', async () => {
  const server = await start()
  try {
    const { page, cookie, get, post } = await enter(server)
    assert.equal((await fetch(page)).status, 403)
    assert.equal((await fetch(page, { headers: { cookie: 'orcaboard=nope' } })).status, 403)
    assert.equal((await get('/nope/timeline/index.html')).status, 403)
    assert.equal((await post('../api/task.read', 'http://127.0.0.1:1')).status, 403)
    assert.equal((await get('../orca-plugin.json')).status, 404)
    assert.equal((await get('../src/worker.ts')).status, 404)
    assert.equal((await post('../api/task.open')).status, 404)
    assert.equal((await post('../api/toString')).status, 404)
    assert.equal((await get('../api/task.read')).status, 404)
    // 실행마다 토큰이 새로 생긴다
    const other = await start()
    assert.notEqual((await enter(other)).cookie, cookie)
    other.close()
  } finally {
    server.close()
  }
})

test('열린 연결이 모두 끊기고 유예가 지나면 서버를 끈다', async () => {
  const server = await start()
  let closed = false
  void server.closed.then(() => (closed = true))
  const { page, cookie, get } = await enter(server)
  const events = new URL('../events', page)
  const tab = await open(events, cookie)
  assert.equal(tab.response.status, 200)
  assert.match(tab.response.headers.get('content-type') ?? '', /text\/event-stream/)
  await sleep(30)
  assert.equal(server.clients(), 1)
  await tab.close()
  await sleep(50)
  assert.equal(server.clients(), 0)
  assert.equal(closed, false) // 유예 중
  await server.closed
  await assert.rejects(get(page.href))
})

test('유예 중에 다시 붙으면(새로고침) 서버를 끄지 않는다', async () => {
  const server = await start()
  let closed = false
  void server.closed.then(() => (closed = true))
  const { page, cookie, get } = await enter(server)
  const events = new URL('../events', page)
  const first = await open(events, cookie)
  await sleep(30)
  await first.close()
  await sleep(50)
  const again = await open(events, cookie)
  await sleep(300) // 유예(150ms)보다 길게
  assert.equal(closed, false)
  assert.equal(server.clients(), 1)
  assert.equal((await get(page.href)).status, 200)
  await again.close()
  await server.closed
})

test('페이지가 한 번도 붙지 않으면 기다렸다가 끈다', async () => {
  const server = await start({ firstWait: 100 })
  await server.closed
  assert.equal(server.clients(), 0)
})
