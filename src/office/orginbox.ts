// 0.9.40 총괄 팀장의 조직 설정 명령(orcaboard-org)과 플러그인이 만나는 곳. 포트를 열지 않고 자료 폴더의 파일로 주고받는다.
// - 명령(src/orgctl.mjs)이 org-control/req-<번호>.json을 두면 읽자마자 지우고 처리해 res-<번호>.json을 둔다. 답은 명령이 읽고 지운다
// - 누가 불렀는지는 처리 함수(src/office/orgcontrol.ts)가 Orca에 물어 확인한다. 폴더 권한은 다른 사용자 계정만 막는다
// - 플러그인은 판마다 다른 폴더에 설치되므로, 켤 때마다 자료 폴더의 bin/에 지금 판을 가리키는 실행 파일을 다시 쓴다
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeCommand } from '../cli'
import { isObject } from '../remotereapply'
import { tr } from '../../panel/i18n.js'

const POLL_MS = 2_000
/** 이보다 오래된 요청은 실행하지 않는다. 명령은 60초만 기다린다 */
const REQUEST_TTL_MS = 2 * 60_000
const ANSWER_TTL_MS = 10 * 60_000
const REQUEST_MAX = 1024 * 1024
const REQUEST = /^req-([0-9a-f]{16})\.json$/

type Handle = (session: unknown, name: unknown, input: Record<string, unknown>) => Promise<unknown>

/** 기다리는 요청을 모두 처리하고 읽어 가지 않은 답과 쓰다 만 파일을 지운다 */
export async function answerRequests(dir: string, handle: Handle, now: number): Promise<void> {
  for (const name of await readdir(dir)) {
    const path = join(dir, name)
    const id = REQUEST.exec(name)?.[1]
    // 그 사이 명령이 답을 읽고 지웠을 수 있다
    const info = await stat(path).catch(() => null)
    if (!info) continue
    if (!id) {
      if (now - info.mtimeMs > ANSWER_TTL_MS) await rm(path, { force: true })
      continue
    }
    const text = info.size <= REQUEST_MAX ? await readFile(path, 'utf8').catch(() => '') : ''
    // 처리하다 꺼져도 다시 실행하지 않게 먼저 지운다
    await rm(path, { force: true })
    let request: unknown = null
    try {
      request = JSON.parse(text)
    } catch {}
    if (!isObject(request) || request.version !== 1 || typeof request.at !== 'number' || now - request.at > REQUEST_TTL_MS) continue
    const answer = await handle(request.session, request.command, isObject(request.input) ? request.input : {}).then(
      (result) => ({ ok: true, result }),
      (error) => ({ ok: false, error: { message: error instanceof Error ? error.message : String(error) } })
    )
    const draft = join(dir, `tmp-${id}`)
    await writeFile(draft, JSON.stringify(answer), { mode: 0o600 })
    await rename(draft, join(dir, `res-${id}.json`))
  }
}

/** dataDir는 스크립트의 첫 인자로 넘긴다. 없으면 부른 인자만 넘긴다 */
type Launcher = { file: string; script: string; dataDir?: string; home: string }

const wordsOf = ({ file, script, dataDir }: Launcher) => [file, script, ...(dataDir === undefined ? [] : [dataDir])]

export function shLauncher(launcher: Launcher): string {
  const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`
  return tr`#!/bin/sh\n# OrcaBoard가 켤 때마다 다시 씁니다. 고치지 마세요\nunset NODE_OPTIONS\nELECTRON_RUN_AS_NODE=1 exec ${wordsOf(launcher).map(quote).join(' ')} "$@"\n`
}

/** 홈 폴더 이름에 한글이 있으면 cmd가 파일 글자를 잘못 읽어, 홈 경로는 환경 변수로 적는다 */
export function cmdLauncher(launcher: Launcher): string {
  const { home } = launcher
  const quote = (path: string) => {
    const inHome = path.toLowerCase().startsWith(`${home}\\`.toLowerCase())
    return `"${inHome ? '%USERPROFILE%' : ''}${(inHome ? path.slice(home.length) : path).replace(/%/g, '%%')}"`
  }
  return ['@echo off', 'setlocal', 'set NODE_OPTIONS=', 'set ELECTRON_RUN_AS_NODE=1', `${wordsOf(launcher).map(quote).join(' ')} %*`, ''].join('\r\n')
}

/** 명령 실행 파일을 두고 요청을 받기 시작한다. 돌려주는 함수를 부르면 멈춘다. active가 거짓이면(같은 컴퓨터의 다른 설치가 맡음) 받지 않는다 */
export async function startOrgCommands({ dataDir, handle, active, log, pollMs = POLL_MS }: { dataDir: string; handle: Handle; active: () => boolean; log: (line: string) => void; pollMs?: number }): Promise<() => void> {
  const dir = join(dataDir, 'org-control')
  const bin = join(dataDir, 'bin')
  const target = { file: nodeCommand(), script: fileURLToPath(new URL('../orgctl.mjs', import.meta.url)), dataDir, home: homedir() }
  const windows = process.platform === 'win32'
  const launcher = join(bin, windows ? 'orcaboard-org.cmd' : 'orcaboard-org')

  let written = false
  let reported = ''
  let running = false
  const tick = async () => {
    if (running || !active()) return
    running = true
    try {
      // 켜 둔 동안 폴더가 지워져도 다시 만들어 이어서 받는다
      await mkdir(dir, { recursive: true, mode: 0o700 })
      if (!written) {
        await mkdir(bin, { recursive: true })
        await writeFile(launcher, windows ? cmdLauncher(target) : shLauncher(target), 'utf8')
        if (!windows) await chmod(launcher, 0o755)
        written = true
      }
      await answerRequests(dir, handle, Date.now())
      reported = ''
    } catch (error) {
      // 2초마다 같은 줄을 남기면 다른 컴퓨터가 읽는 기록(최근 200줄)이 밀려난다
      const line = tr`조직 설정 명령 처리 실패: ${error}`
      if (line !== reported) log(line)
      reported = line
    } finally {
      running = false
    }
  }
  const timer = setInterval(tick, pollMs)
  void tick()
  return () => clearInterval(timer)
}
