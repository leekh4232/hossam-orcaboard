// 작업 하나의 타임라인, 주요 이슈, 맡긴 워커를 정리한다. 읽기 명령만 쓴다.
import type { RunOrca } from './cli'
import type { Entry, Issue, OpenTask, Outcome, TaskDetail } from './protocol'
import { firstLine, lastSteps, minutesIn, parseSteps, stepSpans, stepTimes, WORKING, type ItemEvent } from './steps'
import { tr, words } from '../panel/i18n.js'

/** 워커에게 맡긴 일 하나. 같은 워커에게 이어서 맡긴 일은 따로 센다 */
export type WorkerRun = {
  id: string
  title: string
  model: string | null
  agent: string | null
  /** Orca 세션 id. 대화 기록 파일의 id와는 다르다 */
  sessionId: string | null
  /** 이 컴퓨터에서 일했는지 */
  here: boolean
  /** 일한 작업 공간의 id(「저장소 id::폴더」나 「folder:…」). 모르면 null */
  workspace: string | null
  /** 아직 닫히지 않은 터미널 워커의 핸들. 대화형 워커이거나 터미널을 정리했으면 null */
  terminal: string | null
  /** 다른 작업에도 연결된 일인지 */
  shared: boolean
  /** 워커 기록을 읽지 못했으면 null */
  startedAt: number | null
  endedAt: number | null
  outcome: Outcome
  report: { subject: string; body: string } | null
  /** 워커가 스스로 남긴 진행 메모(task-update --note) */
  note?: { text: string; at: number | null } | null
}

export type DispatchLink = { kind: string; ref: string; latest?: string | null; title?: string | null }

/** dispatch id마다 그 일이 연결된 항목의 uid */
export type Owners = Map<string, Set<string>>

const MINUTE = 60_000
const STATUS: Record<string, string> = words({
  planned: '시작 전',
  in_progress: '진행 중',
  waiting: '기다리는 중',
  needs_you: '답을 기다림',
  done: '끝남',
  canceled: '취소'
}, '상태')

type Ask = { context?: string; questions?: { prompt?: string }[] }
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** 한 줄이면 제목만, 더 있으면 전문도 함께 */
function folded(full: string): { title: string; text: string | null } {
  const title = firstLine(full) || tr`내용 없음`
  return { title, text: full.trim() === title ? null : full.trim() || null }
}

function stepEntries(events: ItemEvent[]): Entry[] {
  const estimates = new Map<string, { name: string; estimate: number | null }>()
  for (const { data, kind } of events) {
    const fields = data.fields as { description?: { to?: unknown } } | undefined
    const written = kind === 'made' ? data.description : fields?.description?.to
    if (typeof written !== 'string') continue
    for (const step of parseSteps(written)) estimates.set(step.key, step)
  }
  const entries: Entry[] = []
  for (const [key, { startedAt, endedAt, doneAt }] of stepTimes(events)) {
    const { name, estimate } = estimates.get(key) ?? { name: key, estimate: null }
    if (startedAt !== null) {
      entries.push({ kind: 'step_start', of: key, at: startedAt, title: name, text: null, estimate })
    }
    if (doneAt !== null) {
      const known = startedAt !== null && endedAt !== null
      const minutes = known ? minutesIn(events, WORKING, startedAt, endedAt) : null
      entries.push({ kind: 'step_done', of: key, at: doneAt, title: name, text: null, estimate, minutes })
    }
  }
  return entries
}

/** 주인의 답을 기다린 구간. 지금도 기다리면 to가 null이다 */
function waitsOf(events: ItemEvent[]): TaskDetail['waits'] {
  const waits: TaskDetail['waits'] = []
  for (const { kind, at, data } of events) {
    const status = kind === 'made' ? data.status : kind === 'status' ? data.to : null
    if (typeof status !== 'string') continue
    const last = waits.at(-1)
    if (status === 'needs_you') {
      if (!last || last.to !== null) waits.push({ from: at, to: null })
    } else if (last) last.to ??= at
  }
  return waits
}

/** openQuestion은 항목이 지금 답을 기다리는 댓글의 id */
export function buildDetail(
  task: OpenTask,
  openQuestion: string | null,
  events: ItemEvent[],
  workers: WorkerRun[],
  now: number,
  closedAt: number | null = null
): Omit<TaskDetail, 'workersUnread'> {
  const timeline: Entry[] = stepEntries(events)
  const issues: Issue[] = []
  const questionAt = new Set<number>()

  for (const { id, kind, at, data, actor } of events) {
    if (kind === 'made') {
      timeline.push({ kind: 'made', at, title: text(data.title), text: null })
    } else if (kind === 'commented' && (data.ask || id === openQuestion)) {
      const ask = (data.ask ?? {}) as Ask
      const prompts = (ask.questions ?? []).flatMap(({ prompt }) => prompt ?? []).join(' / ')
      const body = prompts ? { title: prompts, text: ask.context || null } : folded(text(data.text))
      const reply = events.find((event) => event.kind === 'commented' && event.data.answers === id)
      // 답이 이 질문에 달리지 않았으면 다른 상태나 다음 질문으로 넘어간 때까지만 기다린 것으로 센다.
      const next = events.slice(events.findIndex((event) => event.id === id) + 1).find(
        (event) =>
          (event.kind === 'status' && event.data.to !== 'needs_you') ||
          (event.kind === 'commented' && event.data.ask)
      )
      const open = !reply && id === openQuestion && task.status === 'needs_you'
      questionAt.add(at)
      timeline.push({ kind: 'question', of: id, at, ...body, open })
      issues.push({
        kind: 'question',
        at,
        title: body.title,
        open,
        answer: reply ? text(reply.data.text) : null,
        minutes: minutesIn(events, ['needs_you'], at, reply?.at ?? next?.at ?? now)
      })
    } else if (kind === 'commented') {
      const by = actor?.kind === 'owner' ? tr`사용자` : tr`봇`
      const words = { at, ...folded(text(data.text)), by }
      timeline.push(data.answers ? { kind: 'answer', of: text(data.answers), ...words } : { kind: 'comment', ...words })
    } else if (kind === 'status') {
      // 질문하면서 바뀐 상태와 답하면서 돌아온 상태는 질문과 답 줄이 이미 말해 준다.
      if (data.cause === 'answer' || (data.to === 'needs_you' && questionAt.has(at))) continue
      const [from, to] = [text(data.from), text(data.to)].map((name) => STATUS[name] ?? name)
      timeline.push({ kind: 'status', at, title: from ? `${from} → ${to}` : to, text: null })
    }
  }

  for (const { id, title, model, startedAt, endedAt, outcome, report } of workers) {
    if (startedAt === null) continue
    timeline.push({ kind: 'worker_start', of: id, at: startedAt, title, text: null, model })
    if (endedAt === null) continue
    timeline.push({
      kind: 'worker_end',
      of: id,
      at: endedAt,
      title,
      text: report?.body || null,
      outcome,
      minutes: (endedAt - startedAt) / MINUTE,
      result: report?.subject || null
    })
    if (outcome === 'failed') issues.push({ kind: 'worker_failed', at: endedAt, title })
  }

  const spans = stepSpans(events).map((span) => ({
    ...span,
    minutes: minutesIn(events, WORKING, span.from, span.to ?? now)
  }))
  for (const { name, estimate, from, to, minutes } of spans) {
    if (!estimate || minutes - estimate < 1) continue
    issues.push({ kind: 'step_late', at: to ?? from, title: name, estimate, minutes })
  }

  const started = events.find(({ kind, data }) => {
    const status = kind === 'made' ? data.status : kind === 'status' ? data.to : null
    return typeof status === 'string' && status !== 'planned'
  })
  // 같은 시각이면 넣은 순서가 아니라 일이 벌어지는 순서로 보인다.
  const order = ['made', 'question', 'answer', 'worker_end', 'step_done', 'step_start', 'status', 'worker_start', 'comment']
  const turn = ({ kind }: Entry) => order.indexOf(kind)
  // 워커 시각은 초 단위라, 만들자마자 맡긴 워커가 생성보다 앞서지 않게 한다.
  const when = ({ kind, at }: Entry) => (kind === 'made' ? Math.floor(at / 1000) * 1000 : at)
  return {
    readAt: now,
    task,
    closedAt,
    startedAt: started?.at ?? null,
    waitedMinutes: minutesIn(events, ['needs_you'], 0, now),
    waits: waitsOf(events),
    spans,
    left: lastSteps(events).flatMap(({ name, estimate, state }) =>
      state === 'left' ? [{ name, estimate }] : []
    ),
    workers: workers.flatMap(({ id, title, startedAt, endedAt, outcome }) =>
      startedAt === null ? [] : [{ id, title, from: startedAt, to: endedAt, outcome }]
    ),
    untimed: workers.flatMap(({ id, title, startedAt }) => (startedAt === null ? [{ id, title }] : [])),
    issues: issues.sort((a, b) => a.at - b.at),
    timeline: timeline.sort((a, b) => when(a) - when(b) || turn(a) - turn(b))
  }
}

type Shown = {
  dispatch: {
    id: string
    runId: string
    taskId: string
    followUpOf: string | null
    processIncarnation: string | null
    hostScope: { kind: string } | null
    createdAt: string
    completedAt: string | null
    progressNote?: string | null
    progressUpdatedAt?: string | null
  }
  worker: {
    state: string
    worktreeId?: string | null
    agentTerminalHandle?: string | null
    startOptions: {
      launch?: { effective?: { agent?: string | null } }
      runtime?: { model?: string | null }
    } | null
  } | null
  terminalResource?: { releaseState?: string | null } | null
  /** worker-list의 liveness와 같은 값. 옛 Orca는 주지 않는다 */
  projection?: { liveness?: { verdict?: string } | null } | null
}

type Task = { id: string; task_title: string | null; result: string | null }

/** 「2026-12-14 11:03:26」처럼 시간대가 없는 값은 UTC다 */
function utc(value: string | null): number | null {
  const at = value ? Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`) : NaN
  return Number.isNaN(at) ? null : at
}

/**
 * 결과를 남기지 못하고 꺼진 워커(start_unknown 등)는 completedAt이 끝내 비어 있어 liveness로 가린다.
 * 쉬고 있는 대화형 워커는 live다. 시작하는 중에는 아직 붙은 프로세스가 없을 수 있어 liveness를 보지 않는다.
 */
function outcomeOf(shown: Shown | null): Outcome {
  const state = shown?.worker?.state
  if (state === 'failed' || state === 'succeeded') return state
  const exited = state !== 'starting' && shown?.projection?.liveness?.verdict === 'exited'
  return exited || shown?.dispatch.completedAt || state === 'stopped' || state === 'abandoned' ? 'stopped' : 'running'
}

export function createWorkerReader(runOrca: RunOrca) {
  // 끝난 일은 바뀌지 않으므로 다시 묻지 않는다.
  const settled = new Map<string, Shown>()

  async function show(id: string, on: string[], signal?: AbortSignal): Promise<Shown> {
    const known = settled.get(id)
    if (known) return known
    const args = ['orchestration', 'worker-show', '--dispatch', id, '--full', ...on]
    const shown = (await runOrca(args, signal)) as Shown
    if (shown.dispatch.completedAt) settled.set(id, shown)
    return shown
  }

  /**
   * 항목에 연결된 일과, 같은 워커에게 이어서 맡긴 일.
   * 이어서 맡긴 일이 다른 항목에 연결돼 있으면 그 일부터는 그 항목의 것이다.
   */
  return async function readWorkers(
    uid: string,
    links: DispatchLink[],
    owners: Owners,
    on: string[],
    here: boolean,
    signal?: AbortSignal
  ): Promise<{ runs: WorkerRun[]; unread: boolean }> {
    const found = new Map<string, { link: DispatchLink; shown: Shown | null }>()
    for (const link of links) {
      if (link.kind !== 'dispatch') continue
      let chain: [string, Shown | null][] = []
      let id: string | null = link.latest ?? link.ref
      const seen = new Set<string>()
      while (id && !seen.has(id)) {
        seen.add(id)
        const shown: Shown | null = await show(id, on, signal).catch(() => null)
        const others = owners.get(id)
        if (id !== link.ref && others?.size && !others.has(uid)) chain = []
        else chain.push([id, shown])
        if (id === link.ref) break
        // 중간이 끊기면 처음 맡긴 일로 건너뛴다.
        id = shown?.dispatch.followUpOf ?? link.ref
      }
      for (const [key, shown] of chain) if (!found.has(key)) found.set(key, { link, shown })
    }

    const runIds = new Set([...found.values()].flatMap(({ shown }) => shown?.dispatch.runId ?? []))
    const tasks = new Map<string, Task>()
    let unread = signal?.aborted ?? false
    for (const runId of runIds) {
      try {
        const args = ['orchestration', 'task-list', '--run', runId, '--full', ...on]
        const list = (await runOrca(args, signal)) as { tasks: Task[] }
        for (const task of list.tasks) tasks.set(task.id, task)
      } catch {
        unread = true
      }
    }

    const runs = [...found].map(([id, { link, shown }]): WorkerRun => {
      if (!shown) unread = true
      const { dispatch, worker } = shown ?? { dispatch: null, worker: null }
      const task = dispatch && tasks.get(dispatch.taskId)
      let report: WorkerRun['report'] = null
      try {
        const { subject, body } = JSON.parse(task?.result ?? 'null') ?? {}
        if (subject || body) report = { subject: text(subject), body: text(body) }
      } catch {}
      const endedAt = utc(dispatch?.completedAt ?? null)
      return {
        id,
        title: task?.task_title || link.title || tr`제목을 모르는 일`,
        model: worker?.startOptions?.runtime?.model ?? null,
        agent: worker?.startOptions?.launch?.effective?.agent ?? null,
        sessionId: /^structured:(.+)$/.exec(dispatch?.processIncarnation ?? '')?.[1] ?? null,
        here: here && (dispatch?.hostScope?.kind ?? 'local') === 'local',
        workspace: worker?.worktreeId ?? null,
        // 대화형 워커(structworker)는 터미널이 아니라 터미널로 열 수 없다. 정리한 터미널도 열 수 없다.
        terminal:
          worker?.agentTerminalHandle && !worker.agentTerminalHandle.startsWith('structworker') && !endedAt &&
          (shown?.terminalResource?.releaseState ?? 'not_requested') === 'not_requested'
            ? worker.agentTerminalHandle
            : null,
        shared: (owners.get(id)?.size ?? 0) > 1,
        startedAt: utc(dispatch?.createdAt ?? null),
        endedAt,
        outcome: outcomeOf(shown),
        report,
        note: dispatch?.progressNote ? { text: dispatch.progressNote, at: utc(dispatch.progressUpdatedAt ?? null) } : null
      }
    })
    return { runs: runs.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)), unread }
  }
}
