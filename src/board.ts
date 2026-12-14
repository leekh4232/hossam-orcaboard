// 모든 봇의 항목을 읽어 화면에 보낼 자료로 정리한다. 읽기 명령만 쓴다.
import type { RunOrca } from './cli'
import type { Board, DoneTask, OpenTask } from './protocol'
import { estimate, minutesIn, parseSteps, WORKING, type ItemEvent } from './steps'

type Bot = { id: string; name: string; server?: { name: string; on: string } }

export type Item = {
  uid: string
  number: number
  title: string
  description: string | null
  status: string
  assignee: { kind: string; name?: string | null } | null
  owner: { name: string | null }
  question: { eventId: string; text: string } | null
  wait: { text: string } | null
  version: number
  lastEventId: string
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

type Ask = { questions?: { prompt?: string }[] }

const COMPUTERS: Record<string, string> = {
  darwin: '맥',
  win32: '윈도우',
  windows: '윈도우',
  mac: '맥'
}

export function weekStart(now: number): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day.getTime()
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

export function openTask(item: Item, events: ItemEvent[], computer: string, now: number): OpenTask {
  const steps = parseSteps(item.description)
  const who = item.assignee?.kind === 'owner' ? '주인' : (item.assignee?.name ?? item.owner.name)
  return {
    id: item.uid,
    title: item.title,
    status: item.status as OpenTask['status'],
    who: `${who ?? '봇'}(${computer})`,
    steps: steps.map(({ name, state }) => ({ name, state })),
    ...estimate(steps, events, now),
    minutes: workedMinutes(events, now),
    waitsOn: item.status === 'waiting' ? (item.wait?.text ?? null) : null,
    question: item.status === 'needs_you' ? questionOf(item, events) : null,
    askedAt: item.status === 'needs_you' ? askedAt(events) : null
  }
}

export function createBoardReader(runOrca: RunOrca, platform: string) {
  // 바뀌지 않은 항목의 기록은 다시 읽지 않는다. 화면에 보이는 항목만 남긴다.
  let cache = new Map<string, { stamp: string; events: ItemEvent[] }>()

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
    const kept: typeof cache = new Map()

    async function readBot(bot: Bot, computer: string) {
      const [openItems, doneItems] = await Promise.all([
        list(bot, [], 0, signal),
        list(bot, ['--status', 'done'], since, signal)
      ])
      const items = [...openItems, ...doneItems.filter((item) => (item.closedAt ?? 0) >= since)]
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
          if (item.status === 'done') {
            const closedAt = item.closedAt ?? item.updatedAt
            const minutes = workedMinutes(events, closedAt)
            done.set(item.uid, { id: item.uid, title: item.title, closedAt, minutes })
          } else {
            open.set(item.uid, openTask(item, events, computer, now))
          }
        }
      }
      await Promise.all([1, 2, 3, 4].map(readEvents))
    }

    await Promise.all(
      roster.bots.map(async (bot) => {
        const name = bot.server?.name
        const computer = name ? (COMPUTERS[name] ?? name) : (COMPUTERS[platform] ?? '이 컴퓨터')
        try {
          await readBot(bot, computer)
        } catch (error) {
          // 다른 컴퓨터는 읽는 도중에도 끊길 수 있다. 이 컴퓨터의 실패는 숨기지 않는다.
          if (!name || signal?.aborted) throw error
          offline.add(computer)
        }
      })
    )
    cache = kept
    return {
      readAt: now,
      open: [...open.values()],
      done: [...done.values()].sort((a, b) => b.closedAt - a.closedAt),
      offline: [...offline]
    }
  }
}
