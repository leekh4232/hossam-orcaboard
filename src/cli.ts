// Orca 명령 실행. 플러그인 host API에는 봇 항목을 읽는 기능이 없어 CLI의 --json 출력을 읽는다.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type RunOrca = (args: string[], signal?: AbortSignal) => Promise<unknown>

// worker는 Orca 안의 Node로 돌아가므로, 실행 파일에서 위로 올라가며 같은 앱의 CLI를 찾는다.
// 윈도우의 orca.cmd는 execFile로 실행할 수 없어서(EINVAL) CLI 스크립트를 직접 실행한다.
export function findCli(): string | null {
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
