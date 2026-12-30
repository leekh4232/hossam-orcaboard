// 업무 보고 자료를 모으고(collect) 대시보드 HTML을 만들어(build) 보여 준다(show). 쓰는 법은 옆의 guide.md(영어는 guide.en.md)에 있다.
// - OrcaBoard가 이 폴더에 둔 실행 파일(report, 윈도우는 report.cmd)이 Orca에 든 Node로 돌린다. 따로 설치할 것이 없고, node report.mjs로도 돈다
// - orca 명령은 읽기와 --open의 탭 열기(tab create)만 쓴다. 파일은 data.json과 임시 폴더의 보고서만 만든다
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [command, ...args] = process.argv.slice(2)
/** 언어. collect는 --lang en, build와 show는 받은 파일에 적힌 것을 따른다. 영어 글은 en.mjs에 있고, 없으면 한국어가 나온다 */
const english =
  command === 'build' || command === 'show'
    ? args.some((path) => existsSync(path) && /"lang":\s*"en"|<html lang="en"/.test(readFileSync(path, 'utf8')))
    : args[args.indexOf('--lang') + 1] === 'en' && args.includes('--lang')
const EN = english ? (await import('./en.mjs')).EN : {}
/** panel/i18n.js의 tr과 같다. 이 파일은 플러그인 밖에서도 혼자 돌아야 해 따로 둔다 */
const tr = (strings, ...values) => {
  const text = EN[strings.reduce((key, part, at) => `${key}{${at - 1}}${part}`)]
  return text === undefined ? strings.reduce((all, part, at) => `${all}${values[at - 1]}${part}`) : text.replace(/\{(\d+)\}/g, (_all, at) => values[at])
}

const HELP = tr`업무 보고 자료를 모으고 보고서를 만드는 명령

  report collect -o <data.json> [--bot <이름이나 id> ...] [--today] [--lang en]
  report build <data.json> [--open] [--chat]
  report show <보고서.html> [--open] [--chat]

  collect  봇의 채팅과 워커에서 일을 모음. --bot은 그 봇의 일만, --today는 오늘 끝난 일도 표에 넣음
  --lang   en이면 영어로 모음. build와 show는 모은 자료의 언어를 따름
  build    data.json으로 보고서를 만들고 파일 위치를 출력함. 막힘·답 기다림인데 note가 비었으면 만들지 않음
  show     만든 보고서를 다시 보임
  --open   지금 보는 작업 공간에 Orca 브라우저 탭으로 엶. 열지 못하면 이 컴퓨터의 시스템 브라우저로 띄움
  --chat   이 Orca 대화 안에 보이게 두고, 답에 적을 줄을 출력함`

const TEMPLATE = fileURLToPath(new URL('template.html', import.meta.url))
const TIMEOUT_MS = 20_000
const DAY_MS = 86_400_000

const [RUNNING, BLOCKED, WAITING, DONE] = [tr`돌고 있음`, tr`막힘`, tr`답 기다림`, tr`끝남`]
const STATES = { working: RUNNING, blocked: BLOCKED, permission: BLOCKED, waiting: WAITING, done: DONE }
/** 표와 그래프에 놓는 순서이기도 하다. d는 빗금이라 돌고 있음과 끝남이 색 없이도 갈린다 */
const COLORS = { [BLOCKED]: 'r', [WAITING]: 'y', [RUNNING]: 'g', [DONE]: 'g d' }
const NOT_FAILED = [undefined, null, 'success', 'completed', 'interrupted', 'cancelled', 'stopped']
const NO_REPO = tr`프로젝트 없음`
const UNKNOWN = tr`확인 필요`

const pad = (n) => String(n).padStart(2, '0')
const day = (d) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const stamp = (d) => `${day(d)} ${clock(d)}`
const line = (j) => `- ${j.status} · ${j.owner} · ${j.name}`
const needsNote = (jobs) => jobs.filter((j) => [BLOCKED, WAITING].includes(j.status) && !String(j.note ?? '').trim())

// ---- orca 읽기

/** 윈도우의 orca는 .cmd라 cmd.exe로 부른다. cmd가 풀어 버리는 글자가 든 값은 넘기지 않는다 */
function commandOf(words) {
  if (process.platform !== 'win32') return [words[0], words.slice(1), {}]
  if (words.some((word) => /["%]/.test(word))) throw new Error(tr`명령에 넣을 수 없는 이름`)
  return ['cmd.exe', ['/d', '/s', '/c', `"${words.map((word) => `"${word}"`).join(' ')}"`], { windowsVerbatimArguments: true }]
}

/** 실패해도 던지지 않고 까닭(why)을 준다. 한 컴퓨터를 읽지 못해도 나머지로 보고서를 만든다 */
async function orca(args, server) {
  try {
    const words = [process.env.ORCA_CLI_COMMAND || 'orca', ...args, ...(server ? ['--environment', server] : []), '--json']
    const [file, rest, options] = commandOf(words)
    const { error, stdout } = await new Promise((done) =>
      execFile(file, rest, { ...options, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) => done({ error, stdout }))
    )
    if (error?.killed) return { why: tr`${TIMEOUT_MS / 1000}초 안에 답이 없음` }
    if (error?.code === 'ENOENT') return { why: tr`orca 명령을 찾지 못함` }
    const { result } = JSON.parse(stdout)
    return result ? { result } : { why: tr`읽지 못함` }
  } catch {
    return { why: tr`읽지 못함` }
  }
}

// ---- 모으기

/** 보고서에 넣을 글. 메일 주소·홈 폴더 경로·대화 id를 지운다 */
function clean(text, limit = Infinity) {
  let out = String(text ?? '').replace(/\s+/g, ' ').trim()
  // 봇 사이의 메일은 머리글을 떼고 제목부터, OrcaBoard의 답글은 머리말을 떼고 쓴다
  if (/^(────|\[Orca:)/.test(out) && out.includes('Subject:')) out = out.slice(out.indexOf('Subject:') + 8)
  out = out
    .replace(/^\s*\[(항목 #\d+|워커 「[^」]*」|Continuing item #\d+|Continuing worker “[^”]*”)[^\]]*\]\s*/, '')
    .replace(/orca_session\S*/gi, '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, tr`(메일 주소)`)
    .replaceAll(homedir(), '~')
    .replace(/(\/Users|\/home|[A-Za-z]:\\Users)[\\/][^\\/\s]+/g, '~')
    .trim()
  return out.length <= limit ? out : `${out.slice(0, limit - 1)}…`
}

function elapsed(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  const [days, hours] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60)]
  if (days) return tr`${days}일 ${hours}시간`
  return hours ? tr`${hours}시간 ${minutes % 60}분` : tr`${minutes}분`
}

/** since는 지금 상태가 시작된 때다. 끝난 일에서는 끝난 시각이다 */
function job({ name, owner, repo, status, since, asked, said, worker }) {
  return { name: clean(name, 60) || tr`이름 없는 일`, owner, repo, status, note: '', asked: clean(asked, 200), said: clean(said, 200), since, worker }
}

function chatJobs(bot, chats, agents, now) {
  const jobs = []
  for (const chat of chats) {
    const turn = chat.lastTurn
    // 이 보고를 만드는 대화는 뺀다
    if (!turn || chat.self) continue
    const open = turn.state === 'open'
    if (!open && now - turn.at > DAY_MS) continue
    const agent = agents.get(chat.id)
    const live = STATES[agent?.state]
    const ended = NOT_FAILED.includes(turn.outcome) ? DONE : BLOCKED
    const status = !open ? ended : !live || live === DONE ? RUNNING : live
    // turn.at은 차례가 시작된 때라, 차례 도중에 멈춘 일은 멈춘 때를 쓴다
    const since = open && status !== RUNNING ? (agent.stateStartedAt ?? turn.at) : turn.at
    jobs.push(job({ name: chat.lastAsked || chat.title, owner: bot, repo: NO_REPO, status, since, asked: chat.lastAsked, said: chat.lastSaid, worker: false }))
  }
  return jobs
}

function workerJobs(worktrees, chatOwner) {
  const panes = new Map(worktrees.flatMap((w) => w.agents.map((a) => [a.paneKey, a])))
  /** 맡긴 쪽을 따라 올라가 봇을 찾는다 */
  const ownerOf = (agent) => {
    const seen = new Set()
    while (agent && !seen.has(agent.paneKey)) {
      seen.add(agent.paneKey)
      const parent = agent.parentPaneKey ?? ''
      const owner = chatOwner.get(/structured-agent-session-([0-9a-f-]{36})/.exec(parent)?.[1])
      if (owner) return owner
      agent = panes.get(parent)
    }
    return null
  }
  const jobs = []
  for (const w of worktrees) {
    const repo = w.workspaceKind === 'git' ? w.repo : NO_REPO
    for (const a of w.agents) {
      if (chatOwner.has(a.orcaSessionId)) continue
      jobs.push(job({ name: a.taskTitle || a.conversationName || a.prompt, owner: ownerOf(a) ?? w.bot ?? UNKNOWN, repo, status: STATES[a.state] ?? RUNNING, since: a.stateStartedAt, asked: a.prompt, said: a.lastAssistantMessage, worker: true }))
    }
    if (!w.agents.length && ['working', 'permission'].includes(w.status)) {
      jobs.push(job({ name: w.displayName, owner: w.bot ?? UNKNOWN, repo, status: STATES[w.status], worker: true }))
    }
  }
  return jobs
}

async function collect({ output, only, today }) {
  if (!output) throw new Error(tr`-o 뒤에 자료를 둘 파일을 적어 주세요.`)
  const now = Date.now()
  const [listed, environments] = await Promise.all([orca(['bot', 'list']), only.length ? null : orca(['environment', 'list'])])
  if (!listed.result) throw new Error(tr`봇 목록: ${listed.why}`)
  let bots = listed.result.bots.map(({ id, name, server }) => ({ id, name, server: server?.on ?? null, computer: server?.name ?? tr`이 컴퓨터` }))
  if (only.length) {
    bots = bots.filter((bot) => only.some((word) => bot.id === word || bot.name.includes(word)))
    if (!bots.length) throw new Error(tr`그런 봇이 없습니다: ${only.join(', ')}`)
  }
  // 고른 봇이 있으면 그 봇이 있는 컴퓨터만 읽는다
  const places = new Map(bots.map((bot) => [bot.server, bot.computer]))
  const missing = []
  if (!only.length) {
    places.set(null, tr`이 컴퓨터`)
    for (const { name } of environments.result?.environments ?? []) if (![...places.values()].includes(name)) places.set(name, name)
    if (!environments.result) missing.push(tr`연결된 컴퓨터 목록: ${environments.why}`)
  }
  const [trees, chats] = await Promise.all([
    Promise.all([...places].map(async ([server, computer]) => ({ computer, ...(await orca(['worktree', 'ps', '--since', '1d', '--limit', '500'], server)) }))),
    Promise.all(bots.map(async (bot) => ({ bot, ...(await orca(['bot', 'chats', '--bot', bot.id], bot.server)) })))
  ])
  for (const { computer, result, why } of trees) {
    if (!result) missing.push(tr`${computer}의 워커: ${why}`)
    else if (result.truncated) missing.push(tr`${computer}의 워커: 작업 공간이 500개를 넘어 일부만 읽음`)
  }
  for (const { bot, result, why } of chats) if (!result) missing.push(tr`${bot.name}의 채팅: ${why}`)

  const worktrees = trees.flatMap(({ result }) => result?.worktrees ?? [])
  const agents = new Map(worktrees.flatMap((w) => w.agents.filter((a) => a.orcaSessionId).map((a) => [a.orcaSessionId, a])))
  const chatOwner = new Map(chats.flatMap(({ bot, result }) => (result?.chats ?? []).map((chat) => [chat.id, bot.name])))
  let jobs = [...chats.flatMap(({ bot, result }) => chatJobs(bot.name, result?.chats ?? [], agents, now)), ...workerJobs(worktrees, chatOwner)]
  if (only.length) jobs = jobs.filter((j) => bots.some(({ name }) => name === j.owner))
  jobs = jobs.filter((j) => j.status !== DONE || now - j.since < DAY_MS)

  const at = new Date(now)
  const data = { ...(english ? { lang: 'en' } : {}), at: `${at.getFullYear()}-${stamp(at)}`, now, showDone: today, risks: [], decisions: [], missing, jobs }
  writeFileSync(output, JSON.stringify(data, null, 1), { mode: 0o600 })

  const [open, done] = [jobs.filter((j) => j.status !== DONE), jobs.filter((j) => j.status === DONE)]
  console.log(tr`${output}: 끝나지 않은 일 ${open.length}건, 끝난 것으로 나온 일 ${done.length}건`)
  for (const why of missing) console.log(tr`빠짐: ${why}`)
  const todo = needsNote(jobs)
  console.log([tr`까닭(note)을 적을 일 ${todo.length}건`, ...todo.map(line)].join('\n'))
  console.log([tr`정말 끝났는지 볼 일 ${done.length}건`, ...done.map((j) => `- ${j.worker ? tr`워커` : tr`채팅`} · ${j.owner} · ${j.name} → ${j.said || tr`(마지막 답 없음)`}`)].join('\n'))
}

// ---- AI 사용량

const AI_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', cursor: 'Cursor' }
const AI_WORDS = { g: tr`정상`, y: tr`주의`, r: tr`위험`, w: tr`갱신 대기` }
/** 오류가 아니라 이 컴퓨터에서 그 AI의 구독을 쓰지 않는다는 뜻인 것 */
const NOT_USED = ['missing-credentials', 'no-subscription']

/** 한도 목록. 모델만의 주간 한도는 scope에 모델 이름이 든다. 요금제에 없는 한도(null)는 빼고, 있는데 값을 읽지 못한 한도는 usedPercent가 숫자가 아닌 채로 둔다 */
function windowsOf(limits) {
  if (limits.status !== 'ok') return []
  const span = (minutes) => ({ 10080: tr`주간`, 43200: tr`월간` })[minutes] ?? (minutes ? (minutes % 60 ? tr`${minutes}분` : tr`${minutes / 60}시간`) : tr`기간`)
  const found = []
  for (const [key, w] of Object.entries(limits)) {
    if (!w || typeof w !== 'object' || !('usedPercent' in w)) continue
    const model = /^(.+)Weekly$/.exec(key)?.[1]
    if (key === 'session') found.push({ ...w, name: w.windowMinutes ? span(w.windowMinutes) : tr`세션` })
    else if (key === 'weekly') found.push({ ...w, name: tr`주간` })
    else if (key === 'monthly') found.push({ ...w, name: tr`월간` })
    else if (model) found.push({ ...w, name: tr`주간`, scope: tr`${model[0].toUpperCase()}${model.slice(1)} 모델` })
  }
  for (const b of limits.buckets ?? []) found.push({ ...b, name: span(b.windowMinutes), scope: b.name })
  return found
}

/** 같은 계정이 시스템 기본 계정과 등록 계정으로 두 번 나올 수 있어 원본 계정 id로 묶고 최신 값만 쓴다. 지금 쓰는 계정이 맨 앞 */
function accountsOf(result, provider) {
  const info = result[provider] ?? {}
  const rates = result.rateLimits
  const inactive = rates[`inactive${provider[0].toUpperCase()}${provider.slice(1)}Accounts`] ?? []
  const keyOf = (a) => (a.providerAccountId ? `${a.providerAccountId}|${a.workspaceAccountId}` : a.organizationUuid || a.email || a.id)
  const system = info.systemDefault?.providerAccountId
  const same = (info.accounts ?? []).filter((a) => system && a.providerAccountId === system)
  const defaultKey = same.length === 1 ? keyOf(same[0]) : system || info.systemDefaultOrganizationUuid || info.systemDefaultEmail || 'system'
  const key = (id) => {
    const account = (info.accounts ?? []).find((a) => a.id === id)
    if (account) return keyOf(account)
    return !id || String(id).endsWith('system-default') ? defaultKey : id
  }
  const active = key(info.activeAccountIdsByRuntime?.host || info.activeAccountId)
  const found = new Map([[active, rates[provider]]])
  for (const { accountId, rateLimits } of inactive) {
    const [k, limits] = [key(accountId), rateLimits ?? {}]
    const have = found.get(k)
    if (!have || (limits.status === 'ok' && (have.status !== 'ok' || (limits.updatedAt ?? 0) > (have.updatedAt ?? 0)))) found.set(k, limits)
  }
  return [...found.values()]
}

/** 한도 하나의 색. 읽지 못했거나 초기화 시각이 지난 값은 w */
function limitColor({ usedPercent, resetsAt }, now) {
  if (!Number.isFinite(usedPercent) || (resetsAt && resetsAt <= now)) return 'w'
  return usedPercent < 50 ? 'g' : usedPercent < 80 ? 'y' : 'r'
}

function limitRow(w, now) {
  const color = limitColor(w, now)
  const name = safe(w.scope ? `${w.name}(${w.scope})` : w.name)
  if (color === 'w') return barRow(color, name, '', '', state(Number.isFinite(w.usedPercent) ? tr`갱신 대기` : tr`집계 불가`))
  const reset = color === 'r' && w.resetsAt ? tr`(${stamp(new Date(w.resetsAt))} 초기화)` : ''
  return barRow(color, name, '', plot('meter', Math.min(100, w.usedPercent)), `${state(AI_WORDS[color])} ${tr`${Math.round(w.usedPercent)}% 사용${reset}`}`)
}

/** 서비스 하나의 계정마다 한도 막대. Claude·Codex가 아니면 절반 넘게 쓴 때만 보인다. 메일 주소 대신 순번으로 적는다 */
function serviceHtml(result, provider, now) {
  const accounts = accountsOf(result, provider)
  const [limits] = accounts
  const known = windowsOf(limits)
  if (!known.length && accounts.length === 1 && (limits.status === 'unavailable' || NOT_USED.includes(limits.usageMetadata?.failureKind))) return ''
  if (!['claude', 'codex'].includes(provider) && !known.some((w) => 'ry'.includes(limitColor(w, now)))) return ''
  return accounts
    .map((account, i) => {
      const rows = windowsOf(account).map((w) => limitRow(w, now))
      const age = Math.floor((now - (account.updatedAt ?? now)) / 60_000)
      const old = rows.length && age > 5 ? ` · ${tr`${age}분 전 값`}` : ''
      const title = `${safe(AI_NAMES[provider] ?? provider)} · ${i ? tr`다른 계정 ${i}` : tr`현재 계정`}${old}`
      return `<h3>${title}</h3>${barList(rows.length ? rows : [barRow('w', tr`사용률`, '', '', state(tr`집계 불가`))])}`
    })
    .join('')
}

async function usageHtml(now) {
  const { result, why } = await orca(['account', 'list'])
  const services = Object.entries(result?.rateLimits ?? {}).filter(([, limits]) => limits && typeof limits === 'object' && 'status' in limits)
  const rows = services.map(([provider]) => serviceHtml(result, provider, now)).join('')
  const none = `<ul><li class="w">${state(tr`집계 불가`)} ${result ? tr`Orca가 사용량을 읽은 AI 계정 없음` : tr`Orca 계정 사용량: ${why}`}</li></ul>`
  return `<section class="card limits"><h2>${tr`AI 사용량`} <span class="est">${tr`${clock(new Date(now))} 기준`}</span></h2>${rows || none}<p class="note">${tr`막대 전체: 한도 100% · 범위: 보고서를 만든 컴퓨터의 Orca에 등록된 계정. Claude·Codex가 아닌 AI는 50% 이상 쓴 때만 표시 · 요금제에 없는 한도는 표시하지 않음`}</p></section>`
}

// ---- 만들기

const safe = (text) => clean(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function panel(title, empty, word = '', items = []) {
  const rows = items.map((item) => `<li class="y">${state(word)} ${safe(item)}</li>`).join('')
  return `<section class="card"><h2>${title}</h2>${rows ? `<ul>${rows}</ul>` : `<p class="note">${empty}</p>`}</section>`
}

const state = (word) => `<span class="st">${word}</span>`
const plot = (kind, percent, parts = '<i></i>') => `<span class="plot ${kind}"><span class="bar" aria-hidden="true" style="width: ${percent.toFixed(2)}%">${parts}</span></span>`
const barList = (rows) => `<ul class="rows" role="list">${rows.join('')}</ul>`

/** 그래프의 한 줄. 막대는 낭독기가 건너뛰고, 같은 내용을 name·detail·value의 글로 읽는다 */
function barRow(color, name, detail, bar, value) {
  return `<li class="row ${color}"><span class="who"><b>${name}</b>${detail && ` <span class="sub">${detail}</span>`}</span>${bar}<span class="val">${value}</span></li>`
}

/** 상태가 시작된 시각. 모르거나 시각이 아닌 값이면 null */
const sinceOf = ({ since }) => (Number.isFinite(since) && since > 0 ? since : null)

/** 급한 상태부터, 같은 상태에서는 오래된 것부터. 시각을 모르는 일은 그 상태의 맨 뒤 */
function sorted(jobs) {
  const order = Object.keys(COLORS)
  return [...jobs].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || (sinceOf(a) ?? Infinity) - (sinceOf(b) ?? Infinity) || 0)
}

/** 끝난 일은 끝난 시각, 나머지는 지금 상태가 시작된 뒤 흐른 시간 */
function timeOf(j, now) {
  const since = sinceOf(j)
  if (!since) return UNKNOWN
  return j.status === DONE ? tr`${stamp(new Date(since))} 끝남` : elapsed(now - since)
}

/** 봇마다 상태별 건수. 막대 길이는 일이 가장 많은 봇이 기준이다 */
function botsHtml(jobs) {
  const bots = [...new Set(jobs.map((j) => j.owner))]
    .map((name) => ({ name, jobs: jobs.filter((j) => j.owner === name) }))
    .sort((a, b) => Number(a.name === UNKNOWN) - Number(b.name === UNKNOWN) || b.jobs.length - a.jobs.length)
  const most = Math.max(...bots.map((bot) => bot.jobs.length))
  const rows = bots.map((bot) => {
    const counts = Object.entries(COLORS).map(([status, color]) => ({ color, word: status === DONE ? tr`오늘 끝남` : status, n: bot.jobs.filter((j) => j.status === status).length }))
    const parts = counts.filter(({ n }) => n).map(({ color, n }) => `<i class="${color}" style="flex-grow: ${n}"></i>`)
    const values = counts.map(({ color, word, n }) => `<span class="st ${color}">${word} <b>${n}</b></span>`)
    return barRow('', safe(bot.name), tr`모두 ${bot.jobs.length}건`, plot('counts', (bot.jobs.length / most) * 100, parts.join('')), values.join(' '))
  })
  return `<section class="card bots"><h2>${tr`봇별 일의 수`}</h2>${barList(rows)}<p class="note">${tr`일이 있는 봇만 표시 · 답 기다림은 일의 수라서 결정의 수인 「결정 대기」와 다를 수 있음`}</p></section>`
}

/** 시간 막대의 눈금(분). 눈금 사이의 폭이 모두 같아, 몇 분짜리와 며칠짜리가 한 그림에서 읽힌다 */
const TICKS = [[0, '0'], [10, tr`10분`], [60, tr`1시간`], [360, tr`6시간`], [1440, tr`1일`], [10_080, tr`7일`], [43_200, tr`30일`]]

function timesHtml(jobs, now) {
  const minutesOf = (since) => Math.max(0, now - since) / 60_000
  const known = jobs.map(sinceOf).filter(Boolean)
  const longest = Math.max(0, ...known.map(minutesOf))
  // 가장 긴 막대가 들어가는 눈금까지만 그린다. 30일이 넘으면 그 날수가 마지막 눈금이다
  const ticks = TICKS.filter((_tick, i) => i < 2 || TICKS[i - 1][0] < longest)
  const days = Math.ceil(longest / 1440)
  if (longest > ticks.at(-1)[0]) ticks.push([days * 1440, tr`${days}일`])
  const bands = ticks.length - 1
  const percent = (minutes) => {
    const band = ticks.findIndex(([end], i) => i > 0 && minutes <= end)
    const [from, to] = [ticks[band - 1][0], ticks[band][0]]
    return ((band - 1 + (minutes - from) / (to - from)) / bands) * 100
  }
  const rows = sorted(jobs).map((j) => {
    const row = (bar, text) => barRow(COLORS[j.status], safe(j.name), safe(j.owner), bar, `${state(j.status)} ${text}`)
    const since = sinceOf(j)
    if (!since) return row('', tr`(시각 확인 필요)`)
    const time = elapsed(now - since)
    return row(plot('scale', percent(minutesOf(since))), j.status === DONE ? tr`끝난 뒤 ${time}` : time)
  })
  const labels = ticks.map(([, label], i) => `<span style="left: ${((i / bands) * 100).toFixed(2)}%">${label}</span>`).join('')
  const axis = known.length ? `<div class="row" aria-hidden="true"><span class="plot ticks">${labels}</span></div>` : ''
  return `<section class="card times" style="--bands: ${bands}"><h2>${tr`지금 상태가 된 뒤 지난 시간`}</h2>${axis}${barList(rows)}<p class="note">${tr`막대: 지금 상태가 된 때부터 업무 기준 시각까지. 일을 시작한 때부터가 아님 · 줄인 축: 눈금 사이의 폭은 같지만 뒤로 갈수록 긴 시간이라, 막대 길이로 몇 배인지 견줄 수 없음`}</p></section>`
}

function repoHtml(repo, jobs, now) {
  const rows = sorted(jobs).map((j) => `<tr class="${COLORS[j.status]}"><td><b>${safe(j.name)}</b></td><td>${safe(j.owner)}</td><td>${state(j.status)}</td><td>${timeOf(j, now)}</td><td>${safe(j.note)}</td></tr>`)
  const owners = [...new Set(jobs.map((j) => j.owner))].join(', ')
  return `<section class="card"><header class="ph"><h2>${safe(repo)}</h2><p>${tr`담당 ${safe(owners)}`}</p></header><table><thead><tr>${[tr`일`, tr`담당`, tr`상태`, tr`지난 시간`, tr`까닭`].map((name) => `<th>${name}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></section>`
}

function bodyHtml(data, usage, now) {
  const midnight = new Date(data.now).setHours(0, 0, 0, 0)
  // 타일·표·그래프가 모두 이 목록에서 세어 숫자가 어긋나지 않는다. 어제 끝난 일은 뺀다
  const jobs = data.jobs.filter((j) => j.status !== DONE || (sinceOf(j) ?? midnight) >= midnight)
  const count = (status) => jobs.filter((j) => j.status === status).length
  const { decisions } = data
  const tiles = [
    ['g', tr`돌고 있는 일`, count(RUNNING), tr`정상`],
    count(BLOCKED) ? ['r', tr`막힌 일`, count(BLOCKED), tr`막힘`] : ['g', tr`막힌 일`, 0, tr`정상`],
    decisions.length ? ['y', tr`결정 대기`, decisions.length, tr`답 기다림`] : ['g', tr`결정 대기`, 0, tr`정상`],
    [COLORS[DONE], tr`오늘 끝난 일`, count(DONE), tr`완료`]
  ]
  const shown = jobs.filter((j) => data.showDone || j.status !== DONE)
  const repos = [...new Set(shown.map((j) => j.repo))].sort((a, b) => Number(a === NO_REPO) - Number(b === NO_REPO))
  return [
    `<body>\n<header class="basis"><h1>${tr`업무 보고`}</h1><p>${tr`업무 기준 시각`} <b>${safe(data.at)}</b> · ${tr`AI 집계 시각`} <b>${clock(new Date(now))}</b></p></header>\n<main>`,
    `<section class="grid kpis">${tiles.map(([color, label, value, word]) => `<div class="card tile ${color}"><div class="label">${label}</div><div class="value">${value}</div>${state(word)}</div>`).join('')}</section>`,
    ...(jobs.length ? [botsHtml(jobs)] : []),
    ...(shown.length ? [timesHtml(shown, data.now)] : []),
    ...(repos.length ? repos.map((repo) => repoHtml(repo, shown.filter((j) => j.repo === repo), data.now)) : [panel(tr`업무`, tr`지금 남아 있는 일 0건`)]),
    '<div class="grid">',
    panel(tr`위험`, tr`알려진 위험 0건`, tr`주의`, [...data.risks, ...data.missing.map((why) => tr`확인 못 한 곳 · ${why}`)]),
    panel(tr`남은 결정`, tr`기다리는 결정 0건`, tr`답 기다림`, decisions),
    '</div>',
    usage,
    `<footer class="foot">${tr`자료: 업무 기준 시각에 한 번 읽은 Orca 봇 채팅과 워커 · 지난 시간: 지금 상태가 시작된 뒤 · 오늘 끝난 일: 0시 뒤`}</footer>\n</main>\n</body>\n</html>\n`
  ].join('\n')
}

async function build(path) {
  const data = JSON.parse(readFileSync(path, 'utf8'))
  const wrong = data.jobs.find((j) => !(j.status in COLORS))
  if (wrong) throw new Error(tr`상태는 ${Object.keys(COLORS).join('·')} 가운데 하나여야 합니다: ${wrong.name} · ${wrong.status}`)
  const empty = needsNote(data.jobs)
  if (empty.length) throw new Error([tr`까닭(note)이 비어 있어 만들지 않았습니다.`, ...empty.map(line)].join('\n'))

  const now = Date.now()
  const body = bodyHtml(data, await usageHtml(now), now)
  const head = readFileSync(TEMPLATE, 'utf8')
    .split('<body>')[0]
    .replace(/<!--[\s\S]*?-->\r?\n?/g, '')
    .replace(/<title>.*?<\/title>/, () => `<title>${tr`업무 보고 · ${safe(data.at)} 기준`}</title>`)
    .replace('<html lang="ko">', english ? '<html lang="en">' : '$&')
    // 인쇄할 때 칸 앞에 붙는 이름
    .replace(/(content: ")([^"]*[가-힣][^"]*)/g, (_all, before, name) => before + tr([name]))
  const dir = join(tmpdir(), 'orcaboard-work-report')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const at = new Date(now)
  const file = join(dir, `work-report-${at.getFullYear()}${day(at).replace('-', '')}-${clock(at).replace(':', '')}-${randomBytes(3).toString('hex')}.html`)
  writeFileSync(file, head + body, { mode: 0o600, flag: 'wx' })
  console.log(tr`보고서: ${file}`)
  return file
}

// ---- 보여 주기

/**
 * 0.9.61 사용자가 보고 있는 작업 공간에 Orca 브라우저 탭으로 연다(src/tab.ts의 openTab과 같은 방법). 열지 못하면 까닭을 준다.
 * 페어링된 컴퓨터의 작업 공간을 보고 있을 때 쓰는 떠 있는 작업 공간은 플러그인만 펼칠 수 있어, 여기서는 시스템 브라우저로 넘긴다.
 * --worktree를 빼면 이 도구를 돌리는 봇의 작업 공간에 열린다
 */
async function openTab(file) {
  const { result, why } = await orca(['worktree', 'ps', '--limit', '500'])
  if (why) return why
  const id = result.worktrees?.find(({ isActive }) => isActive)?.worktreeId
  if (!id) return tr`보고 있는 작업 공간이 없음`
  // 봇의 홈 같은 묶음 폴더는 id가 이미 folder:로 시작하는 선택자다
  const opened = await orca(['tab', 'create', '--url', pathToFileURL(file).href, '--worktree', id.startsWith('folder:') ? id : `id:${id}`, '--focus'])
  return opened.why
}

/** 띄웠으면 참. 브라우저는 닫을 때까지 끝나지 않을 수 있어 3초만 본다 */
const launch = (command, args) =>
  new Promise((done) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    const end = (ok) => {
      clearTimeout(wait)
      child.unref()
      done(ok)
    }
    const wait = setTimeout(end, 3000, true)
    child.on('error', () => end(false))
    child.on('exit', (code) => end(code === 0))
  })

/** Orca 탭을 열지 못했을 때 주소 표시줄이 없는 창으로 띄운다. Chrome·Edge·Brave가 없으면 기본 브라우저 */
async function openWindow(file) {
  const app = [`--app=${pathToFileURL(file).href}`, '--window-size=920,1000']
  const env = process.env
  let tries
  if (process.platform === 'darwin') {
    tries = [...['Google Chrome', 'Microsoft Edge', 'Brave Browser'].map((name) => ['/usr/bin/open', ['-na', name, '--args', ...app]]), ['/usr/bin/open', [file]]]
  } else if (process.platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
    const found = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe']
      .flatMap((name) => roots.map((root) => join(root, name)))
      .filter((path) => existsSync(path))
    tries = [...found.map((path) => [path, app]), [join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', pathToFileURL(file).href]]]
  } else {
    tries = [...['google-chrome', 'microsoft-edge', 'brave-browser', 'chromium'].map((name) => [name, app]), ['xdg-open', [file]]]
  }
  for (const [command, args] of tries) if (await launch(command, args)) return
  throw new Error(tr`브라우저 창을 띄우지 못했습니다. 보고서 파일은 그대로 있습니다.`)
}

async function open(file) {
  const why = await openTab(file)
  if (!why) return console.log(tr`지금 보는 작업 공간에 Orca 브라우저 탭으로 열었습니다.`)
  console.log(tr`Orca 탭을 열지 못해 시스템 브라우저로 띄웁니다: ${why}`)
  await openWindow(file)
  console.log(tr`브라우저에 띄우기를 요청했습니다.`)
}

function showInChat(file) {
  const dir = process.env.ORCA_CHAT_SCRATCH_DIR
  if (!dir) throw new Error(tr`대화 안에 보일 수 없습니다(ORCA_CHAT_SCRATCH_DIR 없음). 보고서 파일은 그대로 있습니다.`)
  copyFileSync(file, join(dir, basename(file)))
  console.log(`${tr`답에 이 줄을 코드 블록 밖에 그대로 한 줄로 적으면 대화 안에 보고서가 보입니다:`}\n::orca-visual{file="${basename(file)}" title="${tr`업무 보고`}"}`)
}

// ---- 명령

/** 명령마다 받는 인자. 참이면 뒤에 값이 붙는다 */
const ALLOWED = {
  collect: { '-o': true, '--lang': true, '--bot': true, '--today': false },
  build: { '--open': false, '--chat': false },
  show: { '--open': false, '--chat': false }
}

async function main() {
  if (!command || command === '--help') return console.log(HELP)
  const allowed = ALLOWED[command]
  if (!allowed) throw new Error(tr`모르는 명령입니다: ${command}. --help로 쓰는 법을 봅니다.`)
  const words = []
  const flags = { '--bot': [] }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-')) words.push(arg)
    else if (!(arg in allowed)) throw new Error(tr`${command}이 받지 않는 인자입니다: ${arg}`)
    else if (!allowed[arg]) flags[arg] = true
    else if (i + 1 >= args.length) throw new Error(tr`${arg} 뒤에 값이 없습니다.`)
    else if (arg === '--bot') flags[arg].push(args[++i])
    else flags[arg] = args[++i]
  }
  if (words.length !== (command === 'collect' ? 0 : 1)) throw new Error(tr`인자가 맞지 않습니다. --help로 쓰는 법을 봅니다.`)
  if (command === 'collect') return collect({ output: flags['-o'], only: flags['--bot'], today: flags['--today'] === true })
  const file = command === 'build' ? await build(words[0]) : resolve(words[0])
  if (flags['--chat']) showInChat(file)
  if (flags['--open']) await open(file)
}

// 이 값이 남아 있으면 여기서 부르는 orca와 브라우저가 앱이 아니라 Node로 켜질 수 있다
delete process.env.ELECTRON_RUN_AS_NODE
try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
