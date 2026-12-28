// 카드의 답글 아이콘. 카드 안 글 칸에 쓴 글을 그 작업의 봇 대화에 보내고, 이 컴퓨터의 대화면 채팅창에 연다.
// 항목 카드는 글 앞에 항목 번호 머리말을 붙여 봇이 새 항목을 만들지 않고 그 항목에 이어서 하게 한다(사무실 지침 예시와 짝).
// 글은 셸을 거치지 않고 orca CLI의 인자 하나로 넘긴다(runOrca가 execFile로 실행).
import { OrcaTimeout, type RunOrca } from './cli'
import { tr } from '../panel/i18n.js'

/** 답글을 보낼 카드. 값은 모두 Orca가 준 그대로다 */
export type ReplyTarget = {
  /** 항목 번호. 항목 없는 대화 작업이면 null(머리말 없음) */
  number: number | null
  /** 모르면 null(보낼 수 없음) */
  botId: string | null
  /** 항목을 만든 대화. 모르면 null(그 봇의 홈 대화로 보냄) */
  chatId: string | null
  /** 다른 컴퓨터 봇이면 그 컴퓨터 이름. 그 대화는 이 컴퓨터의 Orca 창에 열 수 없다 */
  computer: string | null
  /** 다른 컴퓨터 봇이면 CLI의 --environment 값 */
  on: string | null
  /** 0.9.11 남은 항목 카드에만 있음: 그 항목에 연결된 dispatch id. 「완료로 종료」·「취소로 종료」가 멈출 워커를 이것으로만 고른다 */
  dispatches?: string[]
  /** 0.9.12 일하는 대화 작업 카드에만 있음. 종료 단추가 멈출 워커는 이 대화가 맡긴 것(dispatch의 creator_orca_session_id)으로만 고른다 */
  chatWork?: true
  /** 0.9.52 항목 없이 도는 워커의 카드에만 있음. 종료는 이 워커만 멈추고, 글 앞에는 어느 워커의 일인지 적는다 */
  worker?: { id: string; title: string }
}

export type Replying = Map<string, ReplyTarget>

export type ReplyResult = {
  /** 대화가 하던 차례가 끝나야 읽음(agent send의 delivery가 줄을 섬). --now를 모르는 옛 Orca로 보냈을 때 생긴다 */
  queued: boolean
  /** 보낸 뒤 그 대화를 이 컴퓨터의 채팅창에 열었는지 */
  opened: boolean
  /** 이 컴퓨터에서 열지 못했을 때의 까닭. 열었거나 다른 컴퓨터면 null */
  note: string | null
  /** 다른 컴퓨터 봇이면 그 이름 */
  computer: string | null
}

/** 답을 받지 못해 갔는지 모름. 이미 갔을 수 있어 그대로 다시 보내면 두 번 간다 */
export class SentUnknown extends Error {
  constructor() {
    super(tr`보냈는지 확인하지 못했습니다. 이미 갔을 수 있으니 봇의 대화를 확인한 뒤 다시 보내 주세요.`)
  }
}

/** 머리말. 사무실 지침 예시의 「[항목 #N에 이어서]」와 같아야 한다 */
export function replyHead(number: number): string {
  return tr`[항목 #${number}에 이어서] `
}

/** 머리말의 뜻(0.9.55). 지침이 없는 봇도 새 항목을 만들지 않게 글 끝에 한 줄로 붙인다. 앞에 두면 대화 제목이 이 줄로 보인다 */
export const replyNote = (number: number) =>
  tr`(항목 #${number}은 이미 있는 Orca 작업 항목입니다. 새 항목을 만들지 말고 그 항목의 후속 지시로 다뤄 주세요.)`

/** 봇에게 가는 글. 항목이 없으면 쓴 글 그대로이고, 앞뒤 빈칸만 지운다 */
export function replyText(number: number | null, text: string): string {
  return number === null ? text.trim() : `${replyHead(number)}${text.trim()}\n\n${replyNote(number)}`
}

/** 워커 카드의 머리말. 한 대화가 워커를 여럿 맡겼어도 어느 일인지 알게 한다. 패널의 replyLead(panel/format.js)와 같아야 한다 */
export function workerHead({ id, title }: { id: string; title: string }): string {
  return tr`[워커 「${title}」(${id})에 이어서] `
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * @param id 패널이 보낸 작업 id. 명령에 넣는 값은 마지막으로 읽은 자료(replying)에서만 꺼낸다
 * @param open 보낸 뒤 그 대화를 이 컴퓨터의 채팅창에 여는 함수(카드 누르기와 같은 방법)
 */
export async function sendReply(
  runOrca: RunOrca,
  replying: Replying,
  id: unknown,
  text: unknown,
  open: (botId: string, chatId: string) => Promise<void>
): Promise<ReplyResult> {
  const target = typeof id === 'string' ? replying.get(id) : undefined
  if (!target) throw new Error(tr`지금 남은 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
  if (typeof text !== 'string' || !text.trim()) throw new Error(tr`보낼 글을 써 주세요.`)
  const { number, botId, computer, worker } = target
  const body = `${worker ? workerHead(worker) : ''}${replyText(number, text)}`
  if (!botId) throw new Error(computer ? tr`${computer}의 Orca에서 답하세요.` : tr`이 작업의 봇을 몰라 보낼 수 없습니다.`)
  const on = target.on ? ['--environment', target.on] : []

  // 항목을 만든 대화를 모르면 그 봇의 홈 대화로 보낸다.
  let chatId = target.chatId
  if (!chatId) {
    try {
      const { chats } = (await runOrca(['bot', 'chats', '--bot', botId, ...on])) as { chats: { id: string; home?: boolean }[] }
      chatId = chats.find((chat) => chat.home)?.id ?? null
    } catch (error) {
      throw new Error(tr`이 봇의 대화를 찾지 못해 보내지 않았습니다. (${message(error)})`)
    }
    if (!chatId) throw new Error(tr`이 봇의 홈 대화를 찾지 못해 보내지 않았습니다.`)
  }

  // 닫힌 대화는 agent list에 없다. 먼저 열어야 글을 받는다.
  const { agents } = (await runOrca(['agent', 'list', ...on])) as { agents: { orcaSessionId?: string | null }[] }
  if (!agents.some((agent) => agent.orcaSessionId === chatId)) {
    try {
      await runOrca(['bot', 'chats', 'open', chatId, '--bot', botId, ...on])
    } catch (error) {
      throw new Error(tr`대화를 열지 못해 보내지 않았습니다. (${message(error)})`)
    }
  }

  let delivery = ''
  try {
    // 받으면 { status: 'accepted', receipt: { delivery: 'admitted_queued' | 'admitted_submitted' } }.
    // 거절은 CLI가 오류로 끝내므로 아래 catch로 온다.
    // --now: 대화가 일하는 중이어도 줄 세우지 않고 지금 차례에 넣는다(채팅의 「지금 보내기」와 같음). 쉬는 대화에는 보통으로 간다.
    const send = (now: boolean) =>
      runOrca(['agent', 'send', `orca_session_id:${chatId}`, body, ...(now ? ['--now'] : []), ...on])
    let sent: unknown
    try {
      sent = await send(true)
    } catch (error) {
      // --now를 모르는 옛 CLI는 보내기 전에 인자 검사에서 멈추므로 아무것도 가지 않았다. 그때만 한 번 줄 서는 보내기로 다시 보낸다.
      if (!/Unknown flag --now\b/.test(message(error))) throw error
      sent = await send(false)
    }
    const value = (sent as { receipt?: { delivery?: unknown } | null } | null)?.receipt?.delivery
    delivery = typeof value === 'string' ? value : ''
  } catch (error) {
    if (error instanceof OrcaTimeout) throw new SentUnknown()
    throw new Error(tr`보내지 못했습니다. (${message(error)})`)
  }
  const queued = delivery.includes('queued')
  if (computer) return { queued, opened: false, note: null, computer }

  // 보낸 것은 이미 갔으므로 대화를 열지 못해도 실패로 돌려주지 않는다.
  try {
    await open(botId, chatId)
  } catch (error) {
    return { queued, opened: false, note: message(error), computer: null }
  }
  return { queued, opened: true, note: null, computer: null }
}
