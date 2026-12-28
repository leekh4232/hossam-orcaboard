// AI별 남은 사용량과 작업 카드의 AI 정보. DOM을 쓰지 않아 Node에서 시험할 수 있다.
// 「남은 %」는 잔여율이고, 「사용량 많음·중간·적음」은 소진율(쓴 비율)로 매긴다. 둘을 글자로 구분해 적는다.
// @ts-check
import { clock, duration, hash, mailMark, startOfDay } from './format.js'
import { limitName, locale, say, tr } from './i18n.js'
/** @typedef {import('../src/protocol').Usage} Usage */
/** @typedef {import('../src/protocol').UsageWindow} UsageWindow */
/** @typedef {import('../src/protocol').UsageLimit} UsageLimit */
/** @typedef {import('../src/protocol').UsageReport} UsageReport */
/** @typedef {import('../src/protocol').Ai} Ai */
/** @typedef {import('../src/protocol').RemoteUsage} RemoteUsage */
/**
 * 고리 하나. percent는 남은 비율이고, 모르면 null이다.
 * @typedef {{ name: string, percent: number | null, value: string, word: string, detail: string, level: '' | 'low' | 'critical' }} Meter
 */

const MINUTE = 60_000
/** Orca도 5분까지를 새 값으로 본다 */
const FRESH = 5 * MINUTE
const WEEKDAYS = [tr`일`, tr`월`, tr`화`, tr`수`, tr`목`, tr`금`, tr`토`]

/** @param {number} at @param {number} now */
function resetClock(at, now) {
  if (startOfDay(at) === startOfDay(now)) return clock(at)
  const date = new Date(at)
  // 7일이 넘게 남으면 요일만으로는 다음 주로 읽힌다
  if (at - now > 7 * 24 * 60 * MINUTE) return tr`${date.getMonth() + 1}월 ${date.getDate()}일 ${clock(at)}`
  return tr`${WEEKDAYS[date.getDay()]}요일 ${clock(at)}`
}

/** @param {string} name @param {string} detail @returns {Meter} */
function unknown(name, detail) {
  return { name, percent: null, value: '-', word: '', detail, level: '' }
}

/**
 * 0.9.3 남은 사용량이 적어 고리를 강조할 단계. 강조 조건은 이 함수 하나에만 둔다.
 * 「사용량이 적은 경우 강조」를 「남은 사용량이 적은 경우」로 읽었다. 뜻이 반대였으면 이 함수만 고친다.
 * 단계는 0.8까지의 고리 단계 그대로: 남은 20% 이하 low, 10% 이하 critical. 강조는 색이 아니라 굵기·테두리·글자 굵기로 한다(panel.css)
 * @param {number | null} percent 남은 비율(0~100). 모르면 null
 * @returns {'' | 'low' | 'critical'}
 */
export function emphasisOf(percent) {
  if (percent === null) return ''
  return percent <= 10 ? 'critical' : percent <= 20 ? 'low' : ''
}

/** @param {string} name @param {number} used @param {string} detail @returns {Meter} */
function known(name, used, detail) {
  const left = Math.max(0, 100 - used)
  const percent = Math.floor(left)
  const level = emphasisOf(percent)
  const word = { '': '', low: tr`적게 남음`, critical: tr`거의 없음` }[level]
  return { name, percent, value: left > 0 && left < 1 ? '<1%' : `${percent}%`, word, detail, level }
}

/**
 * 쓴 비율로 매긴 사용량. 50% 미만 적음, 80% 미만 중간, 그 이상 많음
 * @param {number | null} used @returns {'적음' | '중간' | '많음' | '확인 불가'}
 */
export function grade(used) {
  if (used === null) return '확인 불가'
  return used < 50 ? '적음' : used < 80 ? '중간' : '많음'
}

/** 「사용량 많음(95% 사용)」 @param {number} used */
function usedText(used) {
  return tr`사용량 ${say(grade(used))}(${Math.round(used)}% 사용)`
}

/** 계정 공용 수치인지, 그 모델만의 수치인지 @param {UsageLimit} limit */
function scopeText({ kind, name }) {
  return kind === 'model' ? tr`${name.replace(/ 주간$/, '')} 모델만` : tr`계정 기준`
}

/** @param {UsageLimit} limit @param {number} now @returns {Meter} */
function limitMeter(limit, now) {
  const { window } = limit
  const name = limitName(limit.name)
  const scope = scopeText(limit)
  if (!window) return unknown(name, scope)
  const { used, resetsAt } = window
  const reset = resetsAt === null ? '' : tr`${resetClock(resetsAt, now)}에 풀림`
  if (resetsAt !== null && resetsAt <= now) return unknown(name, tr`${reset}, 새 값 기다리는 중`)
  const detail = [used < 100 ? '' : tr`사용 한도 도달`, reset, scope].filter(Boolean).join(', ')
  return { ...known(name, used, detail), word: usedText(used) }
}

/**
 * 0.9.41 접힌 계정 칸의 사용량 한 줄. 펼친 칸의 고리와 같은 기간·순서·남은 값이고, 다 찬 기간에는 풀리는 시각을 붙인다.
 * 값을 모르는 기간과 추가 사용은 뺀다. 남는 것이 없으면 빈 글
 * @param {UsageLimit[]} limits @param {number} now
 */
function summaryText(limits, now) {
  return limits.flatMap((limit) => {
    const { name, percent, value } = limitMeter(limit, now)
    if (!limit.window || percent === null) return []
    const { used, resetsAt } = limit.window
    return [tr`${name} ${value} 남음${used >= 100 && resetsAt !== null ? tr`(${resetClock(resetsAt, now)}에 풀림)` : ''}`]
  }).join(' · ')
}

/** 지금 기간의 값인지. 풀리는 시각을 모르면 지금 기간으로 본다 @param {UsageWindow | null} window @param {number} now @returns {window is UsageWindow} */
function inEffect(window, now) {
  return window !== null && (window.resetsAt === null || window.resetsAt > now)
}

/**
 * 0.9.41 사용량을 다 써 지금 쓸 수 없는 계정인지. 5시간·주간 가운데 하나라도 다 찼으면 그렇고, 월간은 둘 다 값이 없을 때만 본다.
 * 모델별 한도만 찼으면 다른 모델을 쓸 수 있어 아니다
 * @param {UsageLimit[]} limits @param {number} now
 */
function isSpent(limits, now) {
  const main = limits.filter(({ kind, window }) => window && (kind === 'session' || kind === 'weekly'))
  const checked = main.length ? main : limits.filter(({ kind }) => kind === 'monthly')
  return checked.some(({ window }) => inEffect(window, now) && window.used >= 100)
}

/** @param {number} value @param {string} currency */
function money(value, currency) {
  return new Intl.NumberFormat(locale(), {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    ...(Number.isInteger(value) ? { minimumFractionDigits: 0 } : {})
  }).format(value)
}

/** @param {NonNullable<Usage['extra']>} extra @returns {Meter} */
function extraMeter({ spent, limit, currency }) {
  const name = tr`추가 사용`
  const used = spent === null ? '' : tr`${money(spent, currency)} 씀`
  if (limit === null) return unknown(name, used || tr`켜짐`)
  if (spent === null) return unknown(name, tr`한도 ${money(limit, currency)}`)
  const share = limit > 0 ? (spent / limit) * 100 : 100
  const meter = known(name, share, tr`${money(limit, currency)} 중 ${used}`)
  return share < 100 ? meter : { ...meter, word: tr`한도 도달` }
}

/**
 * 값을 읽은 기간만 고리로 그린다. Orca가 값을 주지 않은 기간(예: 5시간 한도가 없는 요금제)과 금액을 모르는 추가 사용은 뺀다
 * @param {Pick<Usage, 'limits' | 'extra'>} usage @param {number} now @returns {Meter[]}
 */
export function meters({ limits, extra }, now) {
  const read = limits.filter(({ window }) => window !== null)
  const spend = extra && (extra.spent !== null || extra.limit !== null) ? [extraMeter(extra)] : []
  return [...read.map((limit) => limitMeter(limit, now)), ...spend]
}

const NAMES = /** @type {Record<string, string>} */ ({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' })

/** 0.9.20 AI 사용량 탭 공급자 섹션 제목 앞 이모지(로고 모양에 가깝고 서로 모양·색이 다른 것). 모르는 AI는 없음 */
const ICONS = /** @type {Record<string, string>} */ ({ claude: '✴️', codex: '🌀', gemini: '♊️' })

/** @param {string} agent */
export function aiIcon(agent) {
  return ICONS[agent] ?? ''
}

/** 화면에 적을 AI 이름 @param {string} agent */
export function aiName(agent) {
  return NAMES[agent] ?? agent
}

/**
 * 사용량을 보일 AI들. 읽은 값이 하나라도 있는 AI만 넣고, 값을 읽지 못한 AI는 묶음째 뺀다
 * @param {UsageReport} report @param {number} now
 * @returns {{ name: string, usage: Usage, meters: Meter[] }[]}
 */
export function usageGroups(report, now) {
  return report.ais
    .map((usage) => ({ name: aiName(usage.agent), usage, meters: meters(usage, now) }))
    .filter((group) => group.meters.length > 0)
}

const EFFORTS = /** @type {Record<string, string>} */ ({
  low: tr`낮음`, medium: tr`중간`, high: tr`높음`, xhigh: tr`매우 높음`, max: tr`최대`
})

/**
 * 작업 카드 아래에 적을 AI 정보. 한 줄에 AI 하나, 다음 줄은 그 AI의 단기 사용량이다.
 * 알 수 없는 값은 자리 채움 글 없이 뺀다(0.8.2). 일하는 워커가 없거나 아는 값이 없으면 빈 목록.
 * 다른 컴퓨터의 작업에는 이 컴퓨터의 사용량을 붙이지 않는다. 그 컴퓨터에서 받은 지금 값이 있으면 그것을 붙인다(0.9.2).
 * @param {Ai} ai @param {UsageReport | null} report @param {number} now
 * @param {Map<string, RemoteUsage>} [remotes] 컴퓨터 이름별로 받은 사용량
 * @returns {string[]}
 */
export function aiLines({ computer, runners }, report, now, remotes) {
  const remote = computer ? remotes?.get(computer) : undefined
  const source = computer ? (remote?.state === 'ok' ? remote.report : null) : report
  return runners.flatMap(({ agent, model, effort, configured }) => {
    const parts = [agent ? `[${aiName(agent)}]` : '', [model, effort ? (EFFORTS[effort] ?? effort) : null].filter(Boolean).join(' / ')].filter(Boolean)
    if (!parts.length) return []
    const usage = usageLine(agent, source, now)
    return [`${parts.join(' ')}${configured ? tr` (설정값)` : ''}`, ...(usage ? [usage] : [])]
  })
}

/** 그 AI의 단기 사용량. 읽지 못했으면 null @param {string | null} agent @param {UsageReport | null} report @param {number} now */
function usageLine(agent, report, now) {
  const usage = report?.ais.find((one) => one.agent === agent)
  const session = usage?.limits.find(({ kind }) => kind === 'session')
  if (!usage || !session?.window) return null
  const meter = limitMeter(session, now)
  if (meter.percent === null) return null
  const age = ageText(usage, now)
  return tr`${limitName(session.name)} 남은 ${meter.value} · ${meter.word} · 계정 기준${age ? ` · ${age}` : ''}`
}

/** 지금 값이 아니면 언제 값인지 @param {Pick<Usage, 'updatedAt' | 'failed'>} usage @param {number} now */
export function ageText({ updatedAt, failed }, now) {
  if (updatedAt === null) return failed ? tr`읽지 못함` : ''
  if (!failed && now - updatedAt <= FRESH) return ''
  const age = tr`${duration((now - updatedAt) / MINUTE)} 전 값`
  return failed ? tr`새로 읽지 못함 · ${age}` : age
}

// ── 0.9.3 AI 종류와 계정별로 합친 사용량 칸 ──

/** AI 종류별 색 계열(색상환 각도). 모르는 AI는 이름으로 정한다 */
const AGENT_HUES = /** @type {Record<string, number>} */ ({ claude: 24, codex: 160, gemini: 215 })
/** 같은 AI 안에서 계정을 나누는 색상 옮김과 밝기 단계. 계정 글자로 고르므로 순서·시각과 상관없이 늘 같다 */
const HUE_SHIFTS = [0, 14, -14, 28, -28]
const TONES = [0, 1, 2]

/**
 * 칸의 색. AI 종류가 같으면 같은 계열이고 계정(모르면 받은 컴퓨터)에 따라 그 안에서 달라진다.
 * 밝은 화면과 어두운 화면 값을 함께 준다
 * @param {string} agent @param {string} who 계정, 모르면 받은 곳
 * @returns {{ light: string, dark: string }}
 */
export function groupColor(agent, who) {
  const base = AGENT_HUES[agent] ?? hash(agent) % 360
  const h = hash(who)
  const hue = (base + HUE_SHIFTS[h % HUE_SHIFTS.length] + 360) % 360
  const tone = TONES[Math.floor(h / HUE_SHIFTS.length) % TONES.length]
  return {
    light: `hsl(${hue} 70% ${34 + tone * 8}%)`,
    dark: `hsl(${hue} 75% ${58 + tone * 9}%)`
  }
}

const AGENT_ORDER = ['claude', 'codex', 'gemini']

/** @param {string} agent */
function agentRank(agent) {
  const i = AGENT_ORDER.indexOf(agent)
  return i < 0 ? AGENT_ORDER.length : i
}

/** @typedef {import('../src/protocol').AiAccount} AiAccount */
/** @typedef {Pick<AiAccount, 'agent' | 'email' | 'org' | 'provider' | 'workspace'>} AccountKeys */

/**
 * 0.9.15 계정 둘이 같은 계정인지. Orca가 계정을 구분하는 규칙과 같게 본다:
 * 원본 계정 id(org·provider·workspace)는 양쪽에 다 있으면 같아야 하고, 이메일도 양쪽에 다 있으면 같아야 한다(대소문자 무시).
 * 그 위에서 양쪽에 다 있는 원본 id가 하나라도 같으면 같은 계정, 없으면 이메일이 같을 때만 같은 계정이다
 * @param {AccountKeys} a @param {AccountKeys} b
 */
export function sameAccount(a, b) {
  return !otherAccount(a, b) && KEYS.some((key) => keyOf(a, key) !== null && keyOf(a, key) === keyOf(b, key))
}

const KEYS = /** @type {const} */ (['org', 'provider', 'workspace', 'email'])

/** @param {AccountKeys} account @param {typeof KEYS[number]} key */
const keyOf = (account, key) => (key === 'email' ? account.email?.trim().toLowerCase() : account[key]) || null

/** 둘 다 아는 값이 하나라도 달라 분명히 다른 계정 @param {AccountKeys} a @param {AccountKeys} b */
const otherAccount = (a, b) => a.agent !== b.agent || KEYS.some((key) => keyOf(a, key) !== null && keyOf(b, key) !== null && keyOf(a, key) !== keyOf(b, key))

/**
 * 받은 곳마다의 계정 하나. from은 다른 컴퓨터 이름이고 이 컴퓨터면 null
 * @typedef {{ account: AiAccount, from: string | null, remote: RemoteUsage | null }} Seen
 */

/**
 * 계정 칸 안의 컴퓨터 한 줄(0.9.16). 이 컴퓨터와 연결된 모든 컴퓨터를 한 줄씩 둔다
 * - state: using 이 계정을 쓰는 중 / idle 등록돼 있지만 쓰지 않음 / absent 등록돼 있지 않음 / unknown 그 컴퓨터의 값을 받지 못했거나 계정 목록을 모름(옛 판)
 * - account: 그 컴퓨터에 등록된 같은 계정(쓰는 것, 그다음 로그인된 것). 없으면 null
 * - note: 버튼 대신 적는 까닭(다시 로그인해야 씀, 값을 받지 못함 등). 없으면 빈 글
 * - old: 그 컴퓨터 값이 낡았거나 받지 못해 흐리게 그린다. 그때 note에 언제 값인지 적는다
 * - reachable: 부탁 글을 보낼 수 있음(이 컴퓨터, 값을 받지 못한 컴퓨터, 끊긴 컴퓨터는 false)
 * @typedef {{ computer: string, here: boolean, state: 'using' | 'idle' | 'absent' | 'unknown', account: AiAccount | null, note: string, old: boolean, reachable: boolean }} Machine
 */

/**
 * 화면에 그릴 계정 칸 하나(0.9.15)
 * - account: 부탁 글에 실을 이 계정의 값(이메일·원본 id가 있는 것)
 * - used: 이 계정을 지금 쓰는 컴퓨터. here가 true면 이 컴퓨터
 * - machines: 0.9.16 이 컴퓨터와 연결된 모든 컴퓨터의 줄(이 컴퓨터 먼저, 그다음 이름순)
 * - local: 이 컴퓨터에 등록된 같은 계정(바꾸기에 쓰는 id). 없으면 null
 * - managed: 이 컴퓨터의 Orca에 등록한 같은 계정(다시 로그인·삭제에 쓰는 id). 시스템 기본 로그인뿐이면 null. 같은 계정이 둘이면 로그인이 풀린 것이 먼저
 * - from: 이메일도 원본 id도 모르는 계정이면 받은 컴퓨터(이메일 자리에 적음). 0.9.20 시스템 기본 계정이면 null(「시스템 기본 · 메일 모름」으로 적음)
 * - recalled: 0.9.20 칸의 메일이 모두 다른 컴퓨터가 전에 보낸 값(recalledAt)이면 「전에 받은 값 · N분 전」. 아니면 빈 글
 * - meters가 비었으면 reason에 값이 없는 까닭을 적는다
 * - summary: 0.9.41 접힌 칸에 적을 사용량 한 줄. 아는 값이 없으면 빈 글(summaryText)
 * - spent: 0.9.41 사용량을 다 써 지금 쓸 수 없음(isSpent)
 * - unread: 0.9.39 사용량을 새로 읽지 못한 칸이면 접힌 머리에 적을 상태 글, 읽은 칸이면 빈 글(unreadText)
 * @typedef {{
 *   key: string, agent: string, name: string, email: string | null, from: string | null, plan: string | null, system: boolean,
 *   account: AiAccount,
 *   used: { computer: string, here: boolean, old: boolean }[],
 *   machines: Machine[],
 *   local: { id: string, needsSignIn: boolean } | null,
 *   managed: { id: string, needsSignIn: boolean, active: boolean } | null,
 *   usage: AiAccount['usage'], meters: Meter[], note: string, recalled: string, old: boolean, reason: string, unread: string,
 *   summary: string, spent: boolean,
 *   color: { light: string, dark: string }
 * }} AccountCard
 */

/**
 * 옛 판(0.9.14 이하)이 보낸 값처럼 계정 목록이 없으면 사용량(ais)에서 지금 쓰는 계정만 만든다
 * @param {UsageReport} report @returns {AiAccount[]}
 */
function accountsOfReport(report) {
  if (report.accounts) return report.accounts
  return report.ais.map(({ agent, account, updatedAt, failed, limits, extra }) => ({
    agent,
    id: null,
    email: account,
    org: null,
    provider: null,
    workspace: null,
    plan: null,
    system: false,
    active: true,
    needsSignIn: false,
    usage: { updatedAt, failed, limits, extra }
  }))
}

/**
 * 0.9.15 이 컴퓨터와 연결된 컴퓨터의 계정을 같은 계정끼리 한 칸으로 합친다(sameAccount). 쓰지 않는 계정도 넣는다.
 * - 값은 Orca가 받은 시각이 가장 새로운 것을 쓴다(같으면 이 컴퓨터). 그 값이 낡은 컴퓨터에서 왔으면 언제 값인지 적는다
 * - 이메일도 원본 id도 모르는 계정은 합치지 않고 받은 컴퓨터를 이메일 자리에 적는다
 * - 정렬: AI 종류 → 이 컴퓨터에서 사용 중 → 다른 컴퓨터에서 사용 중 → 이메일. AI 종류마다 providerSections로 섹션을 나눈다
 * - 받은 값이 없는 컴퓨터는 칸을 만들지 않고 missing으로 알린다
 * @param {UsageReport | null} local @param {RemoteUsage[]} remotes @param {number} now
 * @returns {{ cards: AccountCard[], missing: string[] }}
 */
export function mergeAccounts(local, remotes, now) {
  /** @type {Seen[]} */
  const all = local ? accountsOfReport(local).map((account) => ({ account, from: null, remote: null })) : []
  const missing = []
  for (const remote of remotes) {
    if (!remote.report) missing.push(remote.computer)
    else for (const account of accountsOfReport(remote.report)) all.push({ account, from: remote.computer, remote })
  }
  /** @type {Seen[][]} */
  const groups = []
  for (const seen of all) {
    // 메일만 아는 것과 원본 id만 아는 것은 둘 다 아는 계정이 나온 뒤에야 같은 계정으로 이어진다
    let group = [seen]
    for (const list of groups.filter((one) => one.some(({ account }) => sameAccount(account, seen.account)))) {
      if (list.some((x) => group.some((y) => otherAccount(x.account, y.account)))) continue
      groups.splice(groups.indexOf(list), 1)
      group = [...list, ...group]
    }
    groups.push(group)
  }
  return { cards: groups.map((group) => cardOf(group, remotes, local !== null, now)).sort(cardOrder), missing }
}

/** @param {Seen} seen */
const timeOf = ({ account, remote }) => account.usage?.updatedAt ?? remote?.at ?? -Infinity

/** 같은 컴퓨터에 같은 계정이 둘(관리 계정과 시스템 기본)이면 쓰는 것, 그다음 로그인된 관리 계정, 그다음 로그인된 것 @param {Seen[]} list */
const pickOf = (list) =>
  list.find(({ account }) => account.active) ??
  list.find(({ account }) => !account.system && !account.needsSignIn) ??
  list.find(({ account }) => !account.needsSignIn) ??
  list[0]

/**
 * 0.9.16 계정 칸의 컴퓨터 줄. 연결된 컴퓨터는 값을 받지 못했어도 줄을 두고 까닭을 적는다
 * @param {Seen[]} group @param {RemoteUsage[]} remotes @param {boolean} read 이 컴퓨터 값을 읽었는지 @param {number} now @returns {Machine[]}
 */
function machinesOf(group, remotes, read, now) {
  /** @param {string} computer @param {boolean} here @param {Seen[]} list @param {RemoteUsage | null} remote @returns {Machine} */
  const machine = (computer, here, list, remote) => {
    const reachable = remote !== null && remote.state !== 'offline'
    if (here && !read) return { computer, here, state: 'unknown', account: null, note: tr`아직 읽지 않음`, old: true, reachable: false }
    if (remote && !remote.report) return { computer, here, state: 'unknown', account: null, note: remoteNote(remote, now), old: true, reachable: false }
    const old = remote !== null && remote.state !== 'ok'
    const when = old && remote ? remoteNote(remote, now) : ''
    const pick = pickOf(list)
    // 0.9.14 이하는 계정 목록을 보내지 않아 지금 쓰는 계정만 안다
    if (!pick && remote?.report && !remote.report.accounts) {
      return { computer, here, state: 'unknown', account: null, note: [tr`등록된 계정을 모름(옛 판)`, when].filter(Boolean).join(' · '), old, reachable }
    }
    if (!pick) {
      const why = here ? tr`등록되지 않음 · 「계정 추가」로 로그인한 뒤 바꿀 수 있음` : tr`등록되지 않음`
      return { computer, here, state: 'absent', account: null, note: [why, when].filter(Boolean).join(' · '), old, reachable }
    }
    const { account } = pick
    const why = !account.active && account.needsSignIn ? tr`다시 로그인해야 씀` : ''
    const recalled = account.recalledAt ? recalledText(account.recalledAt, now) : ''
    return { computer, here, state: account.active ? 'using' : 'idle', account, note: [why, recalled, when].filter(Boolean).join(' · '), old, reachable }
  }
  return [
    machine(tr`이 컴퓨터`, true, group.filter(({ from }) => from === null), null),
    ...[...remotes]
      .sort((a, b) => a.computer.localeCompare(b.computer))
      .map((remote) => machine(remote.computer, false, group.filter(({ from }) => from === remote.computer), remote))
  ]
}

/**
 * 0.9.39 새로 읽지 못한 칸의 상태 글. 읽은 칸이면 빈 글.
 * 값이 없음, 모든 기간의 풀리는 시각이 지남, Orca가 읽기에 실패해 옛 값만 있음, 그 컴퓨터가 끊겼거나 옛 값만 남김.
 * 5분이 지났을 뿐인 값은 읽은 것으로 본다(쓰지 않는 계정과 다른 컴퓨터의 값은 원래 드물게 새로 읽힌다)
 * @param {AiAccount['usage']} usage @param {Meter[]} list @param {string} reason @param {boolean} stale @param {string} note
 */
function unreadText(usage, list, reason, stale, note) {
  if (reason) return reason.split(' · ')[0]
  // 한도 없는 추가 사용은 percent가 없어도 읽은 값이라, 기간이 있을 때만 본다
  if (usage?.limits.some(({ window }) => window) && list.every(({ percent }) => percent === null)) return tr`새 값 기다리는 중`
  return stale || usage?.failed ? note : ''
}

/** @param {Seen[]} group @param {RemoteUsage[]} remotes @param {boolean} read @param {number} now @returns {AccountCard} */
function cardOf(group, remotes, read, now) {
  const first = group[0].account
  const valued = group.filter(({ account }) => account.usage)
  // 같으면 앞의 것(이 컴퓨터가 먼저 들어 있음)
  const best = valued.reduce((a, b) => (timeOf(b) > timeOf(a) ? b : a), valued[0] ?? group[0])
  const usage = best.account.usage
  const list = usage ? meters(usage, now) : []
  const stale = best.remote !== null && best.remote.state !== 'ok'
  const age = usage ? ageText(usage, now) : ''
  const note = stale && best.remote ? remoteNote(best.remote, now) : age
  const here = group.filter(({ from }) => from === null)
  const pick = pickOf(here)
  const registered = here.filter(({ account }) => !account.system && account.id)
  const managed = (registered.find(({ account }) => account.needsSignIn) ?? pickOf(registered))?.account
  const machines = machinesOf(group, remotes, read, now)
  const email = group.find(({ account }) => account.email)?.account.email ?? null
  const plan = group.find(({ account }) => account.plan)?.account.plan ?? null
  // 지금 받은 메일이 하나도 없고 전에 받은 메일로만 채운 칸
  const live = group.some(({ account }) => account.email && !account.recalledAt)
  const recalledAt = Math.max(0, ...group.map(({ account }) => account.recalledAt ?? 0))
  const reason = list.length
    ? ''
    : pick?.account.needsSignIn
      ? tr`다시 로그인해야 씀 · ${managed ? tr`「다시 로그인」을 마친 뒤 바꿀 수 있음` : tr`시스템 기본 로그인은 그 AI의 CLI에서 로그인`}`
      : usage
        ? tr`값 없음 · 풀리는 시각이 지나 새 값을 기다리는 중`
        : first.agent === 'claude'
          ? tr`값 없음 · 이 계정이 등록된 컴퓨터의 Orca 상태 표시줄에서 Claude 계정 메뉴를 열면 새로 읽음`
          : tr`값 없음 · Orca가 이 계정의 사용량을 아직 받지 못함`
  return {
    key: `${first.agent}\u0000${email ?? group[0].from ?? ''}\u0000${first.org ?? first.provider ?? first.workspace ?? ''}`,
    agent: first.agent,
    name: aiName(first.agent),
    email,
    from: email || first.org || first.provider || first.workspace || first.system ? null : group[0].from ?? tr`이 컴퓨터`,
    plan,
    system: group.some(({ account }) => account.system),
    account: (group.find(({ account }) => account.email) ?? group[0]).account,
    used: machines.filter(({ state }) => state === 'using').map(({ computer, here, old: stale }) => ({ computer, here, old: stale })),
    machines,
    local: pick?.account.id ? { id: pick.account.id, needsSignIn: pick.account.needsSignIn } : null,
    managed: managed?.id ? { id: managed.id, needsSignIn: managed.needsSignIn, active: managed.active } : null,
    usage,
    meters: list,
    note,
    recalled: !live && recalledAt ? recalledText(recalledAt, now) : '',
    old: stale || age !== '',
    reason,
    unread: unreadText(usage, list, reason, stale, note),
    summary: summaryText(usage?.limits ?? [], now),
    spent: isSpent(usage?.limits ?? [], now),
    color: groupColor(first.agent, email ?? `@${group[0].from ?? ''}`)
  }
}

/**
 * 사용량 값을 읽지 못한 칸(고리 없이 까닭만 적는 칸). 오래된 값도 고리가 있으면 값이 있는 칸이다.
 * 0.9.17 섹션 맨 아래로 보내고, 0.9.19 바꾸기·부탁 단추를 그리지 않는다
 * @param {Pick<AccountCard, 'meters'>} card
 */
export const noValue = (card) => card.meters.length === 0

/** @param {AccountCard} a @param {AccountCard} b */
function cardOrder(a, b) {
  const empty = (/** @type {AccountCard} */ card) => Number(noValue(card))
  const tier = (/** @type {AccountCard} */ card) => (card.used.some(({ here }) => here) ? 0 : card.used.length ? 1 : 2)
  return (
    agentRank(a.agent) - agentRank(b.agent) ||
    a.agent.localeCompare(b.agent) ||
    empty(a) - empty(b) ||
    tier(a) - tier(b) ||
    (a.email ?? '').toLowerCase().localeCompare((b.email ?? '').toLowerCase())
  )
}

/** @typedef {{ agent: string, name: string, cards: AccountCard[] }} ProviderSection */

/**
 * 0.9.15 AI 사용량 탭의 공급자 섹션. mergeAccounts가 정렬한 칸을 AI 종류마다 묶는다(순서는 그대로)
 * @param {AccountCard[]} cards @returns {ProviderSection[]}
 */
export function providerSections(cards) {
  /** @type {ProviderSection[]} */
  const sections = []
  for (const card of cards) {
    const last = sections.at(-1)
    if (last?.agent === card.agent) last.cards.push(card)
    else sections.push({ agent: card.agent, name: card.name, cards: [card] })
  }
  return sections
}

/**
 * 계정 전환 확인 줄의 경고(0.9.15). 지금 기간의 사용률이 기준 이상인 제한이 있으면 그 글, 없으면 null.
 * 풀리는 시각이 지난 기간은 보지 않는다. 0.9.40 지금 값이 아니면 언제 값인지 함께 적는다
 * @param {Pick<AccountCard, 'usage' | 'note'>} card @param {number} warn @param {number} now
 */
export function switchWarning({ usage, note }, warn, now) {
  const over = (usage?.limits ?? []).filter(({ window }) => inEffect(window, now) && window.used >= warn)
  if (!over.length) return null
  const worst = over.reduce((a, b) => (/** @type {UsageWindow} */ (b.window).used > /** @type {UsageWindow} */ (a.window).used ? b : a))
  const used = Math.round(/** @type {UsageWindow} */ (worst.window).used)
  return tr`⚠ ${limitName(worst.name)} ${used}% 사용${note ? `(${note})` : ''}으로 경고 기준(${warn}%) 이상입니다. 계정 자동 전환이 켜져 있으면 곧 다른 계정으로 다시 바뀔 수 있습니다.`
}

/** 확인 줄에 적을 계정 이름. 0.9.29 메일 앞에 이모지(시스템 기본 계정은 열쇠) @param {Pick<AccountCard, 'email' | 'system'>} card */
export function accountLabel({ email, system }) {
  const name = email ? `${mailMark(email, system)} ${email}` : tr`이메일 모름`
  return system ? tr`${name}(시스템 기본)` : name
}

/** 0.9.20 다른 컴퓨터가 전에 보낸 시스템 기본 계정 메일로 채운 값의 표시 @param {number} at @param {number} now */
export function recalledText(at, now) {
  return tr`전에 받은 값 · ${duration((now - at) / MINUTE)} 전`
}

/**
 * 다른 컴퓨터 사용량 칸의 머리 옆 글(0.9.2). 받은 값이 없거나 낡았으면 지어내지 않고 그렇다고 적는다
 * @param {RemoteUsage} remote @param {number} now @returns {string}
 */
export function remoteNote({ state, at }, now) {
  const got = at === null ? '' : tr`${duration((now - at) / MINUTE)} 전 값`
  if (state === 'ok') return got
  if (state === 'stale') return tr`${got} · 지금 값 모름`
  if (state === 'offline') return at === null ? tr`연결 안 됨` : tr`연결 안 됨 · ${got}`
  return tr`받은 사용량 없음`
}
