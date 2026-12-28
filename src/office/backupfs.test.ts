import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { collectBot, nodeFs, readBundle } from './backupfs'

async function inTemp(work: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'orcaboard-bundle-'))
  try {
    await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('링크인 SOUL.md와 스킬 폴더는 백업에서 빠졌다고 적음', async () => {
  if (process.platform === 'win32') return // 링크를 만들려면 관리자 권한이 필요하다
  await inTemp(async (dir) => {
    mkdirSync(join(dir, 'home'))
    mkdirSync(join(dir, 'shared'))
    writeFileSync(join(dir, 'shared', 'soul.md'), '공용\n')
    writeFileSync(join(dir, 'home', 'MEMORY.md'), '기억\n')
    symlinkSync(join(dir, 'shared', 'soul.md'), join(dir, 'home', 'SOUL.md'))
    symlinkSync(join(dir, 'shared'), join(dir, 'home', 'skills'))
    const got = await collectBot(nodeFs, join(dir, 'home'))
    assert.deepEqual([...got.files.keys()], ['MEMORY.md'])
    assert.deepEqual(got.skipped, ['SOUL.md (심볼릭 링크)', 'skills (심볼릭 링크)'])
  })
})

test('깨진 백업은 어느 파일이 깨졌는지 한국어로 알림', async () => {
  await inTemp(async (dir) => {
    const read = async (text: string) => {
      writeFileSync(join(dir, 'manifest.json'), text)
      return readBundle(nodeFs, dir).then(() => '', (error: Error) => error.message)
    }
    assert.match(await read('{ "format": '), /manifest\.json이 깨져 읽지 못했습니다/)
    assert.match(await read('null'), /OrcaBoard 백업이 아닙니다/)
  })
})
