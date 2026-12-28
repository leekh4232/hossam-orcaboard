// 0.9.40 총괄 팀장 봇이 터미널에서 부르는 조직 설정 명령. 자료 폴더의 bin/orcaboard-org가 이 파일을 실행한다.
// 여기서는 봇이나 파일을 바꾸지 않는다. 요청 파일을 두고 답을 기다릴 뿐이고, 확인과 쓰기는 플러그인(src/office/orgcontrol.ts)이 한다
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { say, setLang, tr } from '../panel/i18n.js'

/** 플러그인이 정한 언어(src/language.ts). 파일이 없으면 한국어 */
const chosen = await readFile(join(process.argv[2] ?? '', 'language'), 'utf8').catch(() => '')
setLang(chosen === 'en' ? 'en' : 'ko')

const WAIT_MS = 60_000
const HELP = tr`총괄 팀장 봇이 이 컴퓨터와 연결된 컴퓨터 봇의 조직 설정을 보고 바꾸는 명령

  orcaboard-org list
  orcaboard-org show <봇> [--soul]
  orcaboard-org preview <봇> [--role 팀원|없음] [--purpose <글> | --purpose-file <파일>] [--soul-file <파일>] [--model <모델>] [--effort <강도>]
  orcaboard-org apply <계획 번호>
  orcaboard-org result [요청 번호]

  <봇>은 이름, 이름의 일부, id 가운데 하나. 같은 이름이 여러 컴퓨터에 있으면 --computer <컴퓨터>를 붙임(이 컴퓨터는 「이 컴퓨터」)
  --model과 --effort의 default는 Orca 기본값으로 되돌림
  --role 없음은 봇 지침 구간(SOUL.md의 「사무실 지침 시작」~「끝」 표시)을 뺌. 총괄 팀장 역할은 이 명령으로 주거나 뺄 수 없음
  --soul-file은 지금 SOUL.md 전체를 고친 파일. 봇 지침 구간은 그대로 두어야 함
  preview는 아무것도 바꾸지 않고 계획 번호를 줌(10분 동안 유효, 한 번만 씀). apply가 그 계획대로 바꿈
  다른 컴퓨터 봇은 apply가 요청을 보내고, 결과는 1~2분 뒤 result로 봄
  모든 명령에 --json을 붙일 수 있음. 문제나 실패가 있으면 종료 코드 1`

const VALUE_FLAGS = ['--computer', '--role', '--purpose', '--purpose-file', '--soul-file', '--model', '--effort']
/** 명령마다 받는 인자 */
const ALLOWED = /** @type {Record<string, string[]>} */ ({
  list: [],
  show: ['--computer', '--soul'],
  preview: VALUE_FLAGS,
  apply: [],
  result: []
})
const STATES = /** @type {Record<string, string>} */ ({
  sent: tr`보냄, 결과 기다림`,
  done: tr`처리됨`,
  off: tr`받기 꺼짐`,
  expired: tr`받는 쪽이 늦게 읽어 처리하지 않음`,
  invalid: tr`형식이 맞지 않아 처리하지 않음`,
  timeout: tr`답이 없음`
})

/** @param {string[]} args */
function parse(args) {
  /** @type {Record<string, string | true>} */
  const flags = {}
  /** @type {string[]} */
  const words = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('--')) words.push(arg)
    else if (VALUE_FLAGS.includes(arg)) {
      if (i + 1 >= args.length) throw new Error(tr`${arg} 뒤에 값이 없습니다.`)
      flags[arg] = args[++i]
    } else flags[arg] = true
  }
  const [command = '', target, ...rest] = words
  if (!(command in ALLOWED)) throw new Error(tr`모르는 명령입니다: ${command}. --help로 쓰는 법을 봅니다.`)
  const wrong = Object.keys(flags).find((flag) => flag !== '--json' && !ALLOWED[command].includes(flag))
  if (wrong) throw new Error(tr`${command}이 받지 않는 인자입니다: ${wrong}`)
  if (rest.length > 0 || (command === 'list' && target)) throw new Error(tr`인자가 너무 많습니다. 띄어쓰기가 든 값은 따옴표로 묶어 주세요.`)
  if (!target && ['show', 'preview', 'apply'].includes(command)) throw new Error(command === 'apply' ? tr`preview가 준 계획 번호를 적어 주세요.` : tr`봇 이름이나 id를 적어 주세요.`)
  return { command, target, flags }
}

/** 메모장이나 PowerShell이 저장한 글(BOM, UTF-16)도 읽는다 @param {string} path */
function readText(path) {
  const data = readFileSync(path)
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(data)
  } catch {
    throw new Error(tr`UTF-8 글이 아니라 읽지 못했습니다: ${path}`)
  }
}

/** @param {ReturnType<typeof parse>} parsed */
function inputOf({ command, target, flags }) {
  if (command === 'apply') return { plan: target }
  if (command === 'result') return { id: target }
  const input = { bot: target, computer: flags['--computer'] }
  if (command !== 'preview') return { ...input, soul: flags['--soul'] === true }
  if (flags['--purpose'] !== undefined && flags['--purpose-file'] !== undefined) throw new Error(tr`--purpose와 --purpose-file은 하나만 씁니다.`)
  const role = flags['--role']
  const purpose = flags['--purpose-file'] === undefined ? flags['--purpose'] : readText(String(flags['--purpose-file']))
  return {
    ...input,
    set: {
      role: role === '없음' ? 'none' : role === 'member' ? '팀원' : (role ?? null),
      // 하는 일은 SOUL.md에서 한 줄이다
      purpose: purpose === undefined ? null : String(purpose).replace(/\s*\r?\n\s*/g, ' ').trim(),
      soul: flags['--soul-file'] === undefined ? null : readText(String(flags['--soul-file'])),
      model: flags['--model'] ?? null,
      effort: flags['--effort'] ?? null
    }
  }
}

/**
 * @param {string} dir
 * @param {string} command
 * @param {unknown} input
 * @returns {Promise<any>}
 */
async function ask(dir, command, input) {
  const id = randomBytes(8).toString('hex')
  const [draft, request, answer] = [`tmp-${id}`, `req-${id}.json`, `res-${id}.json`].map((name) => join(dir, name))
  const at = Date.now()
  await writeFile(draft, JSON.stringify({ version: 1, at, session: process.env.ORCA_AGENT_SESSION_ID, command, input }), { mode: 0o600 })
  await rename(draft, request)
  while (Date.now() - at < WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    const text = await readFile(answer, 'utf8').catch(() => null)
    if (text === null) continue
    await rm(answer, { force: true })
    try {
      return JSON.parse(text)
    } catch {
      return { ok: false, error: { message: tr`OrcaBoard의 답을 읽지 못했습니다. apply였다면 바뀌었는지 show로 확인해 주세요.` } }
    }
  }
  // 나중에 켜진 플러그인이 뒤늦게 실행하지 않게 지운다
  await rm(request, { force: true })
  return { ok: false, error: { message: tr`OrcaBoard가 60초 안에 답하지 않았습니다. Orca가 켜져 있고 플러그인이 켜져 있는지 봐 주세요. apply였다면 바뀌었는지 show로 확인해 주세요.` } }
}

const place = (/** @type {string | null} */ computer) => computer ?? tr`이 컴퓨터`

/** @param {any} bot */
const botLine = (bot) =>
  `${bot.name} · ${place(bot.computer)} · ${bot.role ? say(bot.role) : tr`역할 모름`} · ${bot.model ?? tr`기본 모델`} · ${bot.effort ?? tr`기본 강도`}${bot.purpose ? ` · ${bot.purpose}` : ''}${bot.note ? ` · ${bot.note}` : ''}\n  ${bot.id}`

/** @param {any[]} outcomes */
const outcomeLines = (outcomes) => outcomes.map((o) => `${o.ok ? tr`성공` : tr`실패`} · ${o.name} · ${o.message}`)

/** @param {any} request */
const requestLines = (request) => [
  `${request.id} · ${request.bot} · ${request.computer} · ${request.kind === 'read' ? tr`SOUL.md 보기` : tr`바꾸기`} · ${STATES[request.state]}`,
  ...outcomeLines(request.outcomes),
  ...(request.soul === null ? [] : ['', request.soul])
]

/** @param {any} request */
const sentLines = (request) => [...requestLines(request), tr`1~2분 뒤 결과 보기: orcaboard-org result ${request.id}`]

/**
 * @param {string} command
 * @param {any} result
 * @returns {string[]}
 */
function textOf(command, result) {
  if (command === 'list') return result.bots.map(botLine)
  if (command === 'show') return [botLine(result.bot), ...(result.soul === null ? [] : ['', result.soul]), ...(result.request ? sentLines(result.request) : [])]
  if (command === 'apply') return result.request ? sentLines(result.request) : outcomeLines(result.outcomes)
  if (command === 'result') return result.requests.length === 0 ? [tr`보낸 요청이 없습니다.`] : result.requests.flatMap(requestLines)
  return [
    `${result.bot.name} · ${place(result.bot.computer)}`,
    ...result.rows.map((/** @type {any} */ row) => `${row.item}: ${row.before || tr`(없음)`} → ${row.after || tr`(없음)`}`),
    ...result.diff.map((/** @type {{ op: string, text: string }} */ line) => `${line.op} ${line.text}`),
    ...result.notes.map((/** @type {string} */ note) => tr`참고: ${note}`),
    ...result.problems.map((/** @type {string} */ problem) => tr`문제: ${problem}`),
    result.plan ? tr`아직 바꾸지 않았습니다. 적용: orcaboard-org apply ${result.plan}` : tr`적용할 수 없습니다.`
  ]
}

const main = async () => {
  const [dataDir, ...args] = process.argv.slice(2)
  if (args.length === 0 || args.includes('--help')) return console.log(HELP)
  const json = args.includes('--json')
  try {
    const parsed = parse(args)
    const answer = await ask(join(dataDir, 'org-control'), parsed.command, inputOf(parsed))
    if (!answer.ok) throw new Error(answer.error.message)
    const { result } = answer
    console.log(json ? JSON.stringify({ ok: true, result }) : textOf(parsed.command, result).join('\n'))
    const asked = result.requests ?? []
    const outcomes = [...(result.outcomes ?? []), ...asked.flatMap((/** @type {any} */ one) => one.outcomes)]
    const bad = result.problems?.length > 0 || outcomes.some((/** @type {any} */ o) => !o.ok) || asked.some((/** @type {any} */ one) => !['sent', 'done'].includes(one.state))
    if (bad) process.exitCode = 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (json) console.log(JSON.stringify({ ok: false, error: { message } }))
    else console.error(message)
    process.exitCode = 1
  }
}
await main()
