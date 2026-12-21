// 0.9.31 시스템 설정에 보이는 이 컴퓨터 이름(조직도). macOS는 「일반 > 정보」의 이름(scutil --get ComputerName)이고,
// Windows는 「시스템 > 정보」의 장치 이름이 호스트 이름과 같아 그것을 쓴다. 읽지 못하면 호스트 이름을 쓴다
import { execFile } from 'node:child_process'
import { hostname } from 'node:os'

const fallback = () => hostname().replace(/\.local$/i, '')

let cached: Promise<string> | null = null

/** 이름은 Orca를 켜 있는 동안 한 번만 읽는다 */
export function systemComputerName(): Promise<string> {
  cached ??=
    process.platform === 'darwin'
      ? new Promise((resolve) =>
          execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 5_000 }, (error, stdout) => resolve((!error && stdout.trim()) || fallback()))
        )
      : Promise.resolve(fallback())
  return cached
}
