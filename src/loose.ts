// 항목 없는 대화와 워커의 대시보드 자료. 항목 기록이 없으므로 Orca가 주는 것만 담는다.
// - 워커: 맡긴 시각(dispatch createdAt)과 끝난 시각(completedAt). 실제로 일한 시간은 Orca가 주지 않아 지난 시간만 안다
// - 대화: 일을 시작한 시각을 주지 않는다. agent list의 updatedAt은 활동할 때마다 바뀌는 마지막 활동 시각이다
import { chatWorkTitle, readOrigin, type LooseTask } from './board'
import type { RunOrca } from './cli'
import { buildDetail, type createWorkerReader, type WorkerRun } from './detail'
import type { LooseDetail, OpenTask, TaskDetail } from './protocol'
import { workerPages } from './workers'
import { tr } from '../panel/i18n.js'

type Agent = { orcaSessionId?: string | null; state?: string; updatedAt?: number | null; lastAssistantMessage?: string | null }
type Chat = { id: string; title: string | null; lastAsked?: string | null; lastSaid?: string | null; lastActivityAt?: number | null }
type Row = { dispatchId: string; taskId?: string | null }

/** 대화가 맡긴 워커를 찾을 때 보는, 최근에 맡긴 워커 수 */
const RECENT = 100
const SAID_CHARS = 400
const STATES: Record<string, LooseDetail['state']> = { working: 'working', blocked: 'check', waiting: 'check', done: 'idle' }

/** 대화와 보고에 적힌 메일 주소는 대시보드에 옮기지 않는다 */
export const hideMail = (text: string) => text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, tr`(메일 주소)`)

const sameId = (id: string | null | undefined, other: string | null) => !!id && !!other && id.toLowerCase() === other.toLowerCase()

function cleanRun(run: WorkerRun): WorkerRun {
  const { report, note } = run
  return {
    ...run,
    title: hideMail(run.title),
    report: report && { subject: hideMail(report.subject), body: hideMail(report.body) },
    note: note && { ...note, text: hideMail(note.text) }
  }
}

/** 항목이 없어 모르는 칸을 비운 작업 */
function blankTask({ id, title, labels, ai }: LooseTask): OpenTask {
  return {
    id, title: hideMail(title), labels, ai, status: 'in_progress', number: 0,
    steps: [], eta: { kind: 'unknown' }, lateMinutes: null, minutes: null,
    waitsOn: null, question: null, askedAt: null, answeredAt: null, answerAt: null, askKey: null, answered: false,
    replyBlocked: null, chatAt: { kind: 'none' }, workers: [], after: [], members: [], extras: [], ownStatus: null, closed: false, rep: null
  }
}

export function createLooseReader(runOrca: RunOrca, readWorkers: ReturnType<typeof createWorkerReader>) {
  /** 마지막으로 제대로 읽은 것. 끊기거나 지워져 다시 읽지 못해도 보인다 */
  const last = new Map<string, TaskDetail>()
  // 워커를 맡긴 대화는 바뀌지 않는다
  const origins = new Map<string, Awaited<ReturnType<typeof readOrigin>>>()

  /** 이 대화가 오늘 맡겼거나 아직 일하는 워커. 항목에 이어진 워커는 그 항목의 대시보드에 있어 뺀다 */
  async function assigned({ chatId, on }: LooseTask, now: number, signal?: AbortSignal) {
    const rows: Row[] = []
    for await (const page of workerPages<Row>(runOrca, on, signal)) {
      rows.push(...page)
      if (rows.length >= RECENT) break
    }
    const queue = rows.slice(0, RECENT).values()
    const links: { kind: string; ref: string }[] = []
    let unread = false
    const look = async () => {
      for (const { dispatchId: ref, taskId = null } of queue) {
        try {
          if (!origins.has(ref)) origins.set(ref, await readOrigin(runOrca, { dispatchId: ref, taskId }, on, signal))
        } catch {
          unread = true
        }
        const origin = origins.get(ref)
        if (origin && !origin.itemed && sameId(origin.chatId, chatId)) links.push({ kind: 'dispatch', ref })
      }
    }
    await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(look))
    const read = await readWorkers('', links, new Map(), on, !on.length, signal)
    const today = new Date(now).setHours(0, 0, 0, 0)
    const runs = read.runs.filter(({ outcome, startedAt, endedAt }) => outcome === 'running' || Math.max(startedAt ?? 0, endedAt ?? 0) >= today)
    return { runs, unread: unread || read.unread }
  }

  /** 이 일의 워커. 워커면 자기 하나, 대화면 맡긴 것들 */
  async function runs(loose: LooseTask, now: number, signal?: AbortSignal) {
    const ref = /^worker:(.+)$/.exec(loose.id)?.[1]
    const read = ref
      ? await readWorkers('', [{ kind: 'dispatch', ref, title: loose.title }], new Map(), loose.on, !loose.on.length, signal)
      : await assigned(loose, now, signal)
    return { ...read, runs: read.runs.map(cleanRun) }
  }

  async function agentsOn(on: string[], signal?: AbortSignal) {
    const { agents } = (await runOrca(['agent', 'list', ...on], signal)) as { agents: Agent[] }
    return agents
  }

  function live(agent: Agent | undefined): Pick<LooseDetail, 'state' | 'activeAt' | 'said'> {
    const said = agent?.lastAssistantMessage?.trim()
    return {
      state: STATES[agent?.state ?? ''] ?? 'unknown',
      activeAt: agent?.updatedAt ?? null,
      said: said ? hideMail(said.length > SAID_CHARS ? `${said.slice(0, SAID_CHARS)}…` : said) : null
    }
  }

  async function readWorker(loose: LooseTask, now: number, signal?: AbortSignal) {
    const [{ runs: found, unread }, agents] = await Promise.all([runs(loose, now, signal), agentsOn(loose.on, signal).catch(() => [])])
    const run = found[0]
    const running = run?.outcome === 'running'
    const agent = run?.sessionId ? agents.find(({ orcaSessionId }) => sameId(orcaSessionId, run.sessionId)) : undefined
    const seen = live(unread || running ? agent : undefined)
    const detail: LooseDetail = {
      kind: 'worker',
      ...seen,
      state: unread || running ? seen.state : 'ended',
      outcome: unread || running ? null : run.outcome,
      note: run?.note ?? null,
      stale: false
    }
    return { detail, runs: found, unread, failed: unread, title: unread ? loose.title : run.title, startedAt: run?.startedAt ?? null, closedAt: unread || running ? null : run.endedAt }
  }

  async function readChat(loose: LooseTask, now: number, signal?: AbortSignal) {
    const chatsOf = async () => ((await runOrca(['bot', 'chats', '--bot', loose.botId ?? '', ...loose.on], signal)) as { chats: Chat[] }).chats
    const [agents, chats, workers] = await Promise.allSettled([agentsOn(loose.on, signal), chatsOf(), runs(loose, now, signal)])
    const chat = chats.status === 'fulfilled' ? chats.value.find(({ id }) => sameId(id, loose.chatId)) : undefined
    const agent = agents.status === 'fulfilled' ? agents.value.find(({ orcaSessionId }) => sameId(orcaSessionId, loose.chatId)) : undefined
    const seen = live({ ...agent, lastAssistantMessage: agent?.lastAssistantMessage ?? chat?.lastSaid })
    // 닫은 대화는 bot chats에 나오지 않는다
    const gone = chats.status === 'fulfilled' && !chat
    const detail: LooseDetail = {
      kind: 'chat',
      ...seen,
      state: gone ? 'ended' : seen.state,
      activeAt: seen.activeAt ?? chat?.lastActivityAt ?? null,
      outcome: null,
      note: null,
      stale: false
    }
    const { runs: found, unread } = workers.status === 'fulfilled' ? workers.value : { runs: [], unread: true }
    return { detail, runs: found, unread, failed: agents.status === 'rejected' || chats.status === 'rejected', title: chat ? chatWorkTitle(chat) : loose.title, startedAt: null, closedAt: null }
  }

  async function read(loose: LooseTask, now: number, signal?: AbortSignal): Promise<TaskDetail> {
    const { detail, runs: found, unread, failed, title, startedAt, closedAt } = await (loose.id.startsWith('worker:') ? readWorker : readChat)(loose, now, signal)
    signal?.throwIfAborted()
    const before = last.get(loose.id)
    // 닫힌 대화는 마지막 말과 활동 시각도 함께 사라져, 앞서 읽은 것을 이어 보인다
    if (before?.loose && (failed || (detail.kind === 'chat' && detail.state === 'ended'))) {
      if (failed) return { ...before, loose: { ...before.loose, stale: true } }
      return { ...before, readAt: now, loose: { ...before.loose, state: 'ended' } }
    }
    const built = buildDetail(blankTask({ ...loose, title }), null, [], found, closedAt ?? now, closedAt)
    const result: TaskDetail = { ...built, startedAt, loose: { ...detail, stale: failed }, workersUnread: unread }
    if (!failed) last.set(loose.id, result)
    return result
  }

  return { read, runs }
}
