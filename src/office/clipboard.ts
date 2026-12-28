// 클립보드에 글을 넣는다. 글은 표준 입력으로 넘겨 셸과 인자를 거치지 않는다(orcaboard와 같은 방식).
import { spawn } from 'node:child_process'
import { missing } from '../cli'
import { tr } from '../../panel/i18n.js'

/** 차례로 해 볼 명령. 리눅스는 화면 방식(Wayland, X11)마다 쓰는 도구가 달라 있는 것을 쓴다 */
export function copyCommands(platform: string): [file: string, args: string[]][] {
  if (platform === 'darwin') return [['/usr/bin/pbcopy', []]]
  if (platform === 'win32') {
    // clip.exe는 한글이 깨져 PowerShell이 UTF-8로 읽게 한다.
    const root = process.env.SystemRoot ?? 'C:\\Windows'
    const script = '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'
    return [[`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', script]]]
  }
  const wayland: [string, string[]] = ['wl-copy', []]
  const x11: [string, string[]] = ['xclip', ['-selection', 'clipboard']]
  return process.env.WAYLAND_DISPLAY ? [wayland, x11] : [x11, wayland]
}

function pipe(file: string, args: string[], text: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // wl-copy와 xclip은 글을 쥔 채 뒤에 남는다. 출력을 붙잡으면 끝나지 않으므로 받지 않는다
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'], timeout: 15_000, windowsHide: true })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(tr`복사 명령이 실패했습니다(${file}, ${code}).`))))
    child.stdin.on('error', () => undefined)
    child.stdin.end(text, 'utf8')
  })
}

export async function copyText(text: string): Promise<void> {
  let failed: unknown = null
  for (const [file, args] of copyCommands(process.platform)) {
    try {
      return await pipe(file, args, text)
    } catch (error) {
      if (!missing(error)) failed = error
    }
  }
  throw failed ?? new Error(tr`복사 도구가 없어 글을 복사하지 못했습니다. wl-clipboard나 xclip을 설치하거나, 화면의 글을 직접 골라 복사해 주세요.`)
}
