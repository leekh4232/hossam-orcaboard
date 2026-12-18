// 0.9.15 AI 사용량 탭의 계정 전환.
// - 이 컴퓨터: `orca account select`(Orca 상태 표시줄의 계정 바꾸기와 같음)로 새로 시작하는 그 AI의 계정만 바꾼다. 돌고 있는 대화·워커는 그대로다.
//   패널이 보낸 값은 믿지 않고, 지금 읽은 계정 목록에 있는 쓰지 않는 계정일 때만 부른다
// - 다른 컴퓨터: 그 컴퓨터의 Orca 계정은 여기서 바꾸지 못한다(CLI가 --environment를 거절함). 주인이 고른 그 컴퓨터의 봇 홈 대화에 부탁 글을 보낸다
import type { RunOrca } from './cli'
import type { Run } from './office/cli'
import type { AccountTargets, AiAccount, RemoteUsage, UsageReport } from './protocol'
import { sendReply, type ReplyTarget } from './reply'
import { ACCOUNT_AGENTS } from './usage'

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
  if (typeof agent !== 'string' || !ACCOUNT_AGENTS.includes(agent) || typeof id !== 'string') throw new Error('바꿀 계정을 알 수 없습니다.')
  const before = await read()
  if (before.failed) throw new Error('계정 목록을 읽지 못해 바꾸지 않았습니다.')
  const found = before.accounts?.find((one) => one.agent === agent && one.id === id)
  if (!found) throw new Error('이 컴퓨터에 없는 계정입니다. 새로고침한 뒤 다시 눌러 주세요.')
  if (found.active) throw new Error('이미 이 컴퓨터에서 쓰는 계정입니다.')
  if (found.needsSignIn) throw new Error('다시 로그인해야 쓸 수 있는 계정입니다. Orca 설정에서 로그인한 뒤 바꿔 주세요.')
  await run(['account', 'select', '--agent', agent, '--account', id], { purpose: 'account' })
  return read()
}

type BotRow = { id: string; name?: string; server?: { name: string; on: string } | null }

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

/** 봇에게 보낼 부탁 글. 계정을 이메일로 고르되, 같은 이메일이 둘이면 원본 계정 id로 고르게 한다 */
export function askText(account: Asked): string {
  const name = AI_NAMES[account.agent] ?? account.agent
  const who = account.system ? `시스템 기본 계정(${account.email ?? '이메일 모름'})` : account.email ?? ''
  const ids = [
    account.org ? `organizationUuid ${account.org}` : '',
    account.provider ? `providerAccountId ${account.provider}` : '',
    account.workspace ? `workspaceAccountId ${account.workspace}` : ''
  ].filter(Boolean)
  const target = account.system ? 'system' : account.email ?? ''
  return [
    `주인이 작업보드(AI 사용량 탭)에서 이 컴퓨터의 ${name} 계정을 ${who}(으)로 바꿔 달라고 요청했습니다.`,
    `- 지금 이 명령으로 바꾸세요: orca account select --agent ${account.agent} --account ${target}`,
    ...(ids.length ? [`- 같은 이메일의 계정이 여럿이라 거절되면 orca account list에서 ${ids.join(', ')}인 계정의 id로 다시 고르세요.`] : []),
    '- 돌고 있는 대화와 워커는 멈추지 마세요. 새로 시작하는 것부터 바뀐 계정을 씁니다.',
    '- 바꾼 결과(또는 바꾸지 못한 까닭)를 주인에게 한두 줄로만 알리세요.'
  ].join('\n')
}

const SAME_KEYS = ['agent', 'email', 'org', 'provider', 'workspace', 'system'] as const

/**
 * 다른 컴퓨터의 봇에게 부탁 글을 보낸다. 글에 넣는 계정 값은 패널이 보낸 것이 아니라 그 컴퓨터가 남긴 기록(검사를 거친 값)에서 꺼낸다.
 * 봇은 지금 bot list에 있는 그 컴퓨터의 봇일 때만 고른다
 * @param remotes 연결된 컴퓨터마다 받은 사용량(usage.remote와 같음)
 */
export async function askAccount(
  runOrca: RunOrca,
  rows: BotRow[],
  computerName: (server: string) => string,
  remotes: RemoteUsage[],
  input: { computer?: unknown; botId?: unknown; account?: unknown }
): Promise<{ queued: boolean }> {
  const asked = (input.account ?? {}) as Record<string, unknown>
  const known = remotes.find((one) => one.computer === input.computer)?.report?.accounts ?? []
  const account = known.find((one) => SAME_KEYS.every((key) => one[key] === asked[key]))
  if (!account || !ACCOUNT_AGENTS.includes(account.agent)) throw new Error('그 컴퓨터에서 받은 계정이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.')
  if (account.active) throw new Error('그 컴퓨터에서 이미 쓰는 계정입니다.')
  if (!account.system && !account.email) throw new Error('이메일을 모르는 계정은 부탁할 수 없습니다.')
  const row = rows.find((one) => one.id === input.botId && one.server?.on && computerName(one.server.name) === input.computer)
  if (!row?.server) throw new Error('그 컴퓨터의 봇을 찾지 못했습니다. 새로고침한 뒤 다시 골라 주세요.')
  const key = 'account.ask'
  const target: ReplyTarget = { number: null, botId: row.id, chatId: null, computer: String(input.computer), on: row.server.on }
  const sent = await sendReply(runOrca, new Map([[key, target]]), key, askText(account), async () => undefined)
  return { queued: sent.queued }
}
