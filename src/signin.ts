// AI 사용량 탭의 계정 추가·다시 로그인·삭제. 이 컴퓨터의 계정만 다룬다(orca account는 --environment를 거절함).
// - 로그인은 Orca 터미널에서 `orca account add`로 한다. 로그인 주소와 코드는 그 터미널에만 보이고, 여기서는 터미널 글을 읽지 않는다
// - Orca에는 다시 로그인만 하는 명령이 없다(1.4.320). 이미 등록된 계정을 add로 다시 넣으면
//   Claude는 「already added」로 거절하고, Codex는 같은 계정을 하나 더 만들어 그 계정을 바로 고른다.
//   그래서 Claude는 지운 뒤 추가하고, Codex는 추가한 뒤 옛 등록을 지운다
// - 끝났는지는 터미널이 닫혔는지로, 됐는지는 계정 목록에 새 id가 생겼는지로 안다
import { sameAccount } from './accounts'
import type { Busy } from './busy'
import type { Run } from './office/cli'
import type { AiAccount, UsageReport } from './protocol'
import { ACCOUNT_AGENTS } from './usage'
import { tr } from '../panel/i18n.js'

/** Codex 기기 코드의 유효 시간과 같다 */
export const SIGN_IN_LIMIT_MS = 15 * 60_000
/** `terminal wait` 한 번. office/cli.ts의 실행 제한(30초)보다 짧아야 한다 */
const WAIT_MS = 20_000

export type SignInState = {
  phase: 'idle' | 'starting' | 'waiting'
  agent: string | null
  result: { ok: boolean; text: string; at: number } | null
}

export type SignInDeps = {
  run: Run
  /** usage.read와 같은 읽기 */
  read: () => Promise<UsageReport>
  busy: Pick<Busy, 'run'>
  changed: (state: SignInState) => void
  now: () => number
  sleep: (ms: number) => Promise<void>
  platform: string
}

type Job = { cancelled: boolean; stopped: Promise<'cancelled'>; stop: () => void }
type End = 'ended' | 'cancelled' | 'timeout'
type Workspace = { hostId?: string; path?: string; isActive?: boolean; isArchived?: boolean; address?: { worktree?: string } }

const nameOf = (agent: string) => (agent === 'codex' ? 'Codex' : 'Claude')
const mailOf = ({ email }: AiAccount) => email ?? tr`이메일을 모르는 계정`

/** 지금 읽은 목록에 있는, Orca에 등록한 계정. 시스템 기본 로그인은 지우거나 다시 로그인할 대상이 아니다 */
function managedOf(report: UsageReport, agent: unknown, id: unknown): AiAccount & { id: string } {
  if (report.failed) throw new Error(tr`계정 목록을 읽지 못해 시작하지 않았습니다. 새로고침한 뒤 다시 눌러 주세요.`)
  const found = report.accounts?.find((one) => one.agent === agent && one.id === id)
  if (found?.system) throw new Error(tr`시스템 기본 로그인은 여기서 지우거나 다시 로그인할 수 없습니다.`)
  if (!found?.id) throw new Error(tr`이 컴퓨터에 없는 계정입니다. 새로고침한 뒤 다시 눌러 주세요.`)
  return { ...found, id: found.id }
}

const remove = (run: Run, { agent, id }: { agent: string; id: string }) => run(['account', 'rm', '--agent', agent, '--account', id], { purpose: 'account-manage' })

/** 확인을 받은 계정 하나를 지우고 바뀐 사용량을 돌려준다 */
export async function removeAccount(run: Run, read: () => Promise<UsageReport>, agent: unknown, id: unknown): Promise<UsageReport> {
  await remove(run, managedOf(await read(), agent, id))
  return read()
}

/** 터미널에 넣는 명령. 정해 둔 글만 쓰고 받은 값을 이어 붙이지 않는다. 명령이 끝나면 터미널도 끝난다 */
export function signInCommand(agent: string, platform: string): string[] {
  const add = `orca account add --agent ${agent === 'codex' ? 'codex' : 'claude'}`
  return platform === 'win32' ? ['--shell', 'cmd.exe', '--command', `${add} & exit`] : ['--command', `exec ${add}`]
}

/** 로그인 터미널을 열 작업 공간. 지금 보고 있는 이 컴퓨터의 것, 없으면 이 컴퓨터의 아무 것 */
async function findWorkspace(run: Run): Promise<string> {
  const { worktrees = [] } = (await run(['worktree', 'ps', '--limit', '500'])) as { worktrees?: Workspace[] }
  // WSL 폴더에서 추가하면 WSL 쪽 계정으로 등록된다
  const here = worktrees.filter(({ hostId, path, isArchived, address }) => hostId === 'local' && !isArchived && address?.worktree && !path?.startsWith('\\\\'))
  const found = (here.find(({ isActive }) => isActive) ?? here[0])?.address?.worktree
  if (!found) throw new Error(tr`로그인 터미널을 열 작업 공간이 이 컴퓨터에 없습니다.`)
  return found
}

export function createSignIn(deps: SignInDeps) {
  const { run, read, now } = deps
  const state: SignInState = { phase: 'idle', agent: null, result: null }
  let job: Job | null = null

  function change(more: Partial<SignInState>) {
    Object.assign(state, more)
    deps.changed({ ...state })
  }

  /** 새로 등록된 계정. 목록을 읽지 못했으면 없는 것으로 본다(report.failed로 가린다) */
  async function addedSince(known: Set<string | null>, agent: string) {
    const report = await read()
    const added = report.failed ? undefined : report.accounts?.find((one) => one.agent === agent && !one.system && !known.has(one.id))
    return { report, added }
  }

  async function waitForEnd(mine: Job, terminal: string, isAdded: () => Promise<boolean>): Promise<End> {
    const deadline = now() + SIGN_IN_LIMIT_MS
    let quick = 0
    while (now() < deadline) {
      const from = now()
      const seen = await Promise.race([
        mine.stopped,
        run(['terminal', 'wait', '--terminal', terminal, '--for', 'exit', '--timeout-ms', String(WAIT_MS)], { purpose: 'account-manage' }).then(
          (answer) => ((answer as { wait?: { satisfied?: boolean } }).wait?.satisfied ? 'ended' : 'open'),
          () => 'open'
        )
      ])
      if (seen === 'cancelled' || seen === 'ended') return seen
      if (await isAdded()) return 'ended'
      // 기다리지 않고 바로 돌아온 답이 이어지면 터미널이 이미 없어진 것이다
      quick = now() - from < WAIT_MS / 2 ? quick + 1 : 0
      if (quick >= 3) return 'ended'
      if (quick) await deps.sleep(1_000)
    }
    return 'timeout'
  }

  /** 로그인 때문에 쓰는 계정이 바뀌었으면 되돌린다. 되돌리지 못하면 알릴 글 */
  async function restore(report: UsageReport, agent: string, id: string | null): Promise<string> {
    const target = report.accounts?.find((one) => one.agent === agent && one.id === id)
    if (!target?.id || target.active) return ''
    return run(['account', 'select', '--agent', agent, '--account', target.id], { purpose: 'account' }).then(
      () => '',
      () => tr` 쓰던 계정으로 되돌리지 못했으니 「바꾸기」로 골라 주세요.`
    )
  }

  async function work(mine: Job, agent: string, id: string | null): Promise<{ ok: boolean; text: string }> {
    const before = await read()
    if (before.failed) throw new Error(tr`계정 목록을 읽지 못해 시작하지 않았습니다. 새로고침한 뒤 다시 눌러 주세요.`)
    const old = id === null ? null : managedOf(before, agent, id)
    const known = new Set((before.accounts ?? []).filter((one) => one.agent === agent).map((one) => one.id))
    const using = before.accounts?.find((one) => one.agent === agent && one.active)?.id ?? null
    const workspace = await findWorkspace(run)
    const removeFirst = old !== null && agent === 'claude'
    const lost = removeFirst ? tr` ${mailOf(old)} 계정은 목록에서 빠졌습니다. 「계정 추가」로 로그인하면 다시 들어옵니다.` : ''
    if (mine.cancelled) return { ok: false, text: tr`로그인을 취소했습니다.` }
    if (removeFirst) await remove(run, old)

    let end: End
    try {
      const opened = (await run(['terminal', 'create', '--worktree', workspace, '--title', tr`OrcaBoard 로그인`, '--focus', ...signInCommand(agent, deps.platform)], {
        purpose: 'account-manage'
      })) as { terminal: { handle: string } }
      change({ phase: 'waiting' })
      const { handle } = opened.terminal
      end = await waitForEnd(mine, handle, async () => (await addedSince(known, agent)).added !== undefined)
      // 닫으면 Orca CLI가 하던 로그인을 정리한다
      if (end !== 'ended') await run(['terminal', 'close', '--terminal', handle], { purpose: 'account-manage' }).catch(() => undefined)
    } catch (error) {
      return { ok: false, text: tr`로그인 터미널을 열지 못했습니다. (${(error as Error).message})${lost}` }
    }

    let { report, added } = await addedSince(known, agent)
    if (report.failed) {
      await deps.sleep(1_000)
      ;({ report, added } = await addedSince(known, agent))
    }
    if (report.failed && end === 'ended') {
      return { ok: false, text: tr`로그인 창은 닫혔지만 계정 목록을 읽지 못해 로그인됐는지 확인하지 못했습니다. 새로고침한 뒤 목록에 계정이 있는지 보고, 없을 때만 다시 로그인해 주세요.` }
    }
    if (!added?.id) {
      const why = {
        cancelled: tr`로그인을 취소했습니다.`,
        timeout: tr`${SIGN_IN_LIMIT_MS / 60_000}분 안에 끝나지 않아 로그인을 멈췄습니다.`,
        ended: tr`로그인을 마치지 못했습니다. 로그인 창을 닫았거나 로그인에 실패했거나${old ? '' : tr`, 이미 등록된 계정일 때`} 이렇게 끝납니다.`
      }[end]
      return { ok: false, text: `${why}${lost}` }
    }

    const same = old !== null && sameAccount(old, added)
    if (old && same && !removeFirst) {
      const kept = await remove(run, old).then(
        () => false,
        () => true
      )
      if (kept) return { ok: false, text: tr`${mailOf(added)} 계정에 다시 로그인했지만 옛 등록을 지우지 못해 같은 계정이 두 개입니다. 「계정 삭제」로 하나를 지워 주세요.` }
    }
    const note = await restore(report, agent, same && using === old.id ? added.id : using)
    if (old && !same) {
      return { ok: false, text: tr`다른 계정(${mailOf(added)})으로 로그인해 새 계정으로 추가했습니다.${lost || tr` ${mailOf(old)} 계정은 그대로입니다.`}${note}` }
    }
    const twin = !old && before.accounts?.some((one) => !one.system && sameAccount(one, added))
    const done = old ? tr`계정에 다시 로그인했습니다.` : tr`계정을 추가했습니다.`
    return { ok: true, text: `${nameOf(agent)} ${mailOf(added)} ${done}${twin ? tr` 이미 등록된 계정이라 같은 계정이 두 개가 됐습니다.` : ''}${note}` }
  }

  return {
    read: () => ({ ...state }),
    /** 로그인을 시작하고 바로 답한다. id가 있으면 그 계정에 다시 로그인한다. 진행과 결과는 changed로 알린다 */
    async start(agent: unknown, id: unknown) {
      if (typeof agent !== 'string' || !ACCOUNT_AGENTS.includes(agent)) throw new Error(tr`이 AI의 계정은 여기서 추가할 수 없습니다.`)
      if (job) throw new Error(tr`다른 로그인이 진행 중입니다.`)
      let stop = () => {}
      const stopped = new Promise<'cancelled'>((resolve) => (stop = () => resolve('cancelled')))
      const mine: Job = (job = { cancelled: false, stopped, stop })
      change({ phase: 'starting', agent, result: null })
      // 플러그인 업데이트가 worker를 다시 켜면 결과를 잃으므로 끝날 때까지 미루게 한다
      void deps.busy
        .run(() => work(mine, agent, typeof id === 'string' ? id : null))
        .catch((error: Error) => ({ ok: false, text: error.message }))
        .then((result) => {
          job = null
          change({ phase: 'idle', result: { ...result, at: now() } })
        })
      return null
    },
    async cancel() {
      if (job) {
        job.cancelled = true
        job.stop()
      }
      return null
    },
    /** 로그인이 쓰는 계정과 목록을 바꾸는 동안에는 다른 계정 작업을 받지 않는다 */
    assertIdle() {
      if (job) throw new Error(tr`로그인이 끝난 뒤 다시 눌러 주세요.`)
    }
  }
}

/** 이 컴퓨터에서 지금 일하거나 답을 기다리는 그 AI의 대화·워커 수. 어느 계정을 쓰는지는 Orca가 알려 주지 않는다. 읽지 못하면 null */
export async function countRunning(run: (args: string[]) => Promise<unknown>): Promise<Record<string, number> | null> {
  try {
    const { agents, truncated } = (await run(['agent', 'list'])) as { agents: { agent?: string | null; state?: string; hostId?: string }[]; truncated?: boolean }
    if (truncated) return null
    const live = agents.filter(({ state, hostId }) => hostId === 'local' && state !== 'done')
    return Object.fromEntries(ACCOUNT_AGENTS.map((name) => [name, live.filter(({ agent }) => agent === name).length]))
  } catch {
    return null
  }
}
