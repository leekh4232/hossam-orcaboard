import { chmod, mkdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { nodeFs } from './backupfs'

test('복구 지점 폴더는 이미 있어도 본인만 열 수 있게 함', async () => {
  const base = join(tmpdir(), `orcaboard-lock-${process.pid}-${Date.now()}`)
  const dir = join(base, 'restore-points')
  await mkdir(dir, { recursive: true })
  if (process.platform !== 'win32') await chmod(dir, 0o755)
  await nodeFs.lock(dir)
  const info = (await stat(dir)) as unknown as { isDirectory(): boolean; mode: number }
  assert.ok(info.isDirectory())
  await rm(base, { recursive: true })
  // 윈도우에는 유닉스 권한이 없음
  if (process.platform !== 'win32') assert.equal(info.mode & 0o777, 0o700)
})
