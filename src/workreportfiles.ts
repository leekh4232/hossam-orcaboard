// 0.9.54 업무 보고 문서와 도구(플러그인의 work-report/)를 봇이 늘 읽을 수 있는 ~/.orca/hossam-orcaboard/work-report/에 둔다.
// 플러그인은 판마다 다른 폴더에 설치되어 봇이 그 경로를 알 수 없다. 켤 때마다 지금 판의 내용과 견줘 다른 파일만 바꾼다
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nodeCommand } from './cli'
import { cmdLauncher, shLauncher } from './office/orginbox'
import { replaceFile } from './office/safewrite'
import { tr } from '../panel/i18n.js'

/** 저장소와 자료 폴더에서 같은 이름을 쓴다 */
export const WORK_REPORT_DIR = 'work-report'

/** from은 플러그인에 든 폴더. 그 폴더의 다른 파일은 건드리지 않는다 */
export async function placeWorkReport({ from, dataDir, home }: { from: string; dataDir: string; home: string }): Promise<void> {
  const dir = join(dataDir, WORK_REPORT_DIR)
  const windows = process.platform === 'win32'
  const target = { file: nodeCommand(), script: join(dir, 'report.mjs'), home }
  const launcher = windows ? 'report.cmd' : 'report'
  const texts = new Map([[launcher, windows ? cmdLauncher(target) : shLauncher(target)]])
  // 봇이 먼저 읽는 guide(영어는 guide.en.md)를 맨 뒤에 둔다. 처음 두다가 끊기면 봇은 내장본이 없는 것으로 본다
  for (const name of ['template.html', 'en.mjs', 'report.mjs', 'guide.en.md', 'guide.md']) texts.set(name, await readFile(join(from, name), 'utf8'))

  await mkdir(dir, { recursive: true })
  // 링크를 따라가 다른 곳(사용자의 스킬 폴더 등)의 파일을 바꾸지 않는다
  for (const path of [dir, ...[...texts.keys()].map((name) => join(dir, name))]) {
    const info = await lstat(path).catch(() => null)
    if (info?.isSymbolicLink()) throw new Error(tr`심볼릭 링크라 쓰지 않습니다: ${path}`)
  }
  for (const [name, text] of texts) {
    const path = join(dir, name)
    if ((await readFile(path, 'utf8').catch(() => null)) !== text) await replaceFile(path, new TextEncoder().encode(text), name === launcher)
  }
}
