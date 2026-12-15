// 클립보드에 글을 넣는다. 글은 표준 입력으로 넘겨 셸과 인자를 거치지 않는다(orcaboard와 같은 방식).
import { execFile } from 'node:child_process'

export function copyCommand(platform: string): [file: string, args: string[]] {
  if (platform === 'darwin') return ['/usr/bin/pbcopy', []]
  if (platform === 'win32') {
    // clip.exe는 한글이 깨져 PowerShell이 UTF-8로 읽게 한다.
    const root = process.env.SystemRoot ?? 'C:\\Windows'
    const script = '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'
    return [`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', script]]
  }
  throw new Error('이 운영체제에서는 글을 복사할 수 없습니다. 패널의 글을 직접 골라 복사해 주세요.')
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
