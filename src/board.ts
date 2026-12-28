// 모든 봇의 항목을 읽어 화면에 보낼 자료로 정리한다. 읽기 명령만 쓰고, 봇의 대화를 여는 openChat만 예외다.
import type { RunOrca } from './cli'
import type { Replying } from './reply'
import type { Ai, AnswerAt, Board, CardWorker, DoneTask, DoneWorker, Labels, OpenTask, ParentChat, Runner, WaitingChat, WorkingChat } from './protocol'
import { createWorkerReader, type DispatchLink, type Owners, type WorkerRun } from './detail'
import { applyGroups, createHandoffReader, mentionedMessages, planGroups, type LinkItem, type Plan } from './represent'
import { estimate, firstLine, minutesIn, parseSteps, WORKING, type ItemEvent } from './steps'
import { workerPages } from './workers'
import { tr } from '../panel/i18n.js'

type Bot = { id: string; name: string; server?: { name: string; on: string } }
type Repo = { id: string; displayName: string }

export type Item = {
  uid: string
  number: number
  title: string
  description: string | null
  status: string
  assignee: { kind: string; botId?: string; name?: string | null } | null
  owner: { name: string | null; botId?: string }
  question: { eventId: string; text: string } | null
  wait: { text: string } | null
  version: number
  lastEventId: string
  createdAt: number
  updatedAt: number
  closedAt: number | null
  links: DispatchLink[]
  /** 항목을 만든 대화. 옛 Orca나 주인이 만든 항목에는 없을 수 있다. kind가 home이면 봇의 Home 대화 */
  chat?: { id: string; kind?: string } | null
  /** 닫을 때 남긴 글 */
  closeNote?: string | null
}

type Worker = { dispatchId: string; taskId?: string | null; workspace: string | null; state?: string; liveness?: string; agent?: string | null }

/** `orchestration worker-show`의 settings. runtime이 실제 실행값, configured가 설정값이다 */
type Settings = {
  runtime?: { model?: string; effort?: string } | null
  configured?: { model?: string; effort?: string } | null
} | null

/** 살아 있는 워커 하나 */
type LiveWorker = { dispatchId: string; taskId: string | null; agent: string | null; workspace: string | null }

/**
 * 항목 없는 대화(chat:)나 워커(worker:). 대시보드가 현황에서 빠진 뒤에도 읽을 수 있게 남긴다.
 * chatId는 대화면 그 대화, 워커면 맡긴 대화다
 */
export type LooseTask = { id: string; title: string; labels: Labels; ai: Ai; on: string[]; botId: string | null; chatId: string | null }

/** 남겨 둘 항목 없는 일의 수. 넘으면 오래전에 본 것부터 지운다 */
const LOOSE_KEPT = 1000

type Ask = { questions?: { prompt?: string }[] }

/**
 * 마지막으로 읽은 남은 작업과 이번 주 끝낸 작업. 탭이 상자와 같은 자료, 같은 시각으로 계산하게 한다.
 * 끝낸 작업의 task는 끝난 시각으로 계산한 것이다.
 */
export type Known = {
  tasks: Map<string, { task: OpenTask; item: Item; events: ItemEvent[]; on: string[]; readAt: number }>
  owners: Owners
  /** 꺼진 컴퓨터의 끝낸 작업 id와 컴퓨터 이름. 목록에는 보이지만 타임라인은 읽을 수 없다 */
  away: Map<string, string>
  /** 지금까지 읽은 항목 없는 일 */
  loose?: Map<string, LooseTask>
}

/**
 * 마지막으로 읽은 남은 작업과 답을 기다리는 대화 가운데 이 컴퓨터에서 대화를 열 수 있는 것. 열쇠는 화면에 보낸 id.
 * chatId는 항목을 만든 대화. 모르면 null이고 그 봇의 홈 대화를 연다
 */
export type Talking = Map<string, { botId: string; chatId: string | null }>

/** 마지막으로 읽은, 이 컴퓨터의 Orca에서 열 수 있는 워커. 열쇠는 「작업 id 워커 id」(openingKey) */
export type Opening = Map<string, { workspace: string | null; terminal: string | null }>

/** 마지막으로 읽은, 다른 컴퓨터 봇의 답 대기 항목. 누르면 이 컴퓨터의 Orca에 그 항목을 연다 */
export type Remote = Map<string, { botId: string; number: number }>

export const openingKey = (task: string, worker: string) => `${task} ${worker}`

/**
 * Orca에서 열 수 있는 작업 공간인지. git 작업 공간은 「저장소 id::폴더」, 폴더 작업 공간은 「folder:…」이고
 * 둘 다 플러그인 API workspace.open으로 연다(폴더는 데스크톱 앱에서만 열림)
 */
export function canOpenWorkspace(id: string | null): boolean {
  return !!id && (id.includes('::') || id.startsWith('folder:'))
}

/** 작업 공간 id → 화면에 적을 이름. 목록에서 찾지 못하면 git 작업 공간은 폴더 이름 */
export function workspaceName(id: string | null, names: Map<string, string>): string | null {
  if (!id) return null
  return names.get(id) ?? (id.includes('::') ? (id.split('::')[1] ?? '').split(/[\\/]/).pop() || null : null)
}

/** 워커 기록 → 카드의 워커 줄. local은 이 컴퓨터의 작업인지 */
export function cardWorker(run: WorkerRun, names: Map<string, string>, local: boolean): CardWorker {
  return {
    id: run.id,
    title: run.title,
    outcome: run.outcome,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    agent: run.agent,
    model: run.model,
    workspace: workspaceName(run.workspace, names),
    openable: local && run.here && (run.terminal !== null || canOpenWorkspace(run.workspace))
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

type Agents = {
  agents: { orcaSessionId: string | null; kind: string; state: string; agent?: string | null }[]
  truncated?: boolean
}

type Chat = { id: string; title: string | null; lastAsked?: string | null; home?: boolean }

/** agent list의 대화 상태 → 부모 카드의 상태 */
const CHAT_STATES: Record<string, ParentChat['state']> = { working: 'working', blocked: 'check', waiting: 'check', done: 'idle' }

/** 연결된 컴퓨터의 화면 이름. 0.9.55부터 Orca에 적은 이름 그대로다(그전에는 windows와 mac을 「윈도우」와 「맥」으로 바꿨다) */
export const computerName = (server: string) => server

/**
 * 다른 봇·워커의 메일로 깨어난 대화는 마지막 요청이 Orca 안내와 메일 머리글로 시작한다.
 * 안내를 건너뛰고 머리글이면 Subject를, 없으면 본문 첫 줄을 고른다.
 * Orca가 요청 글을 한 줄로 이어 붙여 주기도 해서 줄바꿈이 없어도 같은 규칙으로 읽는다
 */
export function askedText(asked: string): string {
  let rest = asked.replace(/^(\s*\[Orca:[^\]]*\])+\s*/, '')
  const header = /^─+[ \t]*From:[^\n]*?─{2,}/.exec(rest)
  if (header) {
    rest = rest.slice(header[0].length)
    const subject = /^\s*Subject:[ \t]*(.*)/.exec(rest)?.[1].trim()
    if (subject) return subject
    rest = rest
      .split('\n')
      .filter((line) => !/^\s*(\[(Payload|Reply):.*|[─-]{3,}\s*)$/.test(line))
      .join('\n')
  }
  return firstLine(rest) || firstLine(asked)
}

/** 일하는 대화의 제목. 마지막 요청의 첫 줄을 줄이고, 없으면 대화 제목을 쓴다 */
export function chatWorkTitle({ title, lastAsked }: Chat): string {
  const asked = firstLine(askedText(lastAsked ?? ''))
  if (!asked) return title || tr`제목 없음`
  return asked.length > 60 ? `${asked.slice(0, 59)}…` : asked
}

/** 이번 주의 첫날 0시. first는 한 주를 시작하는 요일(설정, 기본 월요일) */
export function weekStart(now: number, first: 'mon' | 'sun' = 'mon'): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - ((day.getDay() + (first === 'sun' ? 0 : 6)) % 7))
  return day.getTime()
}

/** 설명의 「프로젝트: 이름」 줄(영어로는 Project:, Projects:). 워커 없이 봇이 직접 한 작업도 프로젝트를 알 수 있다 */
export function writtenProjects(description: string | null): string[] {
  const found = /^[ \t]*(?:[-*][ \t]+)?(?:프로젝트|projects?)[ \t]*:[ \t]*(.+)$/im.exec(description ?? '')
  const names = (found?.[1] ?? '').split(',').map((name) => name.replace(/[`*]/g, '').trim())
  return [...new Set(names.filter(Boolean))]
}

/**
 * 설명의 「선행: 49」 줄(영어로는 After:, Depends on:). 이 작업보다 먼저 끝나야 하는 항목 번호(이 컴퓨터의 번호)를 적힌 순서대로 준다.
 * 「프로젝트:」 줄과 같은 자리·공백·쉼표 규칙을 따르고, 「#49」처럼 적어도 읽는다. 번호가 아닌 것은 버린다
 */
export function writtenAfter(description: string | null): number[] {
  const found = /^[ \t]*(?:[-*][ \t]+)?(?:선행|after|depends[ \t]+on)[ \t]*:[ \t]*(.+)$/im.exec(description ?? '')
  const numbers = (found?.[1] ?? '').split(',').flatMap((part) => {
    const text = part.replace(/[`*]/g, '').trim().replace(/^#/, '')
    return /^\d+$/.test(text) ? [Number(text)] : []
  })
  return [...new Set(numbers)]
}

function dispatches(item: Item): string[] {
  return item.links.flatMap((link) => (link.kind === 'dispatch' ? link.ref : []))
}

/**
 * 일하고 있을 수 있는 일들. 같은 워커에게 이어서 맡긴 일(latest)은 처음 맡긴 일(ref)이 끝난 뒤에도 일하므로
 * 둘 다 본다. 워커 줄(readRuns)도 latest부터 따라간다.
 */
function workingDispatches(item: Item): string[] {
  return [...new Set(item.links.flatMap((link) => (link.kind === 'dispatch' ? [link.latest ?? link.ref, link.ref] : [])))]
}

function workedMinutes(events: ItemEvent[], to: number): number | null {
  const minutes = minutesIn(events, WORKING, 0, to)
  return minutes > 0 ? minutes : null
}

function questionOf(item: Item, events: ItemEvent[]): string | null {
  if (!item.question) return null
  const { eventId, text } = item.question
  const ask = events.find((event) => event.id === eventId)?.data.ask as Ask | undefined
  const prompts = (ask?.questions ?? []).flatMap(({ prompt }) => prompt ?? [])
  return prompts.join(' / ') || firstLine(text) || null
}

/**
 * 지금 질문을 물은 시각과, 바로 앞의 기다림을 주인이 답해 끝냈다면 그 답의 시각.
 * 기다리는 동안 질문은 그대로 두고 상태만 다시 걸면(needs_you→needs_you) 처음 물은 때부터 센다.
 * 기다리는 동안 새 질문을 걸면(항목의 question이 그 뒤의 사건을 가리킴) 새 질문을 올린 때부터 센다.
 * 채팅으로 앞 질문에 답을 받은 봇이 상태를 되돌리지 않고 새 질문을 걸면, 처음부터 세면 이미 답한 질문의 시각이 되기 때문이다.
 * 질문이 없으면 마지막으로 needs_you를 건 때부터 센다.
 * 답한 직후 봇이 같은 항목에 새 질문을 걸면 보드에는 같은 카드가 남은 것처럼 보이므로, 앞 답의 시각으로 새 질문임을 알린다.
 */
function askedAt(events: ItemEvent[], questionId: string | null = null): { at: number | null; answeredAt: number | null } {
  let start: number | null = null
  let latest: number | null = null
  let answeredAt: number | null = null
  let lastAnswer: number | null = null
  for (const event of events) {
    const to =
      event.kind === 'made' ? event.data.status : event.kind === 'status' ? event.data.to : null
    if (to === 'needs_you') {
      if (start === null) {
        start = event.at
        answeredAt = lastAnswer
      }
      latest = event.at
    } else if (to) {
      // 주인이 질문에 답하면 Orca가 cause가 answer인 상태 사건을 남긴다. 그 밖의 까닭으로 풀린 기다림은 답이 아니다.
      lastAnswer = start !== null && event.data.cause === 'answer' ? event.at : null
      start = null
      latest = null
    }
  }
  if (start === null) return { at: null, answeredAt: null }
  const question = questionId === null ? undefined : events.find((event) => event.id === questionId)
  const at = question ? Math.max(start, question.at) : latest
  return { at, answeredAt }
}

/**
 * 한 번 읽을 때 항목 기록(bot item show)을 새로 읽는 데 쓰는 시간. 패널 요청은 30초에 끊기고 그 뒤의 일(묶음, 대화)도 남아 있어 짧게 둔다.
 * 다른 컴퓨터 항목이 많아 처음 읽기가 길어져도 한 번의 읽기는 이 안에서 기록 읽기를 멈추고, 남은 항목은 다음 읽기가 이어 읽는다
 */
export const EVENTS_BUDGET_MS = 15_000

/** 한 번 읽을 때 끝난 워커를 새로 찾는 데 쓰는 시간. 남은 것은 다음 읽기가 이어 찾는다 */
const DONE_BUDGET_MS = 4_000
/** 이번 주 전에 끝난 워커가 이만큼 이어지면 더 오래된 것은 보지 않는다 */
const DONE_OLD_RUN = 30

/**
 * 항목의 사건을 모두 읽는다. bot item show는 한 번에 앞의 50건만 주고 nextCursor를 남기므로 --after로 이어 읽는다.
 * 첫 쪽만 읽으면 사건이 많은 항목에서 마지막 needs_you를 못 봐 질문 열쇠가 비고 「답했음」 단추가 사라진다
 */
export async function readAllEvents(runOrca: RunOrca, number: number, on: string[], signal?: AbortSignal): Promise<ItemEvent[]> {
  const events: ItemEvent[] = []
  const seen = new Set<string>()
  let after: string | null = null
  for (;;) {
    const shown = (await runOrca(['bot', 'item', 'show', String(number), ...(after ? ['--after', after] : []), ...on], signal)) as {
      events: ItemEvent[]
      nextCursor?: string | null
    }
    events.push(...shown.events)
    const next = shown.nextCursor ?? null
    // 읽은 자리를 다시 주면 멈춘다(끝없이 돌지 않게). 읽기가 실패하면 오류로 끝나 이 항목은 다음 갱신에 다시 읽는다
    if (!next || seen.has(next) || !shown.events.length) return events
    seen.add(next)
    after = next
  }
}

/**
 * 「답했음」으로 내린 카드를 다시 올릴지 가리는 열쇠(0.9.6). 마지막으로 needs_you를 건 사건과 지금 질문의 사건.
 * 둘 가운데 하나라도 바뀌면(다시 묻거나 새 질문을 걸면) 열쇠가 바뀐다. needs_you가 아니면 null
 */
export function askKeyOf(events: ItemEvent[], questionId: string | null): string | null {
  let last: string | null = null
  for (const event of events) {
    const to =
      event.kind === 'made' ? event.data.status : event.kind === 'status' ? event.data.to : null
    if (to === 'needs_you') last = event.id
    else if (to) last = null
  }
  return last === null ? null : `${last} ${questionId ?? ''}`
}

function botLabel(name: string, computer: string | null): string {
  return computer && computer !== name ? `${name}(${computer})` : name
}

// 주소에 넣을 값이므로 모양을 확인한다.
const safeItem = (botId: unknown, number: unknown) =>
  typeof botId === 'string' && UUID.test(botId) && Number.isSafeInteger(number) && (number as number) > 0

function answerAt(item: Item, computer: string | null): AnswerAt {
  // 다른 컴퓨터 봇의 대화는 이 컴퓨터의 Orca에서 열 방법이 없다.
  if (computer) return { kind: 'computer', name: computer }
  return safeItem(item.owner.botId, item.number) ? { kind: 'item' } : { kind: 'none' }
}

/** 답을 기다리는 항목을 열 곳. 다른 컴퓨터 봇의 항목은 이 컴퓨터의 Orca에 주소로 연다(0.9.2) */
function askAt(item: Item, computer: string | null): AnswerAt {
  if (computer && safeItem(item.owner.botId, item.number)) return { kind: 'remote', name: computer }
  return answerAt(item, computer)
}

/** 답글 아이콘(카드마다)이 보낼 대화와 머리말 번호. 대화 id는 Orca가 준 모양일 때만 쓴다 */
function replyTarget(item: Item, computer: string | null, on: string | null) {
  const chatId = item.chat?.id
  return {
    number: item.number,
    botId: safeItem(item.owner.botId, item.number) ? (item.owner.botId as string) : null,
    chatId: typeof chatId === 'string' && UUID.test(chatId) ? chatId : null,
    computer,
    on
  }
}

/** 답글 글 칸을 열 수 없는 까닭. 열 수 있으면 null */
function replyBlockedOf(item: Item, computer: string | null): string | null {
  if (safeItem(item.owner.botId, item.number)) return null
  return computer ? tr`${computer}의 Orca에서 답하세요` : tr`이 작업의 봇을 몰라 답글을 보낼 수 없습니다`
}

/** 다른 컴퓨터 봇의 항목을 여는 주소. 봇 id와 항목 번호만 넣는다 */
export function remoteItemUrl(botId: string, number: number): string {
  if (!safeItem(botId, number)) throw new Error(tr`항목 주소를 만들 수 없습니다.`)
  return `orca://bot/${botId}?botItem=${number}`
}

/**
 * 다른 컴퓨터 봇의 답 대기 항목을 이 컴퓨터의 Orca에 연다. 답은 주인이 Orca의 답 단추로 한다.
 * @param openUrl 운영체제의 열기 명령으로 주소를 넘기는 함수
 */
export async function openRemoteItem(openUrl: (url: string) => Promise<void>, remote: Remote, id: unknown, missing: string) {
  const target = typeof id === 'string' ? remote.get(id) : undefined
  if (!target) throw new Error(missing)
  await openUrl(remoteItemUrl(target.botId, target.number))
}

/**
 * 워커 하나의 AI. 실제 실행값이 있으면 그것만 쓰고, 없으면 설정값임을 표시한다.
 * @param listed worker-list의 agent(「claude/claude-opus-5-5」). AI 이름은 여기서만 안다
 */
export function runnerOf(listed: string | null | undefined, settings: Settings): Runner {
  const [agent = null, model = null] = listed ? listed.split('/') : []
  const runtime = settings?.runtime
  if (runtime?.model) return { agent, model: runtime.model, effort: runtime.effort ?? null, configured: false }
  const configured = settings?.configured
  return { agent, model: configured?.model ?? model, effort: configured?.effort ?? null, configured: true }
}

const NO_AI: Ai = { computer: null, runners: [], unread: false }

function openTask(
  item: Item,
  events: ItemEvent[],
  labels: Labels,
  computer: string | null,
  now: number,
  ai: Ai = { ...NO_AI, computer },
  workers: CardWorker[] = [],
  /** 이번 판의 기록을 다 읽었는지. 아니면 질문 열쇠를 모름(null)으로 둔다 */
  fresh = true
): OpenTask {
  const steps = parseSteps(item.description)
  const asking = item.status === 'needs_you'
  const asked = asking ? askedAt(events, item.question?.eventId ?? null) : { at: null, answeredAt: null }
  return {
    id: item.uid,
    title: item.title,
    status: item.status as OpenTask['status'],
    labels,
    steps: steps.map(({ name, state, estimate }) => ({ name, state, estimate })),
    ...estimate(steps, events, now),
    minutes: workedMinutes(events, now),
    waitsOn: item.status === 'waiting' ? (item.wait?.text ?? null) : null,
    question: item.status === 'needs_you' ? questionOf(item, events) : null,
    askedAt: asked.at,
    answeredAt: asked.answeredAt,
    answerAt: asking ? askAt(item, computer) : null,
    askKey: asking && fresh ? askKeyOf(events, item.question?.eventId ?? null) : null,
    answered: false,
    number: item.number,
    replyBlocked: replyBlockedOf(item, computer),
    chatAt: answerAt(item, computer),
    ai,
    workers,
    after: [],
    members: [],
    extras: [],
    ownStatus: null,
    closed: false,
    rep: null
  }
}

/** 한 컴퓨터에서 지금 일하는 워커(live)와 잘 끝난 워커(succeeded, 최근에 맡긴 순) */
async function readWorkerList(runOrca: RunOrca, on: string[], signal?: AbortSignal) {
  const live: LiveWorker[] = []
  const succeeded: LiveWorker[] = []
  for await (const workers of workerPages<Worker>(runOrca, on, signal)) {
    for (const { dispatchId, taskId, state, liveness, agent, workspace } of workers) {
      const worker = { dispatchId, taskId: taskId ?? null, agent: agent ?? null, workspace: workspace ?? null }
      if (liveness === 'live') live.push(worker)
      if (state === 'succeeded') succeeded.push(worker)
    }
  }
  return { live, succeeded }
}

/** 한 컴퓨터에서 지금 일하는 워커의 dispatch id, task id, worker-list의 agent와 작업 공간. 대화 카드 종료(src/stop.ts)는 task id로 맡긴 대화를 찾는다 */
export const readLiveWorkers = async (runOrca: RunOrca, on: string[], signal?: AbortSignal) => (await readWorkerList(runOrca, on, signal)).live

/** dispatch-show의 dispatch 가운데 쓰는 값. 이름은 Orca가 준 그대로다 */
type Dispatched = { id?: string; creator_orca_session_id?: string | null; origin_ref?: string | null }

/**
 * 워커를 맡긴 대화와, 항목에 이어진 워커인지(origin_ref가 bot-item). 대화 id는 소문자로 준다.
 * 맡긴 대화가 다른 컴퓨터에 있으면 Orca가 알려 주지 않아 null이다. task를 모르거나 task의 지금 dispatch가 그 워커가 아니면 null을 준다
 */
export async function readOrigin(runOrca: RunOrca, { dispatchId, taskId }: Pick<LiveWorker, 'dispatchId' | 'taskId'>, on: string[], signal?: AbortSignal) {
  if (!taskId) return null
  const { dispatch } = (await runOrca(['orchestration', 'dispatch-show', '--task', taskId, ...on], signal)) as { dispatch?: Dispatched | null }
  if (dispatch?.id !== dispatchId) return null
  return { chatId: dispatch.creator_orca_session_id?.toLowerCase() ?? null, itemed: !!dispatch.origin_ref?.startsWith('bot-item:') }
}

/** 한 컴퓨터에서 지금 일하는 워커의 dispatch id와 worker-list의 agent. 종료 단추(src/stop.ts)도 쓴다 */
export async function readLive(runOrca: RunOrca, on: string[], signal?: AbortSignal) {
  return new Map((await readLiveWorkers(runOrca, on, signal)).map(({ dispatchId, agent }) => [dispatchId, agent]))
}

/**
 * 작업을 맡은 봇의 대화를 Orca 가운데 화면에 연다. 항목을 만든 대화를 모르면 그 봇의 홈 대화를 연다.
 * 패널은 화면에 보낸 id만 보낸다. 명령에 넣는 값은 모두 마지막으로 읽은 자료에서 꺼낸다.
 */
export async function openChat(runOrca: RunOrca, talking: Talking, id: unknown, missing: string): Promise<void> {
  const target = typeof id === 'string' ? talking.get(id) : undefined
  if (!target) throw new Error(missing)
  const { botId } = target
  let chatId = target.chatId
  if (!chatId) {
    const { chats } = (await runOrca(['bot', 'chats', '--bot', botId])) as { chats: Chat[] }
    chatId = chats.find((chat) => chat.home)?.id ?? null
    if (!chatId) throw new Error(tr`이 봇의 홈 대화를 찾지 못했습니다.`)
  }
  const { focused } = (await runOrca(['bot', 'chats', 'open', chatId, '--bot', botId, '--focus'])) as {
    focused?: boolean
  }
  if (!focused) throw new Error(tr`대화를 열었지만 화면 앞으로 가져오지 못했습니다. 봇의 탭에서 확인하세요.`)
}

/**
 * @param talking 카드를 누르면 열 봇의 대화
 * @param opening 카드의 워커 줄을 누르면 열 작업 공간과 터미널
 * @param remote 답 대기 카드를 누르면 이 컴퓨터의 Orca에 열 다른 컴퓨터 봇의 항목
 */
export function createBoardReader(
  runOrca: RunOrca,
  known: Known = { tasks: new Map(), owners: new Map(), away: new Map() },
  talking: Talking = new Map(),
  opening: Opening = new Map(),
  remote: Remote = new Map(),
  replying: Replying = new Map(),
  budgetMs = EVENTS_BUDGET_MS
) {
  // 카드의 워커 줄. 대시보드와 같은 방법으로 읽고, 끝난 워커는 다시 묻지 않는다.
  const readRuns = createWorkerReader(runOrca)

  // 바뀌지 않은 항목의 기록은 다시 읽지 않는다. 화면에 보이는 항목만 남긴다.
  let cache = new Map<string, { stamp: string; events: ItemEvent[] }>()

  // 컴퓨터마다 끝까지 읽은 마지막 끝낸 작업. 컴퓨터가 꺼지면 이것을 보인다.
  // 남은 작업은 진행률이 금방 낡으므로 남기지 않는다.
  const lastDone = new Map<string, { readAt: number; tasks: DoneTask[] }>()

  // 워커가 일한 프로젝트는 바뀌지 않으므로 한 번 찾으면 다시 묻지 않는다. 없는 워커는 null
  const projectOf = new Map<string, string | null>()

  // 워커를 맡긴 대화와 그 대화의 봇도 바뀌지 않는다. 찾은 것만 남긴다
  const originOf = new Map<string, NonNullable<Awaited<ReturnType<typeof readOrigin>>>>()
  // 대화 목록(bot chats)을 읽을 때마다 제목과 마지막 요청을 새로 적는다. 열쇠는 소문자 대화 id
  const chatOf = new Map<string, { botId: string; chat: Chat }>()
  const keepChats = (botId: string, chats: Chat[]) => {
    for (const chat of chats) chatOf.set(chat.id.toLowerCase(), { botId, chat })
  }

  // 잘 끝난 워커도 바뀌지 않는다. 항목에 이어진 워커는 card가 null이다
  const endedOf = new Map<string, { closedAt: number; card: DoneWorker | null; task: LooseTask | null }>()
  // 읽지 못한 횟수. 지워진 기록 때문에 읽을 때마다 되풀이하지 않게 세 번이면 그만둔다
  const endedTries = new Map<string, number>()

  // 실제 실행값은 워커가 끝날 때까지 바뀌지 않으므로 한 번 읽으면 다시 묻지 않는다.
  const ranWith = new Map<string, Runner>()

  // 대표 카드의 근거인 인계 메시지. 한 번 찾은 메시지는 다시 묻지 않는다
  const readHandoffs = createHandoffReader(runOrca)

  /**
   * 대표 카드 묶음(src/represent.ts). 항목 기록에 메시지 id가 없으면 아무것도 묻지 않는다.
   * 받은 대화에 보이는 항목이 하나뿐인 대화만 그 대화의 전체 항목 수(닫힌·취소된 것 포함)를 묻는다.
   * 읽지 못하면 묶지 않고 지금처럼 따로 둔다
   */
  async function readGroups(tasks: Known['tasks'], signal?: AbortSignal): Promise<Plan> {
    const none: Plan = { groups: new Map(), extras: new Map() }
    const links: LinkItem[] = [...tasks.values()].map(({ item, events }) => ({
      uid: item.uid,
      chatId: item.chat?.id ? item.chat.id.toLowerCase() : null,
      home: item.chat?.kind === 'home',
      mentions: mentionedMessages([item.description, item.closeNote], events),
      createdAt: item.createdAt,
      dispatched: dispatches(item).length > 0
    }))
    const mentioned = [...new Set(links.flatMap((link) => link.mentions))]
    if (!mentioned.length) return none
    try {
      const handoffs = await readHandoffs(mentioned, signal)
      const seen = new Map<string, LinkItem[]>()
      for (const link of links) if (link.chatId) seen.set(link.chatId, [...(seen.get(link.chatId) ?? []), link])
      const wanted = new Set([...handoffs.values()].flatMap(({ to }) => (to && seen.get(to)?.length === 1 && !seen.get(to)![0].home ? [to] : [])))
      const counts = new Map<string, number>()
      await Promise.all(
        [...wanted].map(async (chat) => {
          const { item, on } = tasks.get(seen.get(chat)![0].uid)!
          if (!item.owner.botId) return
          const page = (await runOrca(
            ['bot', 'item', 'list', '--bot', item.owner.botId, '--chat', chat, '--all', '--limit', '100', ...on],
            signal
          )) as { items: Item[]; nextCursor?: string | null }
          counts.set(chat, page.nextCursor ? page.items.length + 1 : page.items.length)
        }).map((read) => read.catch(() => undefined))
      )
      return planGroups(links, handoffs, counts)
    } catch (error) {
      if (signal?.aborted) throw error
      return none
    }
  }

  /** 일하는 워커의 AI. 읽지 못한 워커는 null */
  async function readRunner(ref: string, listed: string | null, on: string[], signal?: AbortSignal) {
    const kept = ranWith.get(ref)
    if (kept) return kept
    try {
      const shown = (await runOrca(
        ['orchestration', 'worker-show', '--dispatch', ref, ...on],
        signal
      )) as { settings?: Settings }
      const runner = runnerOf(listed, shown.settings ?? null)
      if (!runner.configured) ranWith.set(ref, runner)
      return runner
    } catch {
      return null
    }
  }

  /** 작업 공간의 프로젝트 이름. workspace는 「저장소 id::폴더」다. Orca에서 지운 저장소는 폴더 이름을 쓴다 */
  function projectAt(workspace: string | null, repos: Repo[]): string | null {
    const [repo, path = ''] = (workspace ?? '').split('::')
    return repos.find(({ id }) => id === repo)?.displayName ?? (path.split(/[\\/]/).pop() || null)
  }

  async function findProjects(refs: Set<string>, on: string[], repos: Repo[], signal?: AbortSignal) {
    for await (const workers of workerPages<Worker>(runOrca, on, signal)) {
      for (const { dispatchId, workspace } of workers) {
        if (!refs.delete(dispatchId)) continue
        projectOf.set(dispatchId, projectAt(workspace, repos))
      }
      if (!refs.size) break
    }
    for (const ref of refs) projectOf.set(ref, null)
  }

  async function list(bot: Bot, args: string[], since: number, signal?: AbortSignal) {
    const on = bot.server ? ['--environment', bot.server.on] : []
    const items: Item[] = []
    let cursor: string | undefined
    do {
      const more = cursor ? ['--cursor', cursor] : []
      const page = (await runOrca(
        ['bot', 'item', 'list', '--bot', bot.id, ...args, '--limit', '100', ...more, ...on],
        signal
      )) as { items: Item[]; nextCursor?: string | null }
      items.push(...page.items)
      // 최근에 바뀐 순서라 기준보다 오래된 항목이 나오면 그 뒤는 볼 필요가 없다.
      const last = page.items.at(-1)
      cursor = last && last.updatedAt >= since ? (page.nextCursor ?? undefined) : undefined
    } while (cursor)
    return items
  }

  /**
   * 한 컴퓨터에서 사람을 기다리거나 일하는 봇의 대화. 실패해도 작업은 보여야 하므로 던지지 않는다
   */
  async function readChats(bots: Bot[], computer: string | null, signal?: AbortSignal) {
    const server = bots[0].server
    const on = server ? ['--environment', server.on] : []
    const found: { bot: Bot; chat: Chat; working: boolean }[] = []
    // 대화마다의 상태. 대화형 워커의 상태도 여기 있다
    const states = new Map<string, string>()
    const agentOf = new Map<string, string | null>()
    let complete = true
    try {
      const { agents, truncated } = (await runOrca(['agent', 'list', ...on], signal)) as Agents
      complete = !truncated
      // blocked와 waiting은 모두 사람이 필요하다는 뜻이다. 어느 쪽인지는 에이전트마다 다르다.
      const working = new Map<string, boolean>()
      for (const { kind, state, orcaSessionId, agent } of agents) {
        if (kind !== 'chat' || !orcaSessionId) continue
        states.set(orcaSessionId, state)
        agentOf.set(orcaSessionId, agent ?? null)
        if (state === 'blocked' || state === 'waiting') working.set(orcaSessionId, false)
        else if (state === 'working') working.set(orcaSessionId, true)
      }
      // 봇이 아닌 대화(워커 등)도 섞여 있으므로 봇마다 대화 목록을 물어 id로 맞춘다.
      if (working.size) {
        const lists = await Promise.allSettled(
          bots.map(async (bot) => {
            const args = ['bot', 'chats', '--bot', bot.id, ...on]
            return (await runOrca(args, signal)) as { chats: Chat[] }
          })
        )
        lists.forEach((list, at) => {
          if (list.status === 'rejected') complete = false
          else {
            keepChats(bots[at].id, list.value.chats)
            for (const chat of list.value.chats) {
              const busy = working.get(chat.id)
              if (busy !== undefined) {
                found.push({ bot: bots[at], chat, working: busy })
              }
            }
          }
        })
      }
    } catch {
      complete = false
    }
    return { computer, found, states, agentOf, complete }
  }

  return async function readBoard(now: number, signal?: AbortSignal, firstDay?: 'mon' | 'sun'): Promise<Board> {
    const deadline = Date.now() + budgetMs
    const roster = (await runOrca(['bot', 'list'], signal)) as {
      bots: Bot[]
      unreachable?: { name: string }[]
    }
    const offline = new Set((roster.unreachable ?? []).map(({ name }) => computerName(name)))
    const since = weekStart(now, firstDay)
    const open = new Map<string, OpenTask>()
    const done = new Map<string, DoneTask>()
    const talkable: Talking = new Map()
    const openable: Opening = new Map()
    const askable: Remote = new Map()
    const replyable: Replying = new Map()
    const tasks: Known['tasks'] = new Map()
    const owners: Owners = new Map()
    const doneBy = new Map<string, DoneTask[]>()
    const kept: typeof cache = new Map()
    // 진행 중 항목이 있는 대화와, 그 대화를 모르는 진행 중 항목이 있는 봇. 그 대화는 대화 작업으로 넣지 않는다
    const busyChats = new Set<string>()
    const busyBots = new Set<string>()
    // 같은 컴퓨터의 봇들은 워커 목록을 차례로 물어, 앞에서 찾은 것을 다시 묻지 않는다.
    const asked = new Map<string, Promise<void>>()
    // 「선행:」 번호를 항목으로 잇는다. 번호는 컴퓨터마다 따로 매겨진다
    const numbered = new Map<string, string>()
    const afterOf = new Map<string, { computer: string | null; numbers: number[] }>()
    // 일하는 워커는 컴퓨터마다 한 번만 읽는다. 읽지 못하면 null
    const listOn = new Map<string, Promise<Awaited<ReturnType<typeof readWorkerList>> | null>>()
    function workerList(on: string[]) {
      const key = on.join(' ')
      if (!listOn.has(key)) listOn.set(key, readWorkerList(runOrca, on, signal).catch(() => null))
      return listOn.get(key)!
    }
    const liveWorkers = async (on: string[]) => (await workerList(on))?.live ?? null

    /** 열린 항목마다 일하는 AI. 워커 기록이 없는 항목에는 묻지 않는다 */
    async function learnAis(items: Item[], on: string[], computer: string | null) {
      const ais = new Map<string, Ai>()
      const refs = items.filter(({ status }) => status !== 'done').flatMap(workingDispatches)
      if (!refs.length) return ais
      const listed = await liveWorkers(on)
      const live = listed && new Map(listed.map(({ dispatchId, agent }) => [dispatchId, agent]))
      const runners = new Map<string, Runner | null>()
      if (live) {
        await Promise.all(
          refs.map(async (ref) => {
            if (live.has(ref)) runners.set(ref, await readRunner(ref, live.get(ref) ?? null, on, signal))
          })
        )
      }
      for (const item of items) {
        const refs = workingDispatches(item)
        const mine = refs.filter((ref) => runners.has(ref))
        ais.set(item.uid, {
          computer,
          runners: mine.flatMap((ref) => runners.get(ref) ?? []),
          // 워커를 맡긴 적이 없는 항목은 읽지 못한 것이 아니라 일하는 워커가 없는 것이다.
          unread: refs.length > 0 && (!live || mine.some((ref) => runners.get(ref) === null))
        })
      }
      return ais
    }

    // 작업 공간 이름은 컴퓨터마다 한 번만 읽는다. 읽지 못하면 빈 목록(git 작업 공간은 폴더 이름을 씀)
    const namesOn = new Map<string, Promise<Map<string, string>>>()
    function workspaceNames(on: string[]) {
      const key = on.join(' ')
      if (!namesOn.has(key)) {
        const read = (async () => {
          const { worktrees } = (await runOrca(['worktree', 'ps', '--limit', '10000', ...on], signal)) as {
            worktrees: { worktreeId: string; displayName?: string | null }[]
          }
          return new Map(worktrees.flatMap(({ worktreeId, displayName }) => (displayName ? [[worktreeId, displayName] as const] : [])))
        })().catch(() => new Map<string, string>())
        namesOn.set(key, read)
      }
      return namesOn.get(key)!
    }

    /** 열린 항목마다 맡긴 워커. 읽지 못한 항목은 워커 줄을 그리지 않는다 */
    async function learnWorkers(items: Item[], on: string[], computer: string | null) {
      const out = new Map<string, CardWorker[]>()
      const mine = items.filter((item) => item.status !== 'done' && dispatches(item).length)
      if (!mine.length) return out
      const names = await workspaceNames(on)
      await Promise.all(
        mine.map(async (item) => {
          const { runs } = await readRuns(item.uid, item.links, known.owners, on, !computer, signal).catch(() => ({ runs: [] as WorkerRun[] }))
          out.set(item.uid, runs.map((run) => cardWorker(run, names, !computer)))
          if (!computer) {
            for (const run of runs) {
              if (run.here && (run.terminal || canOpenWorkspace(run.workspace))) {
                openable.set(openingKey(item.uid, run.id), { workspace: run.workspace, terminal: run.terminal })
              }
            }
          }
        })
      )
      return out
    }

    // 0.9.10 등록된 프로젝트는 읽을 때마다 컴퓨터마다 한 번만 읽는다. 읽지 못하면 null
    const reposOn = new Map<string, Promise<Repo[] | null>>()
    function reposOf(on: string[]) {
      const key = on.join(' ')
      if (!reposOn.has(key)) {
        const read = runOrca(['repo', 'list', ...on], signal).then((out) => {
          const { repos } = out as { repos?: unknown }
          return Array.isArray(repos) ? (repos as Repo[]) : null
        })
        reposOn.set(key, read.catch(() => null))
      }
      return reposOn.get(key)!
    }

    function learnProjects(items: Item[], on: string[]): Promise<void> {
      const computer = on.join(' ')
      const turn = (asked.get(computer) ?? Promise.resolve()).then(async () => {
        const refs = new Set(items.flatMap(dispatches).filter((ref) => !projectOf.has(ref)))
        if (!refs.size) return
        // 프로젝트 이름을 몰라도 작업은 보여야 하므로 실패는 넘기고 다음 갱신에 다시 묻는다.
        const repos = await reposOf(on)
        if (repos) await findProjects(refs, on, repos, signal).catch(() => undefined)
      })
      asked.set(computer, turn)
      return turn
    }

    /** registered는 그 컴퓨터에 등록된 프로젝트 이름. 읽지 못했으면 null */
    function labelsOf(item: Item, computer: string | null, registered: Set<string> | null): Labels {
      const name = item.assignee?.kind === 'owner' ? tr`사용자` : item.assignee?.name
      const botId = item.assignee?.kind === 'bot' ? item.assignee.botId : item.owner.botId
      const written = writtenProjects(item.description)
      const worked = dispatches(item).flatMap((ref) => projectOf.get(ref) ?? [])
      const projects = written.length ? written : [...new Set(worked)]
      return {
        bot: botLabel(name ?? item.owner.name ?? tr`봇`, computer),
        // 0.9.2 다른 컴퓨터의 봇도 id를 넘겨 그 컴퓨터가 남긴 그림을 찾는다(그림을 찾는 데만 씀)
        botId: (item.assignee?.kind !== 'owner' && botId) || null,
        projects,
        // 0.9.10 목록에는 등록된 이름만 올린다. 등록 목록을 못 읽은 컴퓨터는 적힌 이름 그대로 둔다
        listed: registered ? projects.filter((name) => registered.has(name)) : projects
      }
    }

    /** 워커를 맡긴 대화들의 봇을 익힌다. 봇의 대화가 아니거나 읽지 못한 것은 모르는 채로 둔다 */
    async function learnBots(chatIds: string[], bots: Bot[], on: string[]) {
      if (chatIds.every((id) => chatOf.has(id))) return
      await Promise.allSettled(
        bots.map(async (bot) => {
          const { chats } = (await runOrca(['bot', 'chats', '--bot', bot.id, ...on], signal)) as { chats: Chat[] }
          keepChats(bot.id, chats)
        })
      )
    }

    async function learnOrigins(workers: LiveWorker[], on: string[]) {
      await Promise.all(
        workers.map(async (worker) => {
          if (originOf.has(worker.dispatchId)) return
          const origin = await readOrigin(runOrca, worker, on, signal).catch(() => null)
          if (origin) originOf.set(worker.dispatchId, origin)
        })
      )
    }

    /** 항목 없는 워커를 맡긴 봇과 대화, 카드의 라벨 */
    function ownerOf({ dispatchId, workspace }: LiveWorker, computer: string | null, bots: Bot[], repos: Repo[] | null) {
      const chatId = originOf.get(dispatchId)?.chatId ?? null
      const bot = chatId === null ? undefined : bots.find(({ id }) => id === chatOf.get(chatId)?.botId)
      const project = repos && projectAt(workspace, repos)
      const labels: Labels = {
        bot: botLabel(bot?.name ?? tr`봇 모름`, computer),
        botId: bot?.id ?? null,
        projects: project ? [project] : [],
        listed: project && repos.some(({ displayName }) => displayName === project) ? [project] : []
      }
      return { chatId, bot, labels }
    }

    /**
     * 이번 주에 잘 끝난, 항목 없이 맡긴 워커. 목록에는 시각이 없어 워커마다 한 번씩 읽고 기억한다.
     * 최근에 맡긴 것부터 정한 시간만큼만 찾고, 남으면 complete가 거짓이다
     */
    async function readDoneWorkers(computer: string | null, bots: Bot[], linked: Set<string>) {
      const on = bots[0].server ? ['--environment', bots[0].server.on] : []
      const list = await workerList(on)
      if (!list) return { cards: [], complete: false }
      const until = Date.now() + Math.min(DONE_BUDGET_MS, budgetMs)
      const found = new Map<string, NonNullable<ReturnType<typeof endedOf.get>>>()
      let old = 0
      let complete = true
      for (let at = 0; at < list.succeeded.length && old < DONE_OLD_RUN; at += 20) {
        const batch = list.succeeded.slice(at, at + 20)
        const fresh = batch.filter(({ dispatchId }) => !endedOf.has(dispatchId))
        if (fresh.length) {
          if (Date.now() >= until) {
            complete = false
            break
          }
          await learnEnded(fresh, on, computer, bots)
        }
        for (const { dispatchId } of batch) {
          const ended = endedOf.get(dispatchId)
          if (!ended) complete = false
          else if (ended.closedAt < since) old++
          else {
            old = 0
            if (!linked.has(dispatchId)) found.set(dispatchId, ended)
          }
        }
      }
      return { cards: [...found.values()].flatMap(({ card, task }) => (card && task ? [{ card, task }] : [])), complete }
    }

    async function learnEnded(workers: LiveWorker[], on: string[], computer: string | null, bots: Bot[]) {
      const groups = [0, 1, 2, 3].map((turn) => workers.filter((_, index) => index % 4 === turn)).filter(({ length }) => length)
      const read = await Promise.all(
        groups.map((group) => readRuns('', group.map(({ dispatchId }) => ({ kind: 'dispatch', ref: dispatchId })), new Map(), on, !computer, signal))
      )
      const runs = new Map(read.flatMap(({ runs }) => runs.map((run) => [run.id, run] as const)))
      const recent = workers.filter(({ dispatchId }) => (runs.get(dispatchId)?.endedAt ?? 0) >= since)
      await learnOrigins(recent, on)
      const [repos] = await Promise.all([reposOf(on), learnBots(recent.flatMap(({ dispatchId }) => originOf.get(dispatchId)?.chatId ?? []), bots, on)])
      for (const worker of workers) {
        const ref = worker.dispatchId
        const run = runs.get(ref)
        const origin = originOf.get(ref)
        const closedAt = run?.endedAt ?? 0
        // 항목에 이어졌는지 모르면 항목과 두 번 셀 수 있어 넣지 않는다
        if (!run || !closedAt || (closedAt >= since && !origin)) {
          const tries = (endedTries.get(ref) ?? 0) + 1
          endedTries.set(ref, tries)
          if (tries >= 3) endedOf.set(ref, { closedAt, card: null, task: null })
          continue
        }
        if (closedAt < since || origin?.itemed) {
          endedOf.set(ref, { closedAt, card: null, task: null })
          continue
        }
        const { title, startedAt } = run
        const { bot, chatId, labels } = ownerOf(worker, computer, bots, repos)
        const id = `worker:${ref}`
        const runners = run.agent ? [{ agent: run.agent, model: run.model, effort: null, configured: false }] : []
        const task = { id, title, labels, ai: { computer, runners, unread: false }, on, botId: bot?.id ?? null, chatId }
        endedOf.set(ref, { closedAt, card: { id, title, labels, startedAt, closedAt }, task })
      }
    }

    /**
     * 0.9.52 항목에 이어지지 않은, 한 컴퓨터의 일하는 워커 카드. 봇이 차례를 마쳐 대화 작업 카드가 없어도 워커가 일하면 보인다.
     * 항목에 이어진 워커(항목의 dispatch 링크나 워커의 origin_ref)는 항목 카드의 것이라 뺀다. 워커 목록을 읽지 못하면 null
     * @param linked 이번에 읽은 모든 항목에 이어진 dispatch id
     */
    async function readWorkerCards(computer: string | null, bots: Bot[], linked: Set<string>, states: Map<string, string>) {
      const on = bots[0].server ? ['--environment', bots[0].server.on] : []
      const live = await liveWorkers(on)
      if (!live) return null
      await learnOrigins(live.filter(({ dispatchId }) => !linked.has(dispatchId)), on)
      const loose = new Map(
        live.flatMap((worker) => (linked.has(worker.dispatchId) || originOf.get(worker.dispatchId)?.itemed ? [] : [[worker.dispatchId, worker] as const]))
      )
      if (!loose.size) return []
      const links = [...loose.keys()].map((ref) => ({ kind: 'dispatch', ref }))
      const [{ runs }, repos] = await Promise.all([
        readRuns('', links, new Map(), on, !computer, signal),
        reposOf(on),
        learnBots(links.flatMap(({ ref }) => originOf.get(ref)?.chatId ?? []), bots, on)
      ])
      return Promise.all(
        // 일을 마치고 열려만 있는 워커도 live다
        runs.filter(({ outcome }) => outcome === 'running').map(async (run) => {
          const worker = loose.get(run.id)!
          const { chatId, bot, labels } = ownerOf(worker, computer, bots, repos)
          const runner = await readRunner(run.id, worker.agent, on, signal)
          const card: WorkingChat = {
            id: `worker:${run.id}`,
            title: run.title,
            labels,
            answerAt: !bot ? { kind: 'none' } : computer ? { kind: 'computer', name: computer } : { kind: 'chat' },
            ai: { computer, runners: runner ? [runner] : [], unread: !runner },
            worker: {
              id: run.id,
              startedAt: run.startedAt,
              state: (run.sessionId && states.get(run.sessionId)) || null,
              chatBusy: chatId !== null && states.get(chatId) === 'working'
            },
            replyBlocked: bot ? null : tr`이 워커를 맡긴 봇을 Orca가 알려 주지 않아 여기서 답글을 보내거나 종료할 수 없습니다`
          }
          return { card, from: bot && chatId ? { botId: bot.id, chatId } : null }
        })
      )
    }

    async function readBot(bot: Bot, computer: string | null) {
      const [openItems, doneItems] = await Promise.all([
        list(bot, [], 0, signal),
        list(bot, ['--status', 'done'], since, signal)
      ])
      const items = [...openItems, ...doneItems.filter((item) => (item.closedAt ?? 0) >= since)]
      const [, ais, workers, repos] = await Promise.all([
        learnProjects(items, bot.server ? ['--environment', bot.server.on] : []),
        learnAis(openItems, bot.server ? ['--environment', bot.server.on] : [], computer),
        learnWorkers(openItems, bot.server ? ['--environment', bot.server.on] : [], computer),
        reposOf(bot.server ? ['--environment', bot.server.on] : [])
      ])
      const registered = repos ? new Set(repos.map(({ displayName }) => displayName)) : null
      // CLI를 항목마다 한 번씩 띄우므로 봇마다 네 개씩만 동시에 읽는다.
      const queue = items.values()
      const readEvents = async () => {
        for (const item of queue) {
          const stamp = `${item.version} ${item.lastEventId}`
          let entry = cache.get(item.uid)
          if (entry?.stamp !== stamp) {
            if (Date.now() < deadline) {
              const on = bot.server ? ['--environment', bot.server.on] : []
              entry = { stamp, events: await readAllEvents(runOrca, item.number, on, signal) }
              // 읽기가 시간 초과로 끊겨도 다음 읽기가 처음부터 다시 하지 않게 읽은 것은 바로 남긴다
              cache.set(item.uid, entry)
            } else {
              // 시간이 모자라면 이번에는 앞서 읽은 기록(없으면 빈 기록)으로 그리고, 다음 읽기에서 새로 읽는다
              entry = { stamp: entry?.stamp ?? '', events: entry?.events ?? [] }
            }
          }
          kept.set(item.uid, entry)
          numbered.set(`${computer ?? ''}#${item.number}`, item.uid)
          const { events } = entry
          const labels = labelsOf(item, computer, registered)
          for (const ref of dispatches(item)) {
            owners.set(ref, (owners.get(ref) ?? new Set()).add(item.uid))
          }
          if (item.status === 'done') {
            const closedAt = item.closedAt ?? item.updatedAt
            const minutes = workedMinutes(events, closedAt)
            const replyBlocked = replyBlockedOf(item, computer)
            const task = { id: item.uid, number: item.number, replyBlocked, title: item.title, labels, closedAt, minutes }
            done.set(item.uid, task)
            replyable.set(item.uid, replyTarget(item, computer, bot.server?.on ?? null))
            const on = bot.server ? ['--environment', bot.server.on] : []
            const last = openTask(item, events, labels, computer, closedAt)
            tasks.set(item.uid, { task: last, item, events, on, readAt: now })
            if (computer) doneBy.get(computer)?.push(task)
          } else {
            const task = openTask(item, events, labels, computer, now, ais.get(item.uid), workers.get(item.uid), entry.stamp === stamp)
            open.set(item.uid, task)
            const numbers = writtenAfter(item.description)
            if (numbers.length) afterOf.set(item.uid, { computer, numbers })
            if (item.status === 'in_progress') {
              if (item.chat?.id) busyChats.add(item.chat.id)
              else busyBots.add(bot.id)
            }
            const on = bot.server ? ['--environment', bot.server.on] : []
            tasks.set(item.uid, { task, item, events, on, readAt: now })
            const { owner } = item
            // 카드를 누르면 그 대화를 연다.
            if (task.chatAt.kind === 'item' && owner.botId) {
              talkable.set(item.uid, { botId: owner.botId, chatId: item.chat?.id ?? null })
            }
            replyable.set(item.uid, { ...replyTarget(item, computer, bot.server?.on ?? null), dispatches: workingDispatches(item) })
            // 다른 컴퓨터 봇의 답 대기 카드를 누르면 이 컴퓨터의 Orca에 그 항목을 연다.
            if (task.answerAt?.kind === 'remote' && owner.botId) {
              askable.set(item.uid, { botId: owner.botId, number: item.number })
            }
          }
        }
      }
      await Promise.all([1, 2, 3, 4].map(readEvents))
    }

    const computers = new Map<string | null, Bot[]>()
    for (const bot of roster.bots) {
      const name = bot.server ? computerName(bot.server.name) : null
      computers.set(name, [...(computers.get(name) ?? []), bot])
    }
    const chats = Promise.all(
      [...computers].map(([computer, bots]) => readChats(bots, computer, signal))
    )

    await Promise.all(
      roster.bots.map(async (bot) => {
        const computer = bot.server ? computerName(bot.server.name) : null
        if (computer && !doneBy.has(computer)) doneBy.set(computer, [])
        try {
          await readBot(bot, computer)
        } catch (error) {
          // 다른 컴퓨터는 읽는 도중에도 끊길 수 있다. 이 컴퓨터의 실패는 숨기지 않는다.
          if (!computer || signal?.aborted) throw error
          offline.add(computer)
        }
      })
    )
    // 끝냈거나 이번 주 전에 닫힌 항목도 이어 두고, 보드에 남은 것인지는 화면이 가린다.
    for (const [uid, { computer, numbers }] of afterOf) {
      const task = open.get(uid)
      if (!task) continue
      task.after = numbers.flatMap((number) => {
        const found = numbered.get(`${computer ?? ''}#${number}`)
        return found && found !== uid ? [found] : []
      })
    }
    // 대표 카드: 넘겨받아 실행한 항목을 처음 받은 봇의 카드에 묶는다. 묶인 항목은 목록에서 빠지고 카드 안에 들어간다
    const plan = await readGroups(tasks, signal)
    if (plan.groups.size) {
      const closedTasks = new Map([...tasks].flatMap(([id, { task }]) => (done.has(id) ? [[id, task] as const] : [])))
      const grouped = applyGroups(plan, open, done, closedTasks)
      open.clear()
      for (const task of grouped.open) {
        open.set(task.id, task)
        // 대표 항목은 닫혔지만 카드가 남은 경우에도 카드를 누르면 그 항목의 대화를 연다.
        const owner = tasks.get(task.id)?.item
        if (task.closed && task.chatAt.kind === 'item' && owner?.owner.botId) {
          talkable.set(task.id, { botId: owner.owner.botId, chatId: owner.chat?.id ?? null })
        }
      }
      done.clear()
      for (const task of grouped.done) done.set(task.id, task)
    }
    const waitingChats: WaitingChat[] = []
    const workingChats: WorkingChat[] = []
    const parentChats: ParentChat[] = []
    const chatsUnread: string[] = []
    const workersUnread: string[] = []
    const linked = new Set([...tasks.values()].flatMap(({ item }) => workingDispatches(item)))
    // 다른 컴퓨터에 맡긴 워커는 두 컴퓨터의 목록에 같은 dispatch id로 나올 수 있어 한 번만 넣는다
    const workerCards = new Map<string, WorkingChat>()
    const doneWorkers = new Map<string, DoneWorker>()
    const doneWorkersUnread: string[] = []
    const seen = await Promise.all(
      (await chats).map(async (read) => {
        const { computer, states } = read
        const bots = computers.get(computer)!
        const off = computer !== null && offline.has(computer)
        const [cards, ended] = off
          ? [[], null]
          : await Promise.all([
              readWorkerCards(computer, bots, linked, states).catch(() => null),
              readDoneWorkers(computer, bots, linked).catch(() => ({ cards: [], complete: false }))
            ])
        return { ...read, cards, ended }
      })
    )
    const loose = (known.loose ??= new Map())
    // 다시 본 것은 맨 뒤로 옮겨, 오래 보지 못한 것부터 지워지게 한다
    const remember = (task: LooseTask) => {
      loose.delete(task.id)
      loose.set(task.id, task)
    }
    for (const { computer, found, states, agentOf, complete, cards, ended } of seen) {
      /** 대화 카드의 값. 누르면 열 대화와 답글·종료의 대상, 대시보드가 읽을 것도 남긴다 */
      const placeChat = (bot: Bot, chat: Chat, chatWork: boolean) => {
        const id = `chat:${chat.id}`
        if (!computer) talkable.set(id, { botId: bot.id, chatId: chat.id })
        // 0.9.12 일하는 대화 작업 카드만 「완료로 종료」·「취소로 종료」를 받는다
        replyable.set(id, { number: null, botId: bot.id, chatId: chat.id, computer, on: bot.server?.on ?? null, ...(chatWork ? { chatWork: true } : {}) })
        const labels = { bot: botLabel(bot.name, computer), botId: bot.id, projects: [] }
        const answerAt: AnswerAt = computer ? { kind: 'computer', name: computer } : { kind: 'chat' }
        // 대화는 Orca가 AI 이름만 알려 준다. 모델과 추론 강도는 모른다.
        const agent = agentOf.get(chat.id)
        const ai: Ai = { computer, runners: agent ? [{ agent, model: null, effort: null, configured: false }] : [], unread: false }
        const title = chatWorkTitle(chat)
        remember({ id, title, labels, ai, on: bot.server ? ['--environment', bot.server.on] : [], botId: bot.id, chatId: chat.id })
        return { id, title, labels, answerAt, ai }
      }
      // 항목으로 보이는 일을 대화로 한 번 더 세지 않는다
      const itemed = (bot: Bot, chat: Chat) => busyChats.has(chat.id) || busyBots.has(bot.id)
      for (const { card, task } of ended?.cards ?? []) {
        if (doneWorkers.has(card.id)) continue
        doneWorkers.set(card.id, card)
        remember(task)
      }
      // 워커 목록부터 읽지 못한 컴퓨터는 workersUnread가 알린다
      if (cards && ended && !ended.complete) doneWorkersUnread.push(computer ?? tr`이 컴퓨터`)
      if (!cards) workersUnread.push(computer ?? tr`이 컴퓨터`)
      // 워커 카드가 있는 대화는 같은 일을 대화 작업으로 한 번 더 세지 않고, 워커 카드를 묶는 부모로만 둔다
      const shownChats = new Set<string>()
      for (const { card, from } of cards ?? []) {
        if (from) {
          const { chat } = chatOf.get(from.chatId)!
          card.parent = `chat:${chat.id}`
          if (!shownChats.has(from.chatId)) {
            shownChats.add(from.chatId)
            const bot = computers.get(computer)!.find(({ id }) => id === from.botId)!
            const listed = states.get(chat.id)
            const state = listed ? (CHAT_STATES[listed] ?? 'unknown') : complete ? 'closed' : 'unknown'
            const chatWork = state === 'working' && !itemed(bot, chat)
            parentChats.push({ ...placeChat(bot, chat, chatWork), state, chatWork })
          }
        }
        const shown = workerCards.get(card.id)
        if (shown) {
          // 맡긴 대화는 맡긴 쪽 컴퓨터의 기록에만 있다
          if (card.parent) shown.parent ??= card.parent
          continue
        }
        workerCards.set(card.id, card)
        const on = computers.get(computer)![0].server?.on ?? null
        const { id, title, labels, ai } = card
        remember({ id, title, labels, ai, on: on ? ['--environment', on] : [], botId: from?.botId ?? null, chatId: from?.chatId ?? null })
        if (!from) continue
        if (!computer) talkable.set(card.id, from)
        replyable.set(card.id, { number: null, ...from, computer, on, chatWork: true, worker: { id: card.worker!.id, title: card.title } })
      }
      if (!complete && !(computer && offline.has(computer))) {
        chatsUnread.push(computer ?? tr`이 컴퓨터`)
      }
      for (const { bot, chat, working } of found) {
        if (working && (itemed(bot, chat) || shownChats.has(chat.id.toLowerCase()))) continue
        const placed = placeChat(bot, chat, working)
        if (working) workingChats.push(placed)
        else waitingChats.push({ id: placed.id, title: chat.title, labels: placed.labels, answerAt: placed.answerAt })
      }
    }
    for (const id of loose.keys()) {
      if (loose.size <= LOOSE_KEPT) break
      loose.delete(id)
    }
    cache = kept
    talking.clear()
    for (const [id, target] of talkable) talking.set(id, target)
    opening.clear()
    for (const [id, target] of openable) opening.set(id, target)
    remote.clear()
    for (const [id, target] of askable) remote.set(id, target)
    replying.clear()
    for (const [id, target] of replyable) replying.set(id, target)
    known.tasks = tasks
    known.owners = owners
    known.away = new Map()
    for (const [computer, tasks] of doneBy) {
      if (!offline.has(computer)) lastDone.set(computer, { readAt: now, tasks })
    }
    for (const computer of offline) {
      for (const task of lastDone.get(computer)?.tasks ?? []) {
        // 일부는 이번에 읽었을 수 있다. 새로 읽은 것이 먼저다.
        if (task.closedAt >= since && !open.has(task.id) && !done.has(task.id)) {
          // 끊긴 컴퓨터에는 보낼 수 없어 글 칸을 열지 않는다
          done.set(task.id, { ...task, replyBlocked: tr`${computer}의 Orca에서 답하세요` })
          known.away.set(task.id, computer)
        }
      }
    }
    return {
      readAt: now,
      open: [...open.values()],
      waitingChats,
      workingChats: [...workerCards.values(), ...workingChats],
      parentChats,
      chatsUnread,
      workersUnread,
      done: [...done.values()].sort((a, b) => b.closedAt - a.closedAt),
      doneWorkers: [...doneWorkers.values()].sort((a, b) => b.closedAt - a.closedAt),
      doneWorkersUnread,
      offline: [...offline].map((name) => ({
        name,
        doneReadAt: lastDone.get(name)?.readAt ?? null
      }))
    }
  }
}

type Host = { call(method: string, params: Record<string, unknown>): Promise<unknown> }

/**
 * 워커 줄을 누름. 살아 있는 터미널 워커는 그 터미널까지(terminal.focus), 아니면 그 작업 공간(workspace.open)을 Orca에 띄운다.
 * 대화형 워커의 대화 탭을 앞으로 가져오는 공식 방법은 없어 작업 공간까지만 연다.
 * 패널은 화면에 보낸 id만 보낸다. 넘기는 값은 마지막으로 읽은 자료에서 꺼낸다
 */
export async function openWorker(host: Host, opening: Opening, task: unknown, worker: unknown): Promise<void> {
  const target = typeof task === 'string' && typeof worker === 'string' ? opening.get(openingKey(task, worker)) : undefined
  if (!target) throw new Error(tr`이 컴퓨터에서 열 수 있는 워커가 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
  if (target.terminal) {
    const shown = (await host.call('terminal.focus', { terminalId: target.terminal }).catch(() => null)) as { focused?: boolean } | null
    if (shown?.focused) return
    // 터미널을 찾지 못했으면 작업 공간이라도 연다.
  }
  if (!target.workspace) throw new Error(tr`워커의 터미널을 앞으로 가져오지 못했습니다.`)
  await host.call('workspace.open', { workspaceId: target.workspace })
}
