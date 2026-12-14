// 작업 현황에서 연 카드에 답하면 오른쪽 사이드바를 작업 현황으로 되돌린다.
// 카드로 가면 패널이 닫히므로 worker가 지켜본다. 확실하지 않으면 화면을 바꾸지 않고 그만둔다.
import type { RunOrca } from './cli'
import { currentPlace } from './tab'

type Target = { botId: string; item: number } | { botId: string; chatId: string }
type Event = { kind: string; at: number; actor?: { kind?: string }; data: { answers?: string } }

type Tools = {
  run: RunOrca
  tabFolder: string
  openBoard: () => Promise<void>
  /** Orca에 거는 가벼운 요청. Orca는 5분 동안 오간 것이 없는 worker를 멈추는데, CLI 실행은 여기에 들지 않는다 */
  stayAwake: () => Promise<unknown>
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

const EVERY = 3000
/** 읽을 때마다 CLI를 띄우므로, 카드를 오래 열어 두면 간격을 늘린다 */
const LONG = 10 * 60_000
const EVERY_LONG = 6000
/** 보던 곳은 네 번에 한 번만 확인한다. 카드가 열리는 시간도 벌어 준다 */
const PLACE_EVERY = 4
/**
 * 답한 지 이보다 지났으면 이미 다른 일을 하고 있을 수 있다(잠들기 전에 답한 때 등).
 * 늘린 간격에서 읽기 한 번이 시간 초과(15초)로 실패해도 넘지 않는다: 6 + 15 + 6초
 */
const LATE = 30_000
/** 카드를 여는 동안 화면이 옮겨 가며 패널이 잠깐 열릴 수 있다 */
const SETTLE = 5000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function createComeback({ run, tabFolder, openBoard, stayAwake, now = Date.now, wait = sleep }: Tools) {
  let current: { panel: string; since: number } | null = null

  /** 답했으면 true, 아직이면 false, 답 없이 끝났으면 null */
  async function itemAnswered(item: number, since: number): Promise<boolean | null> {
    const shown = (await run(['bot', 'item', 'show', String(item)])) as {
      item: { status: string }
      events: Event[]
    }
    if (shown.item.status === 'needs_you') return false
    const answers = shown.events.filter(
      ({ kind, at, actor, data }) =>
        kind === 'commented' && data.answers && actor?.kind === 'owner' && at >= since
    )
    const last = Math.max(...answers.map(({ at }) => at))
    return answers.length && now() - last <= LATE ? true : null
  }

  /** 대화에는 답한 기록이 없어 기다림이 풀렸는지만 안다 */
  async function chatFree(chatId: string): Promise<boolean | null> {
    const { agents } = (await run(['agent', 'list'])) as {
      agents: { orcaSessionId: string | null; state: string }[]
    }
    const chat = agents.find(({ orcaSessionId }) => orcaSessionId === chatId)
    return chat ? chat.state !== 'blocked' && chat.state !== 'waiting' : null
  }

  async function atBot(botId: string): Promise<boolean> {
    const place = await currentPlace(run, tabFolder)
    return place !== null && place !== 'tab' && place.kind === 'bot' && place.botId === botId
  }

  return {
    /** 카드나 대화를 연 뒤 부른다. 앞서 지켜보던 것은 그만둔다 @param since 누른 시각 */
    async watch(target: Target, panel: string, since = now()): Promise<void> {
      const mine = { panel, since }
      current = mine
      let free = 0
      /** 대화가 기다리는 것을 마지막으로 본 시각 */
      let blockedAt = since
      let failure: unknown = null
      for (let turn = 1; ; turn++) {
        await wait(free || now() - since < LONG ? EVERY : EVERY_LONG)
        if (current !== mine) return
        let answered: boolean | null = false
        try {
          if ('item' in target) answered = await itemAnswered(target.item, since)
          else {
            answered = await chatFree(target.chatId)
            // 승인이 잇달아 뜨는 틈에 돌아오지 않도록 두 번 이어 풀려 있어야 한다.
            free = answered ? free + 1 : 0
            if (!free) blockedAt = now()
            else if (now() - blockedAt > LATE) answered = null
            else if (free === 1) answered = false
          }
        } catch {} // 잠깐 읽지 못한 것은 다음에 다시 본다.
        if (answered === null) break
        if (turn % PLACE_EVERY === 0) await stayAwake().catch(() => undefined)
        if (!answered && turn % PLACE_EVERY) continue
        // 어디를 보고 있는지 모르면 화면을 바꾸지 않고 다음에 다시 본다.
        const there = await atBot(target.botId).catch(() => null)
        if (there === false) break
        if (current !== mine) return
        if (!answered || !there) continue
        try {
          await openBoard()
          failure = null
          break
        } catch (error) {
          failure = error
        }
      }
      if (current === mine) current = null
      if (failure) throw failure
    },
    /** 작업 현황이 다시 열려 자료를 읽었다 */
    boardSeen(panel: string): void {
      if (current && panel !== current.panel && now() - current.since > SETTLE) current = null
    },
    stop(): void {
      current = null
    }
  }
}
