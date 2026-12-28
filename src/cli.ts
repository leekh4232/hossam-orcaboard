// Orca 명령 실행. 플러그인 host API에는 봇 항목을 읽는 기능이 없어 CLI의 --json 출력을 읽는다.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tr } from '../panel/i18n.js'

/**
 * 제한 시간을 넘겨 끊은 명령. 쓰기 명령이면 이미 적용됐을 수 있으므로 실패로 단정하지 않는다
 */
export class OrcaTimeout extends Error {
  constructor() {
    super(tr`Orca가 제시간에 답하지 않아 끝났는지 확인하지 못했습니다.`)
  }
}

export type RunOrca = (args: string[], signal?: AbortSignal) => Promise<unknown>

// 실행 파일에서 위로 올라가며 같은 앱의 CLI를 찾는다.
function findCli(): string | null {
  for (let dir = dirname(process.execPath); dir !== dirname(dir); dir = dirname(dir)) {
    for (const resources of ['Resources', 'resources']) {
      const cli = join(dir, resources, 'app.asar.unpacked', 'out', 'cli', 'index.js')
      if (existsSync(cli)) return cli
    }
  }
  return null
}

const resourcesOf = (cli: string) => join(dirname(cli), '..', '..', '..')

/** 설치된 Orca의 화면 그림이 든 폴더. Electron의 Node만 app.asar 안을 폴더처럼 읽어서, Bun에서는 풀려 있는 쪽을 읽는다 */
export function findAssets(): string | null {
  const cli = findCli()
  if (!cli) return null
  return join(resourcesOf(cli), process.versions.bun ? 'app.asar.unpacked' : 'app.asar', 'out', 'renderer', 'assets')
}

export type OrcaCommand = { file: string; prefix: string[]; env: Record<string, string | undefined> }

/**
 * orca CLI를 실행할 파일, 앞 인자, 환경 변수.
 * 윈도우의 orca.cmd는 execFile로 실행할 수 없어서(EINVAL) 옆의 orca.exe를 쓰고, 없으면 worker를 돌리는 실행 파일로 CLI를 직접 실행한다.
 * Orca 1.4.317에서 worker가 Bun으로 만든 orca-runtime으로 돌 수 있다. 이 파일은 스크립트 경로를 명령 이름으로 읽으므로
 * Orca의 실행 스크립트(bin/orca)와 같은 인자로 부른다. Electron의 Node로 돌면 CLI 스크립트 경로를 준다
 */
export function orcaCommand(): OrcaCommand {
  const env = { ...process.env }
  if (process.versions.bun) {
    delete env.ELECTRON_RUN_AS_NODE
    delete env.BUN_OPTIONS
    return { file: process.execPath, prefix: ['--orca-internal-child', 'cli'], env }
  }
  const cli = findCli()
  // 윈도우: Orca.exe를 Node로 켜면 명령 하나에 몇 초가 걸려 15초 제한에 가까워진다. orca.cmd가 부르는 실행 파일을 바로 쓴다
  const native = cli && process.platform === 'win32' ? join(resourcesOf(cli), 'bin', 'orca.exe') : ''
  if (native && existsSync(native)) {
    delete env.ELECTRON_RUN_AS_NODE
    return { file: native, prefix: [], env }
  }
  env.ELECTRON_RUN_AS_NODE = '1'
  return cli ? { file: process.execPath, prefix: [cli], env } : { file: 'orca', prefix: [], env }
}

/**
 * 0.9.40 자료 폴더의 명령(bin/orcaboard-org)이 스크립트를 돌릴 실행 파일. ELECTRON_RUN_AS_NODE=1로 부른다.
 * worker가 Bun(orca-runtime)으로 돌면 그 파일은 스크립트를 받지 않아 같은 앱의 Orca를 쓴다. 찾지 못하면 PATH의 node
 */
export function nodeCommand(): string {
  if (!process.versions.bun) return process.execPath
  const cli = findCli()
  if (!cli) return 'node'
  const app = join(resourcesOf(cli), '..', ...(process.platform === 'win32' ? ['Orca.exe'] : ['MacOS', 'Orca']))
  return existsSync(app) ? app : 'node'
}

/** execFile의 오류. killed는 제한 시간을 넘겨 끊었을 때 참이다 */
type Failure = Error & { code?: number | string | null; killed?: boolean }

/** 종료 코드로 끝난 명령의 error.message에는 명령과 인자(보낸 글) 전체가 들어 있어 쓰지 않는다 */
function failureOf(error: Failure | null): string {
  if (error && typeof error.code !== 'number') return error.message
  return tr`Orca 명령이 답 없이 끝났습니다(종료 코드 ${error?.code ?? 0}).`
}

export const runOrca: RunOrca = (args, signal) => runWith(orcaCommand(), args, signal)

/** 윈도우가 명령 한 줄로 받는 가장 긴 글자 수(CreateProcess) */
const WINDOWS_LINE = 32_767

/** 윈도우에서 넘길 수 없게 긴 명령이면 까닭. 빈칸과 따옴표 때문에 늘어나는 길이는 넉넉히 잡는다 */
export function tooLong(words: string[], platform: string): string | null {
  if (platform !== 'win32') return null
  const length = words.reduce((sum, word) => sum + word.length + (word.match(/["\\]/g)?.length ?? 0) + 3, 0)
  return length < WINDOWS_LINE ? null : tr`글이 너무 길어 Orca에 넘기지 않았습니다. 윈도우는 한 번에 약 3만 자까지 넘길 수 있으니 글을 나누거나 줄여 주세요.`
}

/** 실행 파일과 앞 인자를 정해 CLI를 실행한다. 인자는 셸을 거치지 않고 그대로 넘어간다(시험은 가짜 CLI로 이것을 확인) */
export function runWith({ file, prefix, env }: OrcaCommand, args: string[], signal?: AbortSignal, timeout = 15_000): Promise<unknown> {
  const words = [...prefix, ...args, '--json']
  const why = tooLong([file, ...words], process.platform)
  if (why) return Promise.reject(new Error(why))
  return new Promise((resolve, reject) => {
    execFile(
      file,
      words,
      {
        env,
        timeout,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        signal
      },
      (error: Failure | null, stdout, stderr) => {
        // 실패해도 stdout에 까닭이 JSON으로 온다.
        let answer: { ok?: boolean; result?: unknown; error?: { message?: string } } | null = null
        try {
          answer = JSON.parse(stdout)
        } catch {}
        if (answer?.ok) resolve(answer.result)
        else if (error?.killed) reject(new OrcaTimeout())
        else reject(new Error(answer?.error?.message ?? (stderr.trim() || failureOf(error))))
      }
    )
  })
}

/**
 * 주소를 운영체제의 열기 명령으로 Orca에 넘긴다(0.7.0과 같은 방법, 0.9.2에서 원격 항목 열기에 다시 씀).
 * 셸을 거치지 않는 실행 파일에 주소를 인자 하나로 넘긴다
 */
export function openCommand(url: string, platform: string): [file: string, args: string[]] {
  if (platform === 'darwin') return ['/usr/bin/open', [url]]
  if (platform === 'win32') {
    const root = process.env.SystemRoot ?? 'C:\\Windows'
    return [`${root}\\System32\\rundll32.exe`, ['url.dll,FileProtocolHandler', url]]
  }
  // 리눅스 배포판마다 자리가 달라 PATH에서 찾는다
  return ['xdg-open', [url]]
}

export async function openUrl(url: string): Promise<void> {
  const [file, args] = openCommand(url, process.platform)
  // 이 값이 남아 있으면 주소를 받아 켜지는 Orca가 앱이 아니라 Node로 실행된다.
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (file === 'xdg-open') return openDetached(file, args, env)
  await new Promise<void>((resolve, reject) => {
    execFile(file, args, { env, timeout: 15_000, windowsHide: true }, (error, _stdout, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve()
    )
  })
}

/** xdg-open은 브라우저를 직접 띄워 그 창이 닫힐 때까지 끝나지 않기도 한다. 바로 실패하지 않으면 연 것으로 보고, 끄지 않는다 */
function openDetached(file: string, args: string[], env: Record<string, string | undefined>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, detached: true, stdio: 'ignore' })
    child.on('error', (error) => reject(missing(error) ? new Error(tr`xdg-open이 없어 브라우저를 열지 못했습니다. xdg-utils를 설치해 주세요.`) : error))
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(tr`브라우저를 열지 못했습니다(xdg-open, ${code}).`))))
    setTimeout(resolve, 3_000)
    child.unref()
  })
}

/** 실행 파일이 없음 */
export const missing = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ENOENT'
