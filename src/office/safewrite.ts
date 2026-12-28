// 파일 통째로 바꾸기. 같은 폴더의 임시 파일에 다 쓴 뒤 이름을 바꿔, 디스크가 가득 차거나 도중에 끊겨도 원래 파일이 남는다.
// 심볼릭 링크는 가리키는 파일만 바꾸고 링크로 두며, 있던 파일의 권한을 지킨다.
import { randomBytes } from 'node:crypto'
import { chmod, lstat, open, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tr } from '../../panel/i18n.js'

const codeOf = (error: unknown) => (error as { code?: string })?.code
const missing = (error: unknown) => {
  if (codeOf(error) === 'ENOENT') return null
  throw error
}

/** 윈도우에서 다른 앱이 파일을 잠깐 열고 있으면 바꾸지 못해 짧게 다시 해 본다 */
const RETRY_MS = [50, 150, 400, 1000]

async function swap(from: string, to: string): Promise<void> {
  for (const wait of RETRY_MS) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(codeOf(error) ?? '')) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return rename(from, to)
}

/** 새 파일을 만들어 씀. 이미 있으면 EEXIST. 다 쓰지 못하면 만든 파일을 지운다 */
export async function createFile(path: string, data: Uint8Array): Promise<void> {
  const file = await open(path, 'wx')
  let done = false
  try {
    await file.writeFile(data)
    await file.sync()
    done = true
  } finally {
    await file.close()
    if (!done) await rm(path, { force: true })
  }
}

/** 부모 폴더는 있어야 함. executable이면 실행 권한을 더한다(윈도우에는 없음) */
export async function replaceFile(path: string, data: Uint8Array, executable = false): Promise<void> {
  const target = await realpath(path).catch(missing)
  // 가리키는 곳이 없는 링크를 일반 파일로 바꾸지 않는다
  if (target === null && (await lstat(path).catch(missing))) throw new Error(tr`가리키는 파일이 없는 심볼릭 링크라 쓰지 않습니다.`)
  const real = target ?? path
  const mode = target === null ? null : (await stat(real)).mode & 0o777
  const draft = join(dirname(real), `.${basename(real)}.${randomBytes(6).toString('hex')}.tmp`)
  await createFile(draft, data)
  try {
    if (mode !== null || executable) await chmod(draft, (mode ?? 0o644) | (executable ? 0o111 : 0))
    await swap(draft, real)
  } catch (error) {
    await rm(draft, { force: true })
    throw error
  }
}
