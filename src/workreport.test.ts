import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { chmod, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { setLang } from '../panel/i18n.js'
import { workReportText } from './workreport'
import { placeWorkReport, WORK_REPORT_DIR } from './workreportfiles'

const from = fileURLToPath(new URL('../work-report', import.meta.url))
const windows = process.platform === 'win32'

/** 봇·워커·계정을 하나씩 답하는 가짜 orca. 연결된 컴퓨터 「far」는 답하지 않는다 */
const FAKE_ORCA = `#!/usr/bin/env node
const words = process.argv.slice(2).join(' ')
const now = Date.now()
const chat = (id, lastAsked, lastSaid, turn) => ({ id, title: null, lastAsked, lastSaid, self: false, lastTurn: { at: now - 3600000, ...turn } })
const answers = {
  'bot list': { bots: [{ id: 'b1', name: '개발 봇' }] },
  'environment list': { environments: [{ name: 'far' }] },
  'worktree ps': { worktrees: [{ workspaceKind: 'git', repo: 'example-app', bot: '개발 봇', status: 'working', displayName: 'w', agents: [{ paneKey: 'p1', orcaSessionId: 's9', state: 'working', taskTitle: '검색 <화면>', stateStartedAt: now - 60000 }] }] },
  'bot chats': { chats: [chat('c1', '로그인 시험', '접속 권한이 없어 막혔습니다', { state: 'settled', outcome: 'success' }), { ...chat('c2', '이 보고', '', { state: 'open' }), self: true }] },
  'account list': { claude: { accounts: [] }, rateLimits: { claude: { status: 'ok', updatedAt: now, session: { usedPercent: 85, windowMinutes: 300, resetsAt: now + 3600000 }, weekly: { usedPercent: 20 } } } }
}
const key = Object.keys(answers).find((one) => words.startsWith(one))
if (words.includes('--environment far') || !key) process.exit(1)
console.log(JSON.stringify({ ok: true, result: answers[key] }))
`

test('업무 보고: 고정 위치에 풀어 두고, 다른 파일은 그대로 두며, 풀어 둔 도구로 보고서가 만들어진다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orcaboard-report-'))
  try {
    const place = () => placeWorkReport({ from, dataDir: root, home: root })
    const dir = join(root, WORK_REPORT_DIR)
    const at = (name: string) => join(dir, name)
    const launcher = windows ? 'report.cmd' : 'report'
    const names = ['en.mjs', 'guide.en.md', 'guide.md', 'report.mjs', 'template.html']
    await place()
    assert.deepEqual((await readdir(dir)).sort(), [...names, launcher].sort())

    // 옛 판이거나 반쪽인 파일은 다시 쓰고, 사용자가 둔 파일은 그대로 둔다
    writeFileSync(at('guide.md'), '옛 문서')
    writeFileSync(at('my.html'), '내 보고서')
    await place()
    for (const name of names) assert.equal(readFileSync(at(name), 'utf8'), readFileSync(join(from, name), 'utf8'))
    assert.equal(readFileSync(at('my.html'), 'utf8'), '내 보고서')

    if (!windows) {
      const orca = join(root, 'orca')
      writeFileSync(orca, FAKE_ORCA)
      await chmod(orca, 0o755)
      const run = (...args: string[]) =>
        new Promise<string>((resolve) => execFile(at(launcher), args, { env: { ...process.env, ORCA_CLI_COMMAND: orca, TMPDIR: root, ORCA_CHAT_SCRATCH_DIR: root } }, (_error, stdout, stderr) => resolve(stdout + stderr)))
      const path = join(root, 'data.json')
      const collected = await run('collect', '-o', path)
      assert.match(collected, /끝나지 않은 일 1건, 끝난 것으로 나온 일 1건/, collected)
      const data = JSON.parse(readFileSync(path, 'utf8'))
      const login = data.jobs.find((job: { name: string }) => job.name === '로그인 시험')
      login.status = '막힘'
      writeFileSync(path, JSON.stringify(data))
      assert.match(await run('build', path), /까닭\(note\)이 비어 있어/)
      login.note = '접속 권한 me@example.com 대기'
      writeFileSync(path, JSON.stringify(data))
      const built = await run('build', path, '--chat')
      const file = /^보고서: (.+)$/m.exec(built)?.[1]
      assert.ok(file && /::orca-visual\{file="work-report-/.test(built), built)
      const html = readFileSync(file, 'utf8')
      for (const text of ['검색 &lt;화면&gt;', '접속 권한 (메일 주소) 대기', 'far의 워커: 읽지 못함', '<b>5시간</b>', '85% 사용', '<h2>example-app</h2>']) assert.ok(html.includes(text), text)
      assert.ok(!html.includes('이 보고<'))

      // 0.9.56 영어로 모은 자료는 영어 보고서가 된다. 봇이 적는 상태 이름도 영어다
      assert.match(await run('collect', '--lang', 'en', '-o', path), /unfinished 1, reported as done 1/)
      const english = JSON.parse(readFileSync(path, 'utf8'))
      Object.assign(english.jobs.find((job: { name: string }) => job.name === '로그인 시험'), { status: 'Blocked', note: 'No access' })
      writeFileSync(path, JSON.stringify(english))
      const report = readFileSync(/^Report: (.+)$/m.exec(await run('build', path))?.[1] ?? '', 'utf8')
      for (const text of ['<html lang="en">', 'content: "Owner: "', '<b>5-hour</b>', '85% used', 'Workers on far', 'Work report']) assert.ok(report.includes(text), text)

      // 링크를 따라가 다른 폴더에 쓰지 않는다
      const other = join(root, 'other')
      mkdirSync(join(root, 'elsewhere'))
      mkdirSync(other)
      symlinkSync(join(root, 'elsewhere'), join(other, WORK_REPORT_DIR))
      await assert.rejects(placeWorkReport({ from, dataDir: other, home: root }), /심볼릭 링크/)
      assert.deepEqual(await readdir(join(root, 'elsewhere')), [])
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('업무 보고 그래프: 타일·표·막대의 숫자가 자료와 맞고, 모르는 값은 막대를 그리지 않는다', async () => {
  if (windows) return
  const root = mkdtempSync(join(tmpdir(), 'orcaboard-charts-'))
  try {
    await placeWorkReport({ from, dataDir: root, home: root })
    const [orca, answers, path] = ['orca', 'answers.json', 'data.json'].map((name) => join(root, name))
    writeFileSync(orca, `#!/usr/bin/env node
const words = process.argv.slice(2).join(' ')
const answers = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(answers)}, 'utf8'))
console.log(JSON.stringify({ result: answers[Object.keys(answers).find((one) => words.startsWith(one))] }))
`)
    await chmod(orca, 0o755)
    const run = (...args: string[]) =>
      new Promise<string>((resolve) => execFile(join(root, WORK_REPORT_DIR, 'report'), args, { env: { ...process.env, ORCA_CLI_COMMAND: orca, TMPDIR: root } }, (_error, stdout, stderr) => resolve(stdout + stderr)))
    const build = async (data: object) => {
      writeFileSync(path, JSON.stringify({ at: '2026-01-05 14:20', now, showDone: false, risks: [], decisions: [], missing: [], ...data }))
      const built = await run('build', path)
      return readFileSync(/^보고서: (.+)$/m.exec(built)?.[1] ?? assert.fail(built), 'utf8')
    }
    const now = new Date(2026, 0, 5, 14, 20).getTime()
    const ago = (minutes: number) => now - minutes * 60_000
    const later = Date.now() + 3_600_000

    // 차례 도중에 답을 기다리는 채팅은 차례의 시작이 아니라 기다리기 시작한 때부터 잰다
    const waitingSince = Date.now() - 300_000
    writeFileSync(answers, JSON.stringify({
      'bot list': { bots: [{ id: 'b1', name: '가' }] },
      'environment list': { environments: [] },
      'worktree ps': { worktrees: [{ agents: [{ orcaSessionId: 'c1', state: 'waiting', stateStartedAt: waitingSince }] }] },
      'bot chats': { chats: [{ id: 'c1', lastAsked: '일', lastTurn: { state: 'open', at: waitingSince - 3_600_000 } }] },
      'account list': {
        claude: { activeAccountId: 'a1', accounts: [{ id: 'a1', email: 'one@example.com' }, { id: 'a2', email: 'two@example.com' }, { id: 'a3', email: 'three@example.com' }] },
        rateLimits: {
          claude: { status: 'ok', session: null, weekly: { usedPercent: 62.4, resetsAt: later }, monthly: { usedPercent: null } },
          inactiveClaudeAccounts: [
            { accountId: 'a2', rateLimits: { status: 'error', weekly: { usedPercent: 0 } } },
            { accountId: 'a3', rateLimits: { status: 'ok', weekly: { usedPercent: 0, resetsAt: later }, session: { usedPercent: 97, resetsAt: 1 } } }
          ]
        }
      }
    }))
    await run('collect', '-o', path)
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).jobs[0].since, waitingSince)

    const jobs = [
      { name: '접속 <b>', owner: '나', repo: 'app', status: '막힘', note: '권한', since: ago(35) },
      { name: '초안', owner: '가', repo: 'app', status: '답 기다림', note: '범위', since: ago(3 * 1440) },
      { name: '화면', owner: '가', repo: 'app', status: '돌고 있음', since: ago(5) },
      { name: '직접 더한 일', owner: '가', repo: 'app', status: '돌고 있음' },
      { name: '오늘 것', owner: '나', repo: 'app', status: '끝남', since: ago(60) },
      { name: '어제 것', owner: '다', repo: 'app', status: '끝남', since: ago(20 * 60) }
    ]
    const html = await build({ jobs })
    const part = (name: string, of = html) => new RegExp(`<section class="card ${name}"[^]*?</section>`).exec(of)?.[0] ?? ''
    const rows = (text: string) => [...text.matchAll(/<li class="row[^]*?<\/li>/g)].map(([row]) => ({ text: row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), width: /class="bar"[^>]*width: ([\d.]+)%/.exec(row)?.[1], grow: [...row.matchAll(/flex-grow: (\d+)/g)].map(([, n]) => n).join() }))
    const tiles = [...html.matchAll(/<div class="value">(\d+)</g)].map(([, n]) => Number(n))
    assert.deepEqual(tiles, [2, 1, 0, 1])
    assert.deepEqual(rows(part('bots')), [
      { text: '가 모두 3건 막힘 0 답 기다림 1 돌고 있음 2 오늘 끝남 0', width: '100.00', grow: '1,2' },
      { text: '나 모두 2건 막힘 1 답 기다림 0 돌고 있음 0 오늘 끝남 1', width: '66.67', grow: '1,1' }
    ])
    // 눈금은 0·10분·1시간·6시간·1일·7일. 5분은 첫 칸의 절반, 35분은 둘째 칸의 절반, 3일은 마지막 칸의 1/3
    assert.deepEqual([...part('times').matchAll(/<span style="left: ([\d.]+)%">([^<]+)/g)].map(([, left, label]) => `${left} ${label}`), ['0.00 0', '20.00 10분', '40.00 1시간', '60.00 6시간', '80.00 1일', '100.00 7일'])
    assert.deepEqual(rows(part('times')).map(({ text, width }) => [text, width]), [
      ['접속 &lt;b&gt; 나 막힘 35분', '30.00'],
      ['초안 가 답 기다림 3일 0시간', '86.67'],
      ['화면 가 돌고 있음 5분', '10.00'],
      ['직접 더한 일 가 돌고 있음 (시각 확인 필요)', undefined]
    ])
    assert.equal([...html.matchAll(/<tr class=/g)].length, 4)
    // 읽지 못한 한도와 계정, 초기화 시각이 지난 값은 막대가 없다. 진짜 0%는 0%로 적는다
    assert.deepEqual(rows(part('limits')).map(({ text, width }) => [text, width]), [
      ['주간 주의 62% 사용', '62.40'],
      ['월간 집계 불가', undefined],
      ['사용률 집계 불가', undefined],
      ['주간 정상 0% 사용', '0.00'],
      ['세션 갱신 대기', undefined]
    ])
    for (const title of ['Claude · 현재 계정', 'Claude · 다른 계정 1', 'Claude · 다른 계정 2']) assert.ok(html.includes(title), title)
    assert.ok(!/example\.com|<script|https?:|NaN|undefined|Infinity/.test(html))

    // --today의 표에는 타일과 같은 수의 끝난 일이 나오고, 끝난 뒤의 시간이라고 적는다
    const today = await build({ jobs, showDone: true })
    assert.ok(rows(part('times', today)).some(({ text }) => text === '오늘 것 나 끝남 끝난 뒤 1시간 0분') && !today.includes('어제 것'))
    // 30일이 넘으면 마지막 눈금이 늘어나고, 일이 없으면 그래프를 그리지 않는다
    const long = await build({ jobs: [{ ...jobs[2], since: ago(44.5 * 1440) }] })
    assert.ok(part('times', long).includes('>45일<') && Number(rows(part('times', long))[0].width) < 100)
    const none = await build({ jobs: [] })
    assert.ok(!part('bots', none) && !part('times', none) && none.includes('지금 남아 있는 일 0건'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('업무 보고 요청 글: 봇의 컴퓨터에서 통하는 경로를 적고, 아무것도 내려받게 하지 않으며, 한 컴퓨터에만 맞는 것은 적지 않는다', () => {
  const ask = { botId: 'b1', all: false, here: '내 컴퓨터', away: false }
  const text = workReportText(ask)
  assert.ok(text.includes('~/.orca/hossam-orcaboard/work-report/guide.md'))
  assert.ok(text.includes('%USERPROFILE%\\.orca\\hossam-orcaboard\\work-report\\guide.md'))
  // 이슈 #6 내장본이 없는 컴퓨터의 봇은 읽기만 하는 명령으로 모아 글로 알린다
  for (const part of ['내려받거나 다른 것으로 대신하지 말고', 'orca bot work list, orca worktree ps, orca bot chats', 'OrcaBoard를 설치하거나']) assert.ok(text.includes(part), part)
  assert.ok(text.includes('--bot b1') && text.includes('바로 --open으로 Orca 브라우저 탭에'))
  const far = workReportText({ ...ask, all: true, away: true })
  assert.ok(!far.includes('--bot b1') && far.includes('다른 컴퓨터일 때'))
  assert.ok(text.startsWith('[작업보드 · 사용자 직접 지시]'))
  // 총괄 팀장이 아닌 봇이 받아도 맞는 글
  assert.ok(!text.includes('총괄 팀장') && !far.includes('총괄 팀장'))
  setLang('en')
  const english = workReportText(ask)
  setLang('ko')
  assert.ok(english.includes('work-report/guide.en.md') && !english.includes('guide.md') && english.includes('--bot b1'), english)
  assert.ok(english.includes("Don't download") && english.includes('orca bot work list, orca worktree ps and orca bot chats'), english)
  for (const one of [text, far, english, ...['guide.md', 'guide.en.md'].map((name) => readFileSync(join(from, name), 'utf8'))]) assert.ok(!/https?:/.test(one), one)
  for (const one of [text, far]) assert.ok(!/Mac Studio|9909|\/Users\/|\.claude/.test(one), one)
})
