import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { nodeFs } from './backupfs'
import { createFile, replaceFile } from './safewrite'
import { readSoul } from './soul'

const posix = process.platform !== 'win32'
const bytes = (text: string) => new TextEncoder().encode(text)
const modeOf = async (path: string) => (await stat(path)).mode & 0o777

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'orcaboard-write-'))
  try {
    await run(dir)
  } finally {
    await chmod(dir, 0o755)
    await rm(dir, { recursive: true })
  }
}

test('파일 바꾸기: 다 쓴 뒤에만 바뀌고, 도중에 실패하면 원래 내용이 남고 쓰다 만 파일은 없다', () =>
  withDir(async (dir) => {
    const path = join(dir, 'MEMORY.md')
    await writeFile(path, '원래 기억\n')
    // 디스크가 가득 찬 것처럼 쓰는 도중에 실패하는 내용
    await assert.rejects(replaceFile(path, { length: 3 } as unknown as Uint8Array))
    assert.equal(await readFile(path, 'utf8'), '원래 기억\n')
    assert.deepEqual(await readdir(dir), ['MEMORY.md'])
    await replaceFile(path, bytes('새 기억\n'))
    assert.equal(await readFile(path, 'utf8'), '새 기억\n')
    assert.deepEqual(await readdir(dir), ['MEMORY.md'])
  }))

test('새 파일 만들기: 이미 있으면 그대로 두고, 다 쓰지 못한 파일은 남기지 않는다', () =>
  withDir(async (dir) => {
    const path = join(dir, 'a.zip')
    await assert.rejects(createFile(path, { length: 3 } as unknown as Uint8Array))
    assert.deepEqual(await readdir(dir), [])
    await createFile(path, bytes('백업'))
    await assert.rejects(createFile(path, bytes('다른 것')), /EEXIST/)
    assert.equal(await readFile(path, 'utf8'), '백업')
  }))

test('파일 바꾸기: 권한을 지키고, 실행 권한을 돌려놓는다', () =>
  withDir(async (dir) => {
    if (!posix) return // 윈도우에는 유닉스 권한이 없고 링크를 만들 권한이 따로 필요함
    const path = join(dir, 'run.sh')
    await writeFile(path, 'old')
    await chmod(path, 0o750)
    await nodeFs.write(path, bytes('new'))
    assert.equal(await modeOf(path), 0o750)
    assert.equal(await nodeFs.executable(path), true)
    const made = join(dir, 'skills', 'x', 'made.sh')
    await nodeFs.write(made, bytes('#!/bin/sh\n'), true)
    assert.equal(await modeOf(made), 0o755)
    const plain = join(dir, 'plain.md')
    await nodeFs.write(plain, bytes('글'))
    assert.equal(await nodeFs.executable(plain), false)
  }))

test('파일 바꾸기: 심볼릭 링크는 링크로 남고 가리키는 파일만 바뀐다', () =>
  withDir(async (dir) => {
    if (!posix) return // 윈도우에는 유닉스 권한이 없고 링크를 만들 권한이 따로 필요함
    await mkdir(join(dir, 'shared'))
    const real = join(dir, 'shared', 'guides.json')
    const link = join(dir, 'guides.json')
    await writeFile(real, '{}')
    await symlink(real, link)
    await replaceFile(link, bytes('{"version":1}'))
    assert.ok((await lstat(link)).isSymbolicLink())
    assert.equal(await readFile(real, 'utf8'), '{"version":1}')
    await rm(real, { force: true })
    await assert.rejects(replaceFile(link, bytes('{}')), /심볼릭 링크/)
    assert.ok((await lstat(link)).isSymbolicLink())
  }))

test('SOUL.md 읽기: 없으면 빈 글, 읽지 못하거나 UTF-8이 아니면 빈 글로 보지 않고 던진다', () =>
  withDir(async (dir) => {
    assert.equal(await readSoul(join(dir, 'SOUL.md')), '')
    await mkdir(join(dir, 'folder'))
    await assert.rejects(readSoul(join(dir, 'folder')), /SOUL\.md를 읽지 못했습니다/)
    const path = join(dir, 'SOUL.md')
    await writeFile(path, '\uFEFF# 봇\n')
    assert.equal(await readSoul(path), '\uFEFF# 봇\n')
    // CP949 「가」, UTF-16
    for (const data of [[0xb0, 0xa1], [0xff, 0xfe, 0x00, 0xac]]) {
      await writeFile(path, new Uint8Array(data))
      await assert.rejects(readSoul(path), /UTF-8/)
    }
  }))
