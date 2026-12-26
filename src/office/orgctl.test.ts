// 총괄 팀장의 조직 설정 명령을 진짜 프로세스로 실행해 본다
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { startOrgCommands } from './orginbox'

const windows = process.platform === 'win32'
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 자료 폴더에서 명령을 받기 시작하고, 받은 입력과 남긴 기록을 돌려준다 */
async function withCommands(work: (dataDir: string, inputs: Record<string, any>[], log: string[]) => Promise<void>) {
  const dataDir = mkdtempSync(join(tmpdir(), 'orcaboard-ctl-'))
  const inputs: Record<string, any>[] = []
  const log: string[] = []
  const handle = async (_session: unknown, _name: unknown, input: Record<string, unknown>) => {
    inputs.push(input)
    return { bots: [], bot: { name: '봇', computer: null }, rows: [], diff: [], notes: [], problems: [], plan: 'p1' }
  }
  const stop = await startOrgCommands({ dataDir, handle, active: () => true, log: (line) => void log.push(line), pollMs: 100 })
  try {
    await work(dataDir, inputs, log)
  } finally {
    stop()
    rmSync(dataDir, { recursive: true, force: true })
  }
}

/** 판에 든 스크립트를 바로 실행한다 */
const orgctl = (dataDir: string, ...args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(process.execPath, [fileURLToPath(new URL('../orgctl.mjs', import.meta.url)), dataDir, ...args], {}, (_error, stdout, stderr) => resolve(stdout + stderr))
  )

test('조직 설정 명령: BOM이 있거나 UTF-16으로 저장한 파일도 글자 그대로 넘기고, 다른 인코딩은 까닭을 알림', async () => {
  await withCommands(async (dataDir, inputs) => {
    const file = join(dataDir, 'purpose.txt')
    const preview = () => orgctl(dataDir, 'preview', '봇', '--purpose-file', file)
    writeFileSync(file, '\uFEFF교재 만들기\r\n')
    await preview()
    writeFileSync(file, Buffer.from('\uFEFF교재 만들기\r\n', 'utf16le'))
    await preview()
    assert.deepEqual(inputs.map((input) => input.set.purpose), ['교재 만들기', '교재 만들기'])
    writeFileSync(file, new Uint8Array([0xb1, 0xb3, 0xc0, 0xe7]))
    assert.match(await preview(), /UTF-8 글이 아니라 읽지 못했습니다/)
    assert.equal(inputs.length, 2)
  })
})

test('조직 설정 명령: 켜 둔 동안 폴더가 지워져도 다시 만들어 받는다', async () => {
  await withCommands(async (dataDir, inputs, log) => {
    await wait(300)
    rmSync(join(dataDir, 'org-control'), { recursive: true })
    await wait(300)
    await orgctl(dataDir, 'list')
    assert.equal(inputs.length, 1)
    assert.deepEqual(log, [])
  })
})

test('조직 설정 명령: 폴더를 만들 수 없으면 같은 오류를 한 번만 적는다', async () => {
  await withCommands(async (dataDir, _inputs, log) => {
    await wait(300)
    rmSync(join(dataDir, 'org-control'), { recursive: true })
    writeFileSync(join(dataDir, 'org-control'), '')
    await wait(600)
    assert.equal(log.length, 1)
  })
})

test('조직 설정 명령: 실행 파일로 불러도 %·&·빈칸이 든 값이 그대로 간다', async () => {
  await withCommands(async (dataDir, inputs) => {
    await wait(300)
    const text = '50% & 끝 | 100%'
    const file = join(dataDir, 'bin', windows ? 'orcaboard-org.cmd' : 'orcaboard-org')
    await new Promise<void>((resolve) => {
      if (windows) execFile('cmd.exe', ['/d', '/s', '/c', `""${file}" preview bot --purpose "${text}""`], { windowsVerbatimArguments: true }, () => resolve())
      else execFile(file, ['preview', 'bot', '--purpose', text], {}, () => resolve())
    })
    assert.equal(inputs[0]?.set.purpose, text)
  })
})
