// 0.9.62 페어링된 컴퓨터의 작업 공간을 보고 있을 때, 화면을 그 작업 공간의 새 탭으로 여는 길.
// 그 작업 공간의 탭은 127.0.0.1이 그 컴퓨터로 이어지므로 화면 서버도 그 컴퓨터가 띄워야 한다. 다른 컴퓨터의 플러그인을 바로 부르는 명령은 없어 이렇게 부탁한다.
// - 모든 컴퓨터의 OrcaBoard는 127.0.0.1의 빈 포트에 접수 서버를 켜 두고 포트를 자기 플러그인 기록에 남긴다
// - 부탁하는 쪽은 한 번짜리 열쇠를 만들어, 열쇠의 해시와 열 화면을 자기 기록에 남기고 열쇠가 든 주소를 새 탭으로 연다
// - 접수 서버는 들어온 열쇠의 해시를 페어링된 컴퓨터의 기록에서 찾는다. 찾으면 화면 서버를 띄워 그리로 보내고, 화면이 붙었는지를 자기 기록에 남긴다
// 열쇠 원문은 기록에 남기지 않는다. 기록에서 온 값은 믿지 않고 형식을 검사한다
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { RunOrca } from './cli'
import { body, isObject, text, time } from './remotereapply'
import { tr } from '../panel/i18n.js'

export const DOOR_TAG = 'orcaboard-door/1 '
export const ASK_TAG = 'orcaboard-open/1 '
export const DONE_TAG = 'orcaboard-opened/1 '
/** 포트가 기록(최근 200줄)에서 밀려나지 않게 다시 남기는 간격 */
const BEAT_MS = 30 * 60_000
/** 이보다 오래된 부탁은 받지 않는다. 두 컴퓨터의 시계 차이도 이 안이어야 한다 */
const ASK_TTL_MS = 60_000
/** 부탁하고 화면이 붙기까지 기다리는 시간. 그 뒤 기본 브라우저로 열 시간(15초)을 더해도 패널 요청의 30초 제한에 들어야 한다 */
const WAIT_MS = 10_000
const POLL_MS = 400
/** 기록에서 부탁을 찾아보는 횟수. 기록이 조금 늦게 보일 수 있다 */
const TRIES = 5
/** 동시에 확인하는 열쇠 수. 다른 프로그램이 아무 열쇠나 보내도 명령이 쌓이지 않게 한다 */
const MAX_CHECKS = 4

const TICKET = /^\/([\w-]{43})$/
const SHA = /^[0-9a-f]{64}$/
const FILES = ['index', 'flow', 'org'] as const

/** 열 화면. server는 흐름 보기에서 볼 컴퓨터이고, installation이 null이면 부탁받은 그 컴퓨터다 */
export type AwayPage = {
  file: (typeof FILES)[number]
  worktree: string
  id: string | null
  worker: string | null
  server: { name: string; installation: string | null } | null
}
export type Door = {
  /** environment 컴퓨터에 부탁해 연다. 화면이 붙은 것까지 보고, 안 되면 까닭을 던진다 */
  ask(environment: string, page: AwayPage): Promise<void>
  /** 접수 서버를 켠다. show는 화면 서버를 띄워 한 번짜리 주소와, 화면이 붙으면 참이 되는 약속을 준다 */
  listen(show: (page: AwayPage) => Promise<{ link: string; joined: Promise<boolean> }>): void
}

const shaOf = (ticket: string) => createHash('sha256').update(ticket, 'utf8').digest('hex')
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const orNull = (value: unknown, max: number): value is string | null => value === null || text(value, max)

export function pageOf(value: unknown): AwayPage | null {
  if (!isObject(value)) return null
  const { file, worktree, id, worker, server } = value
  if (!FILES.some((one) => one === file) || !text(worktree, 1000) || !/^(folder|id):/.test(worktree)) return null
  if (!orNull(id, 200) || !orNull(worker, 200)) return null
  if (server !== null && !(isObject(server) && text(server.name, 100) && orNull(server.installation, 100))) return null
  return { file, worktree, id, worker, server } as AwayPage
}

/** 기록에서 태그가 붙은 줄의 값. 새것이 뒤다 */
const valuesOf = (lines: string[], tag: string) => lines.map((line) => body(line, tag)).filter((value) => value !== null)

/** 웹 페이지가 보낸 요청은 Origin이나 Sec-Fetch-Site로, 이름을 바꿔 들어온 요청은 Host로 거른다 */
export function ticketOf({ method, url, headers }: Pick<IncomingMessage, 'method' | 'url' | 'headers'>, port: number): string | null {
  if (method !== 'GET' || headers.host !== `127.0.0.1:${port}` || headers.origin !== undefined) return null
  if ((headers['sec-fetch-site'] ?? 'none') !== 'none') return null
  return TICKET.exec(url ?? '')?.[1] ?? null
}

export function createDoor({ runOrca, keyOn, log }: { runOrca: RunOrca; keyOn: (environment: string) => Promise<string>; log: (line: string) => void }): Door {
  async function read(environment: string, signal?: AbortSignal): Promise<string[]> {
    const { lines = [] } = (await runOrca(['plugin', 'logs', await keyOn(environment), '--environment', environment], signal)) as { lines?: { line?: unknown }[] }
    return lines.map(({ line }) => String(line ?? ''))
  }

  async function findAsk(hash: string): Promise<AwayPage> {
    const { environments } = (await runOrca(['environment', 'list'])) as { environments: { id: string }[] }
    return Promise.any(
      environments.map(async ({ id }) => {
        for (let i = 0; i < TRIES; i++) {
          const ask = valuesOf(await read(id), ASK_TAG).find((one) => one.hash === hash)
          const page = ask && time(ask.at) && Math.abs(Date.now() - ask.at) <= ASK_TTL_MS ? pageOf(ask.page) : null
          if (page) return page
          await sleep(POLL_MS)
        }
        throw new Error('부탁한 기록이 없음')
      })
    )
  }

  async function openAway(environment: string, page: AwayPage, ticket: string, signal: AbortSignal) {
    const port = valuesOf(await read(environment, signal), DOOR_TAG).at(-1)?.port
    if (!Number.isInteger(port)) throw new Error('그 컴퓨터의 OrcaBoard에 접수 서버가 없음(0.9.62보다 옛 버전이거나 꺼져 있음)')
    signal.throwIfAborted()
    const hash = shaOf(ticket)
    log(ASK_TAG + JSON.stringify({ at: Date.now(), hash, page }))
    const url = `http://127.0.0.1:${port}/${ticket}`
    const { browserPageId } = (await runOrca(['open-url', '--url', url, '--worktree', page.worktree, '--environment', environment], signal)) as { browserPageId: string }
    try {
      for (;;) {
        const done = valuesOf(await read(environment, signal), DONE_TAG).find((one) => one.hash === hash)
        if (done?.ok === true) return
        if (done) throw new Error('그 컴퓨터가 화면을 열지 못함')
        await sleep(POLL_MS)
        signal.throwIfAborted()
      }
    } catch (error) {
      // 내용이 없는 탭을 남기지 않는다
      void runOrca(['tab', 'close', '--page', browserPageId, '--worktree', page.worktree, '--environment', environment]).catch(() => undefined)
      throw error
    }
  }

  return {
    async ask(environment, page) {
      const ticket = randomBytes(32).toString('base64url')
      const stop = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          stop.abort()
          reject(new Error(`${WAIT_MS / 1000}초 안에 화면이 붙지 않음`))
        }, WAIT_MS)
      })
      try {
        await Promise.race([openAway(environment, page, ticket, stop.signal), late])
      } catch (error) {
        // open-url은 실패한 까닭에 주소를 적는다
        throw new Error(String(error).replaceAll(ticket, '…'))
      } finally {
        clearTimeout(timer)
      }
    },

    listen(show) {
      /** 이미 들어온 열쇠의 해시와 그때. 맞든 틀리든 한 번만 본다 */
      const used = new Map<string, number>()
      let checks = 0
      let port = 0

      async function answer(ticket: string, res: ServerResponse) {
        const hash = shaOf(ticket)
        for (const [old, at] of used) if (Date.now() - at > 2 * ASK_TTL_MS) used.delete(old)
        if (used.has(hash) || checks >= MAX_CHECKS) return refuse(res)
        used.set(hash, Date.now())
        checks++
        const page = await findAsk(hash).catch(() => null).finally(() => checks--)
        if (!page) return refuse(res)
        const tell = (ok: boolean) => log(DONE_TAG + JSON.stringify({ hash, ok }))
        try {
          const { link, joined } = await show(page)
          res.writeHead(302, { Location: link, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
          res.end()
          tell(await joined)
        } catch (error) {
          log(`다른 컴퓨터가 부탁한 화면을 열지 못함: ${error}`)
          tell(false)
          if (!res.headersSent) refuse(res)
        }
      }

      const server = createServer((req, res) => {
        const ticket = ticketOf(req, port)
        if (ticket) void answer(ticket, res)
        else refuse(res)
      })
      server.once('error', (error) => log(`접수 서버를 켜지 못함: ${error}`))
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') return
        port = address.port
        const beat = () => log(DOOR_TAG + JSON.stringify({ port }))
        beat()
        setInterval(beat, BEAT_MS)
      })
    }
  }
}

function refuse(res: ServerResponse) {
  res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(tr`OrcaBoard 화면을 열지 못했습니다. OrcaBoard에서 다시 눌러 주세요.`)
}
