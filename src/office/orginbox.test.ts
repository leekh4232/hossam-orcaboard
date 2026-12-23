import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { answerRequests, cmdLauncher, shLauncher } from './orginbox'

test('0.9.40 명령 요청: 한 번만 처리해 답을 두고, 오래되었거나 깨진 요청은 실행하지 않음', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orcaboard-org-'))
  try {
    const now = Date.now()
    const put = (id: string, text: string) => writeFileSync(join(dir, `req-${id}.json`), text)
    const request = (more: object) => JSON.stringify({ version: 1, at: now, session: 'chat', command: 'list', input: { a: 1 }, ...more })
    put('0000000000000001', request({}))
    put('0000000000000002', request({ command: 'bad' }))
    put('0000000000000003', request({ at: now - 3 * 60_000 }))
    put('0000000000000004', '{')
    const seen: unknown[] = []
    const handle = async (...args: unknown[]) => {
      seen.push(args)
      if (args[1] === 'bad') throw new Error('모르는 명령입니다.')
      return { bots: [] }
    }
    await answerRequests(dir, handle, now)
    await answerRequests(dir, handle, now)
    assert.equal(seen.length, 2)
    assert.ok(seen.some((args) => JSON.stringify(args) === JSON.stringify(['chat', 'list', { a: 1 }])))
    assert.deepEqual((await readdir(dir)).sort(), ['res-0000000000000001.json', 'res-0000000000000002.json'])
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'res-0000000000000001.json'), 'utf8')), { ok: true, result: { bots: [] } })
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'res-0000000000000002.json'), 'utf8')), { ok: false, error: { message: '모르는 명령입니다.' } })
    await answerRequests(dir, handle, now + 11 * 60_000)
    assert.deepEqual(await readdir(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('0.9.40 명령 실행 파일: 따옴표와 %를 막고, Windows에서는 홈 경로를 환경 변수로 적음', () => {
  const sh = shLauncher({ file: "/Apps/It's/Orca", script: '/p/orgctl.mjs', dataDir: '/home/me/data', home: '/home/me' })
  assert.ok(sh.includes(`exec '/Apps/It'\\''s/Orca' '/p/orgctl.mjs' '/home/me/data' "$@"`), sh)
  const cmd = cmdLauncher({ file: 'C:\\Users\\홍길동\\AppData\\Orca.exe', script: 'D:\\100%\\orgctl.mjs', dataDir: 'c:\\users\\홍길동\\.orca', home: 'C:\\Users\\홍길동' })
  assert.ok(cmd.includes('"%USERPROFILE%\\AppData\\Orca.exe" "D:\\100%%\\orgctl.mjs" "%USERPROFILE%\\.orca" %*'), cmd)
})
