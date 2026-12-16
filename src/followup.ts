// 「이어서 지시」(0.9.8). 주인이 카드에 쓴 글을 그 항목을 만든 봇 대화에 보낸다.
// 글 앞에 항목 번호 표시를 붙여 봇이 새 항목을 만들지 않고 그 항목에 이어서 하게 한다(사무실 지침 예시와 짝).
// 글은 셸을 거치지 않고 orca CLI의 인자 하나로 넘긴다(runOrca가 execFile로 실행).
import type { RunOrca } from './cli'

/** 이어서 지시를 보낼 수 있는 항목. 값은 모두 Orca가 준 그대로다 */
export type Follow = Map<string, { botId: string; chatId: string; number: number }>

export type FollowUpResult = {
  /** 대화가 하던 차례가 끝나야 읽음(agent send의 delivery가 줄을 섬) */
  queued: boolean
  /** 보낸 뒤 대화를 화면 앞에 열었는지 */
  opened: boolean
  /** 열지 못했을 때의 까닭. 열었으면 null */
  note: string | null
}

/** 봇에게 가는 글. 첫 줄의 표시는 사무실 지침 예시의 「[항목 #N에 이어서]」와 같아야 한다 */
export function followUpText(number: number, text: string): string {
  return `[항목 #${number}에 이어서] ${text.trim()}`
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * @param id 패널이 보낸 작업 id. 명령에 넣는 값은 마지막으로 읽은 자료(follow)에서만 꺼낸다
 * @param open 보낸 뒤 그 대화를 화면 앞에 여는 함수(카드 누르기와 같은 방법)
 */
export async function sendFollowUp(
  runOrca: RunOrca,
  follow: Follow,
  id: unknown,
  text: unknown,
  open: () => Promise<void>
): Promise<FollowUpResult> {
  const target = typeof id === 'string' ? follow.get(id) : undefined
  if (!target) throw new Error('지금 이어서 지시할 수 있는 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.')
  if (typeof text !== 'string' || !text.trim()) throw new Error('보낼 글을 써 주세요.')
  const { botId, chatId, number } = target

  // 닫힌 대화는 agent list에 없다. 먼저 열어야 글을 받는다.
  const { agents } = (await runOrca(['agent', 'list'])) as { agents: { orcaSessionId?: string | null }[] }
  if (!agents.some((agent) => agent.orcaSessionId === chatId)) {
    try {
      await runOrca(['bot', 'chats', 'open', chatId, '--bot', botId])
    } catch (error) {
      throw new Error(`대화를 열지 못해 보내지 않았습니다. (${message(error)})`)
    }
  }

  let delivery = ''
  try {
    // 받으면 { status: 'accepted', receipt: { delivery: 'admitted_queued' | 'admitted_submitted' } }.
    // 거절은 CLI가 오류로 끝내므로 아래 catch로 온다.
    const sent = (await runOrca(['agent', 'send', `orca_session_id:${chatId}`, followUpText(number, text)])) as {
      receipt?: { delivery?: unknown } | null
    } | null
    const value = sent?.receipt?.delivery
    delivery = typeof value === 'string' ? value : ''
  } catch (error) {
    throw new Error(`보내지 못했습니다. (${message(error)})`)
  }

  // 보낸 것은 이미 갔으므로 대화를 열지 못해도 실패로 돌려주지 않는다.
  let note: string | null = null
  try {
    await open()
  } catch (error) {
    note = message(error)
  }
  return { queued: delivery.includes('queued'), opened: note === null, note }
}
