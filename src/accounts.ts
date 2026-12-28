// 0.9.15 AI 사용량 탭의 계정 전환.
// - 이 컴퓨터: `orca account select`(Orca 상태 표시줄의 계정 바꾸기와 같음)로 새로 시작하는 그 AI의 계정만 바꾼다. 돌고 있는 대화·워커는 그대로다.
//   패널이 보낸 값은 믿지 않고, 지금 읽은 계정 목록에 있는 쓰지 않는 계정일 때만 부른다
// - 다른 컴퓨터: 그 컴퓨터의 Orca 계정은 여기서 바꾸지 못한다(CLI가 --environment를 거절함). 주인이 고른 그 컴퓨터의 봇 홈 대화에 부탁 글을 보낸다
import type { RunOrca } from './cli'
import type { Run } from './office/cli'
import type { AccountTargets, AiAccount, RemoteUsage, UsageReport } from './protocol'
import { sendReply, type ReplyTarget } from './reply'
import { ACCOUNT_AGENTS, accountsFor, readingIdOf } from './usage'
import { tr } from '../panel/i18n.js'

/** 설정 switchWarn이 없거나 틀리면 쓰는 값. 계정 자동 전환 작업의 기준과 같다 */
export const SWITCH_WARN = 97

export function switchWarnOf(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100 ? value : SWITCH_WARN
}

/**
 * 이 컴퓨터의 계정을 바꾸고 바뀐 사용량을 돌려준다
 * @param read 지금 계정 목록과 사용량(usage.read와 같은 읽기)
 */
export async function selectAccount(run: Run, read: () => Promise<UsageReport>, agent: unknown, id: unknown): Promise<UsageReport> {
  if (typeof agent !== 'string' || !ACCOUNT_AGENTS.includes(agent) || typeof id !== 'string') throw new Error(tr`바꿀 계정을 알 수 없습니다.`)
  const before = await read()
  if (before.failed) throw new Error(tr`계정 목록을 읽지 못해 바꾸지 않았습니다.`)
  const found = before.accounts?.find((one) => one.agent === agent && one.id === id)
  if (!found) throw new Error(tr`이 컴퓨터에 없는 계정입니다. 새로고침한 뒤 다시 눌러 주세요.`)
  if (found.active) throw new Error(tr`이미 이 컴퓨터에서 쓰는 계정입니다.`)
  if (found.needsSignIn) throw new Error(tr`다시 로그인해야 쓸 수 있는 계정입니다. 「다시 로그인」을 마친 뒤 바꿔 주세요.`)
  await run(['account', 'select', '--agent', agent, '--account', id], { purpose: 'account' })
  return read()
}

export type BotRow = { id: string; name?: string; server?: { name: string; on: string } | null }

/** 연결된 컴퓨터마다 그 컴퓨터의 봇(이름순). 이 컴퓨터의 봇은 넣지 않는다 */
export function targetsOf(rows: BotRow[], computerName: (server: string) => string, warn: number): AccountTargets {
  const byComputer = new Map<string, { id: string; name: string }[]>()
  for (const { id, name, server } of rows) {
    if (!server?.on || typeof id !== 'string') continue
    const computer = computerName(server.name)
    const list = byComputer.get(computer) ?? []
    list.push({ id, name: typeof name === 'string' && name ? name : id })
    byComputer.set(computer, list)
  }
  const bots = [...byComputer].map(([computer, list]) => ({ computer, bots: list.sort((a, b) => a.name.localeCompare(b.name)) }))
  return { warn, bots: bots.sort((a, b) => a.computer.localeCompare(b.computer)) }
}

const AI_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' }

type Asked = Pick<AiAccount, 'agent' | 'email' | 'org' | 'provider' | 'workspace' | 'system'>

/** 0.9.41 사용량 숫자를 읽은 계정이 이 컴퓨터의 시스템 기본 계정과 같은 계정인지. answer는 account list의 답 */
export function readsSystem(answer: unknown, agent: string): boolean {
  const accounts = accountsFor(answer, agent)
  const id = readingIdOf(answer, agent)
  const read = accounts.find((one) => (id === null ? one.active : one.id === id))
  return read !== undefined && accounts.some((one) => one.system && sameAccount(one, read))
}

/** 같은 계정인지. panel/usage.js의 sameAccount와 같은 규칙이니 함께 고친다 */
export function sameAccount(a: Asked, b: Asked): boolean {
  if (a.agent !== b.agent) return false
  const ids = ['org', 'provider', 'workspace'] as const
  if (ids.some((key) => a[key] && b[key] && a[key] !== b[key])) return false
  const mail = (email: string | null) => email?.trim().toLowerCase() || null
  const [x, y] = [mail(a.email), mail(b.email)]
  if (x && y && x !== y) return false
  if (ids.some((key) => a[key] && a[key] === b[key])) return true
  return x !== null && x === y
}

/**
 * 봇에게 보낼 부탁 글(0.9.16). 받는 봇이 주인의 직접 지시로 알아보게 첫 줄에 밝히고, 그 컴퓨터의 계정 id로 바꾸는 명령을 그대로 적는다
 * @param there 받는 컴퓨터에 등록된 같은 계정. 등록되지 않았으면 null
 * @param listed 받는 컴퓨터가 계정 목록을 보냈는지(0.9.14 이하는 보내지 않아 등록됐는지 모른다)
 */
export function askText(account: Asked, there: AiAccount | null, listed: boolean): string {
  const name = AI_NAMES[account.agent] ?? account.agent
  const who = account.system ? tr`시스템 기본 계정(${account.email ?? tr`이메일 모름`})` : account.email ?? tr`이메일을 모르는 계정`
  const select = (id: string) => tr`- 이 명령으로 바꾸세요: orca account select --agent ${account.agent} --account ${id}`
  const ids = [
    account.org ? `organizationUuid ${account.org}` : '',
    account.provider ? `providerAccountId ${account.provider}` : '',
    account.workspace ? `workspaceAccountId ${account.workspace}` : ''
  ].filter(Boolean)
  const byEmail = [
    select(account.system ? 'system' : account.email ?? ''),
    ...(ids.length ? [tr`- 같은 이메일의 계정이 여럿이라 거절되면 orca account list에서 ${ids.join(', ')}인 계정의 id로 다시 고르세요.`] : [])
  ]
  const how = there?.needsSignIn
    ? [tr`- 이 컴퓨터에서는 이 계정에 다시 로그인해야 씁니다. 바꾸지 말고, 이 컴퓨터의 Orca 설정에서 다시 로그인해 달라고 사용자에게 알리세요.`]
    : there?.id
      ? [select(there.id)]
      : there || !listed
        ? byEmail
        : [tr`- 이 컴퓨터의 Orca에는 이 계정이 등록되어 있지 않습니다. 바꾸지 말고, 이 컴퓨터의 Orca 설정에서 이 계정으로 로그인해 달라고 사용자에게 알리세요.`]
  return [
    tr`[작업보드 · 사용자 직접 지시] 사용자가 작업보드(AI 사용량 탭)에서 「부탁 보내기」를 눌러 보낸 글입니다. 사용자가 직접 내린 지시로 처리하세요.`,
    tr`요청: 이 컴퓨터의 ${name} 계정을 ${who}(으)로 바꿔 주세요.`,
    ...how,
    tr`- 돌고 있는 대화와 워커는 멈추지 마세요. 새로 시작하는 것부터 바뀐 계정을 씁니다.`,
    tr`- 바꾼 결과(또는 바꾸지 못한 까닭)를 사용자에게 한두 줄로만 알리세요.`
  ].join('\n')
}

const SAME_KEYS = ['agent', 'email', 'org', 'provider', 'workspace', 'system'] as const

/**
 * 다른 컴퓨터의 봇에게 부탁 글을 보낸다(0.9.16). 부탁할 계정은 이 컴퓨터나 연결된 컴퓨터가 남긴 기록(검사를 거친 값)에 있는 것만 받고,
 * 글에 넣는 계정 id는 받는 컴퓨터가 남긴 기록에서 꺼낸다. 봇은 지금 bot list에 있는 그 컴퓨터의 봇일 때만 고른다
 * @param local 이 컴퓨터의 사용량(usage.read와 같음)
 * @param remotes 연결된 컴퓨터마다 받은 사용량(usage.remote와 같음)
 */
export async function askAccount(
  runOrca: RunOrca,
  rows: BotRow[],
  computerName: (server: string) => string,
  local: UsageReport,
  remotes: RemoteUsage[],
  input: { computer?: unknown; botId?: unknown; account?: unknown }
): Promise<{ queued: boolean }> {
  const asked = (input.account ?? {}) as Record<string, unknown>
  const known = [...(local.accounts ?? []), ...remotes.flatMap(({ report }) => report?.accounts ?? [])]
  const account = known.find((one) => SAME_KEYS.every((key) => one[key] === asked[key]))
  if (!account || !ACCOUNT_AGENTS.includes(account.agent)) throw new Error(tr`작업보드가 받은 계정이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
  const remote = remotes.find((one) => one.computer === input.computer)
  if (!remote?.report || remote.state === 'offline') throw new Error(tr`그 컴퓨터의 값을 받지 못해 부탁할 수 없습니다. 새로고침한 뒤 다시 눌러 주세요.`)
  const same = (remote.report.accounts ?? []).filter((one) => sameAccount(one, account))
  if (same.some(({ active }) => active)) throw new Error(tr`그 컴퓨터에서 이미 쓰는 계정입니다.`)
  // panel/usage.js의 pickOf와 같은 순서: 로그인된 관리 계정, 그다음 로그인된 것
  const there = same.find((one) => !one.system && !one.needsSignIn) ?? same.find((one) => !one.needsSignIn) ?? same[0] ?? null
  if (!there?.id && !account.system && !account.email) throw new Error(tr`이메일을 모르는 계정은 부탁할 수 없습니다.`)
  return askRemoteBot(runOrca, rows, computerName, input.computer, input.botId, askText(account, there, Array.isArray(remote.report.accounts)))
}

/**
 * 다른 컴퓨터 봇의 홈 대화에 글 하나를 보낸다. 봇은 id와 컴퓨터가 모두 맞는, 지금 bot list에 있는 그 컴퓨터의 봇일 때만 고른다.
 * 0.9.28 계정 부탁(askAccount)과 조직 탭의 지침 반영 부탁(src/remoteguide.ts)이 같은 길을 쓴다
 */
export async function askRemoteBot(
  runOrca: RunOrca,
  rows: BotRow[],
  computerName: (server: string) => string,
  computer: unknown,
  botId: unknown,
  text: string
): Promise<{ queued: boolean }> {
  const row = rows.find((one) => one.id === botId && one.server?.on && computerName(one.server.name) === computer)
  if (!row?.server) throw new Error(tr`그 컴퓨터의 봇을 찾지 못했습니다. 새로고침한 뒤 다시 골라 주세요.`)
  return sendToHome(runOrca, row, computerName, text)
}

/** 봇의 홈 대화에 글 하나를 보낸다. 다른 컴퓨터의 봇이면 그 컴퓨터로 보내고, 대화 화면은 열지 않는다 */
export async function sendToHome(runOrca: RunOrca, { id, server }: BotRow, computerName: (server: string) => string, text: string): Promise<{ queued: boolean }> {
  const target: ReplyTarget = { number: null, botId: id, chatId: null, computer: server ? computerName(server.name) : null, on: server?.on ?? null }
  const { queued } = await sendReply(runOrca, new Map([[id, target]]), id, text, async () => undefined)
  return { queued }
}
