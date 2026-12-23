// 0.9.31 시스템 설정에 보이는 이 컴퓨터 이름(조직도). macOS는 「일반 > 정보」의 이름(scutil --get ComputerName)이고,
// Windows는 「시스템 > 정보」의 장치 이름이 호스트 이름과 같아 그것을 쓴다. 읽지 못하면 호스트 이름을 쓴다
import { execFile } from 'node:child_process'
import { hostname, release, version } from 'node:os'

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

/** 운영체제 이름과 버전(「불편한 점 보내기」가 이슈에 적음). 예: macOS 26.1, Windows 11 Pro (10.0.26200) */
export function systemName(): Promise<string> {
  if (process.platform !== 'darwin') return Promise.resolve(process.platform === 'win32' ? `${version()} (${release()})` : `${process.platform} ${release()}`)
  return new Promise((resolve) =>
    execFile('/usr/bin/sw_vers', ['-productVersion'], { timeout: 5_000 }, (error, stdout) => resolve(`macOS ${error ? '' : stdout}`.trim()))
  )
}
