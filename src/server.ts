// 대시보드를 Orca 브라우저 탭(열지 못하면 기본 브라우저)에 띄우는 로컬 웹 서버. 대시보드를 열 때만 켜고, 탭이 닫히면 끈다.
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { langNow, tr } from '../panel/i18n.js'

export type Api = Record<string, (input: unknown, signal: AbortSignal) => Promise<unknown>>

/** 내보내는 파일. 이 밖의 경로는 모두 404다 */
const FILES: Record<string, string> = {
  'timeline/index.html': 'text/html; charset=utf-8',
  'timeline/timeline.js': 'text/javascript; charset=utf-8',
  'timeline/format.js': 'text/javascript; charset=utf-8',
  'timeline/api.js': 'text/javascript; charset=utf-8',
  'timeline/timeline.css': 'text/css; charset=utf-8',
  'timeline/flow.html': 'text/html; charset=utf-8',
  'timeline/flow.js': 'text/javascript; charset=utf-8',
  'timeline/flow.css': 'text/css; charset=utf-8',
  // 0.9.30 조직 탭 「조직도」
  'timeline/org.html': 'text/html; charset=utf-8',
  'timeline/org.js': 'text/javascript; charset=utf-8',
  'timeline/org.css': 'text/css; charset=utf-8',
  // 조직도가 봇별 작업을 패널 조직 탭과 같이 센다(unfold)
  'panel/office/view.js': 'text/javascript; charset=utf-8',
  'panel/i18n.js': 'text/javascript; charset=utf-8',
  'panel/en.js': 'text/javascript; charset=utf-8',
  'panel/format.js': 'text/javascript; charset=utf-8',
  // 흐름 보기의 워커 줄이 패널과 같은 AI 이름(aiName)을 쓴다
  'panel/usage.js': 'text/javascript; charset=utf-8',
  'panel/screen.js': 'text/javascript; charset=utf-8',
  // 0.9.0 오른쪽 위 이름·버전·업데이트 상태(패널과 같은 파일)
  'panel/appbar.js': 'text/javascript; charset=utf-8',
  'panel/appbar.css': 'text/css; charset=utf-8'
}
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  // no-referrer면 브라우저에 따라 POST의 Origin이 null로 와서 아래 출처 확인에 걸린다
  'Referrer-Policy': 'same-origin',
  // 봇 그림은 data: 주소로 온다.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
}
const MAX_BODY = 64 * 1024
const COOKIE = 'orcaboard'

export type Dashboard = {
  /** 그 화면을 여는 한 번짜리 주소. 한 번 들어오면 못 쓰게 되고, 페이지 주소에는 토큰이 없다 */
  link(file: 'index' | 'flow' | 'org', query?: Record<string, string | undefined>): string
  /** 페이지가 한 번이라도 붙었으면 참. ms 안에 붙지 않으면 거짓(0.9.53) */
  joined(ms: number): Promise<boolean>
  /** 지금 열려 있는 대시보드 페이지 수 */
  clients(): number
  close(): void
  /** 서버가 꺼지면 풀린다 */
  closed: Promise<void>
}

/**
 * 127.0.0.1의 빈 포트에 서버를 띄운다. CORS 머리글은 보내지 않는다.
 * 0.9.39 브라우저 방문 기록에 접근 토큰이 남지 않게, 한 번만 쓰는 주소(link)로 들어오면 토큰을 쿠키로 주고 토큰 없는 주소로 보낸다.
 * 쿠키는 포트를 가리지 않으므로 실행마다 다른 첫 경로(room, 비밀 아님)에 묶어 다른 로컬 서버로 가지 않게 한다.
 * 탭이 열려 있는지는 페이지가 열어 두는 SSE 연결로 안다. 숨겨진 탭은 타이머가 크게 느려져 주기 신호로는 열린 탭도 닫힌 것으로
 * 볼 수 있기 때문이다. 연결이 모두 끊기고 grace가 지나면 끈다(새로고침하면 잠깐 끊겼다가 다시 붙는다).
 * Orca는 한동안 요청이 없는 worker를 멈추므로, 서버가 켜져 있는 동안 awake를 주기적으로 부른다.
 */
export async function startDashboard({
  root,
  api,
  grace = 10_000,
  firstWait = 60_000,
  ping = 25_000,
  awake,
  awakeEvery = 60_000,
  log = () => undefined
}: {
  /** 플러그인 폴더 */
  root: string
  api: Api
  /** 마지막 연결이 끊긴 뒤 기다리는 시간 */
  grace?: number
  /** 페이지가 한 번도 붙지 않으면 이만큼 뒤에 끈다 */
  firstWait?: number
  /** 연결을 살아 있게 하는 SSE 주석 간격 */
  ping?: number
  awake: () => Promise<unknown>
  awakeEvery?: number
  log?: (text: string) => void
}): Promise<Dashboard> {
  const token = randomBytes(32).toString('base64url')
  const room = randomBytes(8).toString('hex')
  /** 아직 쓰지 않은 한 번짜리 열쇠와 보낼 주소 */
  const tickets = new Map<string, string>()
  const streams = new Set<ServerResponse>()
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  let done = false
  let origin = ''
  let finish: () => void = () => undefined
  const closed = new Promise<void>((resolve) => (finish = resolve))
  let attach: () => void = () => undefined
  const attached = new Promise<void>((resolve) => (attach = resolve))

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      log(`대시보드 요청 실패: ${error}`)
      if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', '')
      else res.end()
    })
  })

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const [, first, ...rest] = path.split('/')
    const page = first === room && req.method === 'GET' && rest[0] === 'open' ? tickets.get(rest[1]) : undefined
    if (page) {
      tickets.delete(rest[1])
      res.writeHead(302, { ...HEADERS, Location: page, 'Set-Cookie': `${COOKIE}=${token}; Path=/${room}/; HttpOnly; SameSite=Lax` })
      return res.end()
    }
    const allowed = first === room && (req.headers.cookie ?? '').split('; ').includes(`${COOKIE}=${token}`)
    // 다른 포트의 페이지도 같은 사이트로 쳐 쿠키가 붙으므로, 동작을 받는 POST는 이 서버의 페이지가 보낸 것만 받는다
    if (!allowed || (req.method === 'POST' && req.headers.origin !== origin)) return send(res, 403, 'text/plain; charset=utf-8', '')
    const name = rest.join('/')
    if (req.method === 'GET' && name === 'events') return listen(res)
    if (req.method === 'GET' && FILES[name]) {
      const file = await readFile(join(root, ...name.split('/')))
      // 페이지의 i18n.js가 문서의 lang을 보고 언어를 정한다
      return send(res, 200, FILES[name], name.endsWith('.html') ? file.toString().replace('<html lang="ko">', `<html lang="${langNow()}">`) : file)
    }
    if (req.method === 'POST' && rest[0] === 'api' && rest.length === 2 && Object.hasOwn(api, rest[1])) {
      return call(req, res, api[rest[1]])
    }
    send(res, 404, 'text/plain; charset=utf-8', '')
  }

  async function call(req: IncomingMessage, res: ServerResponse, run: Api[string]) {
    const body = await readBody(req)
    if (body === null) return send(res, 413, 'text/plain; charset=utf-8', '')
    // 페이지를 닫으면 하던 읽기도 멈춘다.
    const stop = new AbortController()
    res.on('close', () => stop.abort())
    let answer: { ok: true; result: unknown } | { ok: false; error: string }
    try {
      answer = { ok: true, result: await run(body ? JSON.parse(body) : null, stop.signal) }
    } catch (error) {
      answer = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (!res.writableEnded) send(res, answer.ok ? 200 : 500, 'application/json; charset=utf-8', JSON.stringify(answer))
  }

  function listen(res: ServerResponse) {
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' })
    res.write(': open\n\n')
    streams.add(res)
    attach()
    clearTimeout(stopTimer)
    res.on('close', () => {
      streams.delete(res)
      if (!streams.size && !done) stopTimer = setTimeout(close, grace)
    })
  }

  function close() {
    if (done) return
    done = true
    clearTimeout(stopTimer)
    clearInterval(pinger)
    clearInterval(waker)
    for (const res of streams) res.end()
    streams.clear()
    server.close(() => finish())
    server.closeAllConnections()
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error(tr`대시보드 서버의 포트를 알 수 없습니다`)
  origin = `http://127.0.0.1:${address.port}`

  const pinger = setInterval(() => {
    for (const res of streams) res.write(': ping\n\n')
  }, ping)
  const waker = setInterval(() => void awake().catch(() => undefined), awakeEvery)
  stopTimer = setTimeout(close, firstWait)

  return {
    link(file, query = {}) {
      const search = Object.entries(query).flatMap(([key, value]) => (value ? [`${key}=${encodeURIComponent(value)}`] : [])).join('&')
      const ticket = randomBytes(32).toString('base64url')
      tickets.set(ticket, `/${room}/timeline/${file}.html${search ? `?${search}` : ''}`)
      return `${origin}/${room}/open/${ticket}`
    },
    joined: (ms) =>
      new Promise((resolve) => {
        const late = setTimeout(() => resolve(false), ms)
        void attached.then(() => {
          clearTimeout(late)
          resolve(true)
        })
      }),
    clients: () => streams.size,
    close,
    closed
  }
}

function send(res: ServerResponse, status: number, type: string, body: string | Uint8Array) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type })
  res.end(body)
}

/** 너무 크면 null */
async function readBody(req: IncomingMessage): Promise<string | null> {
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) return null
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}
