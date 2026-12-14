// 모든 봇의 항목을 읽어 화면에 보낼 자료로 정리한다. 읽기 명령만 쓰고, 대화를 여는 openChat만 예외다.
import type { RunOrca } from './cli'
import type { AnswerAt, Board, DoneTask, Labels, OpenTask } from './protocol'
import { estimate, minutesIn, parseSteps, WORKING, type ItemEvent } from './steps'

type Bot = { id: string; name: string; server?: { name: string; on: string } }

export type Item = {
  uid: string
  number: number
  title: string
  description: string | null
  status: string
  assignee: { kind: string; name?: string | null } | null
  owner: { name: string | null; botId?: string }
  /** 항목을 맡은 대화. gone이면 지워진 대화다 */
  chat?: { id: string; gone?: boolean } | null
  question: { eventId: string; text: string } | null
  wait: { text: string } | null
  version: number
  lastEventId: string
  createdAt: number
  updatedAt: number
  closedAt: number | null
  links: { kind: string; ref: string }[]
}

type Workers = {
  workers: { dispatchId: string; workspace: string | null }[]
  nextCursor?: string | null
}

type Ask = { questions?: { prompt?: string }[] }

/** 마지막으로 읽은, 답을 기다리는 일 가운데 이 컴퓨터에서 열 수 있는 대화. 열쇠는 항목 uid */
export type AskingChat = Map<string, { botId: string; chatId: string }>

const COMPUTERS: Record<string, string> = { windows: '윈도우', mac: '맥' }

export function weekStart(now: number): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day.getTime()
}

/** 설명의 「프로젝트: 이름」 줄. 워커 없이 봇이 직접 한 작업도 프로젝트를 알 수 있다 */
export function writtenProjects(description: string | null): string[] {
  const found = /^[ \t]*(?:[-*][ \t]+)?프로젝트[ \t]*:[ \t]*(.+)$/m.exec(description ?? '')
  const names = (found?.[1] ?? '').split(',').map((name) => name.replace(/[`*]/g, '').trim())
  return [...new Set(names.filter(Boolean))]
}

function dispatches(item: Item): string[] {
  return item.links.flatMap((link) => (link.kind === 'dispatch' ? link.ref : []))
}

function workedMinutes(events: ItemEvent[], to: number): number | null {
  const minutes = minutesIn(events, WORKING, 0, to)
  return minutes > 0 ? minutes : null
}

function firstLine(text: string): string {
  return (text.split('\n').find((line) => line.trim()) ?? '').replace(/[*`#]/g, '').trim()
}

function questionOf(item: Item, events: ItemEvent[]): string | null {
  if (!item.question) return null
  const { eventId, text } = item.question
  const ask = events.find((event) => event.id === eventId)?.data.ask as Ask | undefined
  const prompts = (ask?.questions ?? []).flatMap(({ prompt }) => prompt ?? [])
  return prompts.join(' / ') || firstLine(text) || null
}

/** 답을 기다리기 시작한 시각. 기다리는 동안 질문을 고쳐 다시 물어도 처음 물은 때부터 센다 */
function askedAt(events: ItemEvent[]): number | null {
  let at: number | null = null
  for (const event of events) {
    const to =
      event.kind === 'made' ? event.data.status : event.kind === 'status' ? event.data.to : null
    if (to === 'needs_you') at ??= event.at
    else if (to) at = null
  }
  return at
}

function answerAt(item: Item, computer: string | null): AnswerAt {
  // 다른 컴퓨터의 대화는 이 명령으로 열어도 그 컴퓨터의 Orca 창에 열린다.
  if (computer) return { kind: 'computer', name: computer }
  return item.chat && !item.chat.gone && item.owner.botId ? { kind: 'chat' } : { kind: 'none' }
}

function openTask(
  item: Item,
  events: ItemEvent[],
  labels: Labels,
  computer: string | null,
  now: number
): OpenTask {
  const steps = parseSteps(item.description)
  return {
    id: item.uid,
    title: item.title,
    status: item.status as OpenTask['status'],
    labels,
    steps: steps.map(({ name, state }) => ({ name, state })),
    ...estimate(steps, events, now),
    minutes: workedMinutes(events, now),
    waitsOn: item.status === 'waiting' ? (item.wait?.text ?? null) : null,
    question: item.status === 'needs_you' ? questionOf(item, events) : null,
    askedAt: item.status === 'needs_you' ? askedAt(events) : null,
    answerAt: item.status === 'needs_you' ? answerAt(item, computer) : null
  }
}

/** 패널은 항목 uid만 보낸다. 명령에 넣는 값은 모두 마지막으로 읽은 자료에서 꺼낸다 */
export async function openChat(runOrca: RunOrca, asking: AskingChat, id: unknown): Promise<void> {
  const chat = typeof id === 'string' ? asking.get(id) : undefined
  if (!chat) throw new Error('지금 답을 기다리는 일이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.')
  const { focused } = (await runOrca([
    'bot', 'chats', 'open', chat.chatId, '--bot', chat.botId, '--focus'
  ])) as { focused?: boolean }
  if (!focused) throw new Error('대화를 열었지만 화면 앞으로 가져오지 못했습니다. 봇의 탭에서 확인하세요.')
}

export function createBoardReader(runOrca: RunOrca, asking: AskingChat = new Map()) {
  // 바뀌지 않은 항목의 기록은 다시 읽지 않는다. 화면에 보이는 항목만 남긴다.
  let cache = new Map<string, { stamp: string; events: ItemEvent[] }>()

  // 컴퓨터마다 끝까지 읽은 마지막 끝낸 작업. 컴퓨터가 꺼지면 이것을 보인다.
  // 남은 작업은 진행률이 금방 낡으므로 남기지 않는다.
  const lastDone = new Map<string, { readAt: number; tasks: DoneTask[] }>()

  // 워커가 일한 프로젝트는 바뀌지 않으므로 한 번 찾으면 다시 묻지 않는다. 없는 워커는 null
  const projectOf = new Map<string, string | null>()

  async function findProjects(refs: Set<string>, on: string[], signal?: AbortSignal) {
    const { repos } = (await runOrca(['repo', 'list', ...on], signal)) as {
      repos: { id: string; displayName: string }[]
    }
    const names = new Map(repos.map((repo) => [repo.id, repo.displayName]))
    let cursor: string | null | undefined
    do {
      const more = cursor ? ['--cursor', cursor] : []
      const page = (await runOrca(
        ['orchestration', 'worker-list', ...more, ...on],
        signal
      )) as Workers
      for (const { dispatchId, workspace } of page.workers) {
        if (!refs.delete(dispatchId)) continue
        // workspace는 「저장소 id::폴더」다. Orca에서 지운 저장소는 폴더 이름을 쓴다.
        const [repo, path = ''] = (workspace ?? '').split('::')
        projectOf.set(dispatchId, names.get(repo) ?? (path.split(/[\\/]/).pop() || null))
      }
      cursor = page.nextCursor
    } while (cursor && refs.size)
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

  return async function readBoard(now: number, signal?: AbortSignal): Promise<Board> {
    const roster = (await runOrca(['bot', 'list'], signal)) as {
      bots: Bot[]
      unreachable?: { name: string }[]
    }
    const offline = new Set((roster.unreachable ?? []).map(({ name }) => COMPUTERS[name] ?? name))
    const since = weekStart(now)
    const open = new Map<string, OpenTask>()
    const done = new Map<string, DoneTask>()
    const chats: AskingChat = new Map()
    const doneBy = new Map<string, DoneTask[]>()
    const kept: typeof cache = new Map()
    // 같은 컴퓨터의 봇들은 워커 목록을 차례로 물어, 앞에서 찾은 것을 다시 묻지 않는다.
    const asked = new Map<string, Promise<void>>()

    function learnProjects(items: Item[], on: string[]): Promise<void> {
      const computer = on.join(' ')
      const turn = (asked.get(computer) ?? Promise.resolve()).then(async () => {
        const refs = new Set(items.flatMap(dispatches).filter((ref) => !projectOf.has(ref)))
        // 프로젝트 이름을 몰라도 작업은 보여야 하므로 실패는 넘기고 다음 갱신에 다시 묻는다.
        if (refs.size) await findProjects(refs, on, signal).catch(() => undefined)
      })
      asked.set(computer, turn)
      return turn
    }

    function labelsOf(item: Item, computer: string | null): Labels {
      const name = item.assignee?.kind === 'owner' ? '주인' : item.assignee?.name
      const written = writtenProjects(item.description)
      const worked = dispatches(item).flatMap((ref) => projectOf.get(ref) ?? [])
      const bot = name ?? item.owner.name ?? '봇'
      return {
        bot: computer && computer !== bot ? `${bot}(${computer})` : bot,
        projects: written.length ? written : [...new Set(worked)]
      }
    }

    async function readBot(bot: Bot, computer: string | null) {
      const [openItems, doneItems] = await Promise.all([
        list(bot, [], 0, signal),
        list(bot, ['--status', 'done'], since, signal)
      ])
      const items = [...openItems, ...doneItems.filter((item) => (item.closedAt ?? 0) >= since)]
      await learnProjects(items, bot.server ? ['--environment', bot.server.on] : [])
      // CLI를 항목마다 한 번씩 띄우므로 봇마다 네 개씩만 동시에 읽는다.
      const queue = items.values()
      const readEvents = async () => {
        for (const item of queue) {
          const stamp = `${item.version} ${item.lastEventId}`
          let entry = cache.get(item.uid)
          if (entry?.stamp !== stamp) {
            const on = bot.server ? ['--environment', bot.server.on] : []
            const shown = (await runOrca(
              ['bot', 'item', 'show', String(item.number), ...on],
              signal
            )) as { events: ItemEvent[] }
            entry = { stamp, events: shown.events }
          }
          kept.set(item.uid, entry)
          const { events } = entry
          const labels = labelsOf(item, computer)
          if (item.status === 'done') {
            const closedAt = item.closedAt ?? item.updatedAt
            const minutes = workedMinutes(events, closedAt)
            const task = { id: item.uid, title: item.title, labels, closedAt, minutes }
            done.set(item.uid, task)
            if (computer) doneBy.get(computer)?.push(task)
          } else {
            open.set(item.uid, openTask(item, events, labels, computer, now))
            const { chat, owner } = item
            if (open.get(item.uid)?.answerAt?.kind === 'chat' && chat && owner.botId) {
              chats.set(item.uid, { botId: owner.botId, chatId: chat.id })
            }
          }
        }
      }
      await Promise.all([1, 2, 3, 4].map(readEvents))
    }

    await Promise.all(
      roster.bots.map(async (bot) => {
        const name = bot.server?.name
        const computer = name ? (COMPUTERS[name] ?? name) : null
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
    cache = kept
    asking.clear()
    for (const [id, chat] of chats) asking.set(id, chat)
    for (const [computer, tasks] of doneBy) {
      if (!offline.has(computer)) lastDone.set(computer, { readAt: now, tasks })
    }
    for (const computer of offline) {
      for (const task of lastDone.get(computer)?.tasks ?? []) {
        // 일부는 이번에 읽었을 수 있다. 새로 읽은 것이 먼저다.
        if (task.closedAt >= since && !open.has(task.id) && !done.has(task.id)) {
          done.set(task.id, task)
        }
      }
    }
    return {
      readAt: now,
      open: [...open.values()],
      done: [...done.values()].sort((a, b) => b.closedAt - a.closedAt),
      offline: [...offline].map((name) => ({
        name,
        doneReadAt: lastDone.get(name)?.readAt ?? null
      }))
    }
  }
}
