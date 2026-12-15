// Orca 명령 실행. 플러그인 host API에는 봇 항목을 읽는 기능이 없어 CLI의 --json 출력을 읽는다.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type RunOrca = (args: string[], signal?: AbortSignal) => Promise<unknown>

// worker는 Orca 안의 Node로 돌아가므로, 실행 파일에서 위로 올라가며 같은 앱의 CLI를 찾는다.
// 윈도우의 orca.cmd는 execFile로 실행할 수 없어서(EINVAL) CLI 스크립트를 직접 실행한다.
function findCli(): string | null {
  for (let dir = dirname(process.execPath); dir !== dirname(dir); dir = dirname(dir)) {
    for (const resources of ['Resources', 'resources']) {
      const cli = join(dir, resources, 'app.asar.unpacked', 'out', 'cli', 'index.js')
      if (existsSync(cli)) return cli
    }
  }
  return null
}

/** 설치된 Orca의 화면 그림이 든 폴더. Electron의 Node는 app.asar 안을 폴더처럼 읽는다 */
export function findAssets(): string | null {
  const cli = findCli()
  if (!cli) return null
  const resources = join(dirname(cli), '..', '..', '..')
  return join(resources, 'app.asar', 'out', 'renderer', 'assets')
}

export const runOrca: RunOrca = (args, signal) => {
  const cli = findCli()
  const [file, prefix] = cli ? [process.execPath, [cli]] : ['orca', []]
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...prefix, ...args, '--json'],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 15_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        signal
      },
      (error, stdout, stderr) => {
        // 실패해도 stdout에 까닭이 JSON으로 온다.
        let answer: { ok?: boolean; result?: unknown; error?: { message?: string } } | null = null
        try {
          answer = JSON.parse(stdout)
        } catch {}
        if (answer?.ok) resolve(answer.result)
        else reject(new Error(answer?.error?.message ?? (stderr.trim() || error?.message || 'orca')))
      }
    )
  })
}

/** 주소를 Orca로 넘기는 명령. 셸을 거치지 않는 실행 파일만 쓴다 */
export function openCommand(url: string, platform: string): [file: string, args: string[]] {
  if (platform === 'darwin') return ['/usr/bin/open', [url]]
  if (platform === 'win32') {
    const root = process.env.SystemRoot ?? 'C:\\Windows'
    return [`${root}\\System32\\rundll32.exe`, ['url.dll,FileProtocolHandler', url]]
  }
  throw new Error('이 운영체제에서는 카드를 바로 열 수 없습니다. 봇의 항목에서 확인하세요.')
}

export async function openUrl(url: string): Promise<void> {
  const [file, args] = openCommand(url, process.platform)
  // 이 값이 남아 있으면 주소를 받아 켜지는 Orca가 앱이 아니라 Node로 실행된다.
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  await new Promise<void>((resolve, reject) => {
    execFile(file, args, { env, timeout: 15_000, windowsHide: true }, (error, _stdout, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve()
    )
  })
}

/** 클립보드에 글을 넣는 명령. 글은 표준 입력으로 넘겨 셸과 인자를 거치지 않는다 */
export function copyCommand(platform: string): [file: string, args: string[]] {
  if (platform === 'darwin') return ['/usr/bin/pbcopy', []]
  if (platform === 'win32') {
    // clip.exe는 한글이 깨져 PowerShell이 UTF-8로 읽게 한다.
    const root = process.env.SystemRoot ?? 'C:\\Windows'
    const script =
      '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'
    return [`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', script]]
  }
  throw new Error('이 운영체제에서는 글을 복사할 수 없습니다.')
}

export async function copyText(text: string): Promise<void> {
  const [file, args] = copyCommand(process.platform)
  await new Promise<void>((resolve, reject) => {
    const child = execFile(file, args, { timeout: 15_000, windowsHide: true }, (error, _stdout, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve()
    )
    child.stdin?.end(text, 'utf8')
  })
}
