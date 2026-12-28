// 카드의 「완료로 종료」·「취소로 종료」(0.9.11). 주인이 끝난 것으로 본 작업을 한 번에 멈춘다.
// 플러그인은 항목을 닫을 수 없다(Orca는 봇 자신의 대화에서 부른 bot item done·cancel만 받음). 그래서
// ① 그 항목에 연결된 dispatch 가운데 살아 있는 워커만 worker-stop으로 멈추고 ② 답글과 같은 길로 담당 봇에게 닫기를 지시한다.
// 항목은 봇이 닫으므로 봇이 따르지 않으면 열린 채 남는다. 워커 멈춤이 하나라도 실패하면 봇에게 보내지 않는다.
// 0.9.52 항목 없이 도는 워커의 카드는 그 워커 하나만 멈추고, 맡긴 대화에 그 워커의 일만 끝났다고 알린다.
// 0.9.12 항목 없는 대화 작업 카드도 같다. 닫을 항목이 없어 ① 그 대화가 맡긴 살아 있는 워커만 멈추고 ② 그 대화에 종료를 알린다.
import { readLive, readLiveWorkers, readOrigin } from './board'
import { OrcaTimeout, type RunOrca } from './cli'
import { sendReply, SentUnknown, type Replying } from './reply'
import type { Board, OpenTask } from './protocol'
import { say, tr, words } from '../panel/i18n.js'

export type StopKind = 'done' | 'canceled'

export type StopResult = {
  /** 멈춘 워커 수 */
  stopped: number
  /** 봇 대화가 하던 차례가 끝나야 읽음 */
  queued: boolean
}

/** 봇에게 적어 보내는 닫는 까닭. 항목 기록에 남는다 */
export const STOP_REASON = '사용자가 작업보드에서 종료함'

const NAMES: Record<StopKind, string> = words({ done: '완료', canceled: '취소' }, '상태')

/** 봇이 그대로 실행할 닫기 명령. 옵션은 bot item done·cancel 도움말의 모양이다 */
export function closeCommand(kind: StopKind, number: number): string {
  return kind === 'done'
    ? `orca bot item done ${number} --force --reason "${say(STOP_REASON)}"`
    : `orca bot item cancel ${number} --reason "${say(STOP_REASON)}" --force`
}

/**
 * 봇에게 가는 글(머리말 [항목 #N에 이어서]는 sendReply가 붙임).
 * number가 null이면 대화 작업 카드의 글이다(0.9.12). 닫을 항목이 없어 닫기 명령을 넣지 않는다.
 * worker면 워커 카드의 글이다(0.9.52). 어느 워커인지는 머리말(workerHead)이 말하고, 대화의 다른 일은 이어서 하게 한다
 */
export function stopText(kind: StopKind, number: number | null, stopped: number, worker = false): string {
  if (worker) {
    return [
      tr`사용자가 작업보드에서 이 워커에게 맡긴 작업을 「${NAMES[kind]}」로 종료했습니다. 사용자가 직접 내린 지시로 처리하세요. 이 워커는 작업보드가 멈췄습니다.`,
      tr`- 이 작업의 워커를 다시 시작하지 말고, 이 작업의 시험·검증·남은 단계도 더 진행하지 마세요.`,
      tr`- 이 대화의 다른 일과 다른 워커는 멈추지 말고 그대로 이어서 하세요.`,
      tr`- 이 워커의 작업공간과 브랜치는 지우지 말고 그대로 두세요. 커밋하지 않은 변경도 그대로 둡니다.`,
      tr`- 사용자에게는 한두 줄로만 알리세요.`
    ].join('\n')
  }
  const chat = number === null
  return [
    tr`사용자가 작업보드에서 이 ${chat ? tr`대화 ` : ''}작업을 「${NAMES[kind]}」로 종료했습니다. 사용자가 직접 내린 지시로 처리하세요.${stopped ? tr` 이 ${chat ? tr`대화가 맡긴` : tr`항목에 연결된`} 워커 ${stopped}개는 작업보드가 멈췄습니다.` : ''}`,
    tr`- 워커를 다시 시작하지 말고, 시험·검증·남은 단계도 더 진행하지 마세요.`,
    ...(chat ? [] : [tr`- 지금 이 항목을 닫으세요: ${closeCommand(kind, number)}`]),
    tr`- 워커의 작업공간과 브랜치는 지우지 말고 그대로 두세요. 커밋하지 않은 변경도 그대로 둡니다.`,
    tr`- ${chat ? '' : tr`닫은 뒤 `}사용자에게는 한두 줄로만 알리세요.`
  ].join('\n')
}

/**
 * 0.9.12 대화 작업 카드: 그 대화가 맡긴 살아 있는 워커. 워커마다 dispatch-show로 맡긴 대화(creator_orca_session_id)를 보고,
 * 보여 준 dispatch가 그 워커 자신이고 맡긴 대화가 이 대화일 때만 고른다. 항목에 이어진 워커(origin_ref가 bot-item)는 그 항목 카드의 것이라 고르지 않는다.
 * 이름이나 프로젝트로는 고르지 않으며, 하나라도 읽지 못하면 던진다(아무것도 멈추지 않음)
 * @param only 워커 카드면 그 워커의 dispatch id. 다른 워커는 보지도 않는다
 */
async function chatWorkers(runOrca: RunOrca, chatId: string, on: string[], only?: string): Promise<string[]> {
  const workers = (await readLiveWorkers(runOrca, on)).filter(({ dispatchId }) => only === undefined || dispatchId === only)
  const creator = chatId.toLowerCase()
  const mine = await Promise.all(
    workers.map(async (worker) => {
      const origin = await readOrigin(runOrca, worker, on)
      return origin?.chatId === creator && !origin.itemed ? [worker.dispatchId] : []
    })
  )
  return mine.flat()
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * @param id 패널이 보낸 작업 id. 명령에 넣는 값은 마지막으로 읽은 자료(replying)에서만 꺼낸다
 * 멈출 워커는 그 항목의 dispatch 링크(replying의 dispatches), 대화 작업 카드면 그 대화가 맡긴 워커로만 정하고, 이름이나 프로젝트로 고르지 않는다
 */
export async function stopTask(runOrca: RunOrca, replying: Replying, id: unknown, kind: unknown): Promise<StopResult> {
  if (kind !== 'done' && kind !== 'canceled') throw new Error(tr`종료 방법을 알 수 없습니다.`)
  const target = typeof id === 'string' ? replying.get(id) : undefined
  const chatId = target?.chatWork ? target.chatId : null
  if (!target || (chatId === null && (!target.dispatches || target.number === null))) {
    throw new Error(tr`지금 종료할 수 있는 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
  }
  if (!target.botId) throw new Error(tr`이 작업의 봇을 몰라 종료할 수 없습니다.`)
  const on = target.on ? ['--environment', target.on] : []
  const dispatches = target.dispatches ?? []

  let refs: string[] = []
  try {
    if (chatId !== null) refs = await chatWorkers(runOrca, chatId, on, target.worker?.id)
    else if (dispatches.length) {
      const live = await readLive(runOrca, on)
      refs = dispatches.filter((ref) => live.has(ref))
    }
  } catch (error) {
    throw new Error(tr`워커 목록을 읽지 못해 아무것도 하지 않았습니다. (${message(error)})`)
  }

  if (target.worker && !refs.length) throw new Error(tr`이 워커는 이미 끝났거나 멈춰 아무것도 하지 않았습니다. 새로고침해 주세요.`)

  // 워커마다 따로 멈추고, 하나가 실패해도 나머지는 멈춘다
  const results = await Promise.allSettled(refs.map((ref) => runOrca(['orchestration', 'worker-stop', '--dispatch', ref, ...on])))
  const failed = results.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []))
  const stopped = refs.length - failed.length
  if (failed.length) {
    const unknown = failed.some((reason) => reason instanceof OrcaTimeout)
    throw new Error(
      tr`워커 ${refs.length}개 가운데 ${stopped}개를 멈췄고 ${failed.length}개는 ${unknown ? tr`멈췄는지 확인하지` : tr`멈추지`} 못했습니다. 봇에게 종료 요청은 보내지 않았습니다. (${message(failed[0])})`
    )
  }

  try {
    // 종료 글은 대화를 열 필요가 없어 여는 함수는 아무것도 하지 않는다
    const sent = await sendReply(runOrca, replying, id, stopText(kind, target.number, stopped, !!target.worker), async () => undefined)
    return { stopped, queued: sent.queued }
  } catch (error) {
    if (error instanceof SentUnknown) throw new Error(tr`${stopped ? tr`워커 ${stopped}개를 멈췄습니다. ` : ''}봇에게 종료 요청을 ${message(error)}`)
    throw new Error(tr`${stopped ? tr`워커 ${stopped}개를 멈췄지만 ` : ''}봇에게 종료 요청을 보내지 못했습니다. ${message(error)}`)
  }
}

/**
 * 종료를 요청했지만 아직 열린 카드(0.9.12부터 일하는 대화 작업 카드 포함)에 「종료 요청함」을 입힌다. 이번에 읽은 남은 작업에 없는 기록(닫힘)은 지운다.
 * 읽지 못한 컴퓨터가 있으면 닫힌 것인지 알 수 없어 지우지 않고, 다시 읽었을 때 지운다.
 * 기록은 worker 메모리에만 있어 Orca를 다시 켜면 사라진다
 */
export function applyStopAsked(board: Board, asked: Map<string, StopKind>): Board {
  if (!asked.size) return board
  const seen = new Set<string>()
  const mark = (task: OpenTask): OpenTask => {
    seen.add(task.id)
    const kind = asked.get(task.id)
    const members = task.members.map((member) => (member.closedAt === null ? { ...member, task: mark(member.task) } : member))
    return kind ? { ...task, stopAsked: kind, members } : { ...task, members }
  }
  const open = board.open.map(mark)
  const workingChats = board.workingChats.map((chat) => {
    seen.add(chat.id)
    const kind = asked.get(chat.id)
    return kind ? { ...chat, stopAsked: kind } : chat
  })
  // 부모로만 보이는 대화도 일하는 동안 표시를 남긴다
  const parentChats = board.parentChats?.map((chat) => {
    const kind = chat.chatWork ? asked.get(chat.id) : undefined
    if (!kind) return chat
    seen.add(chat.id)
    return { ...chat, stopAsked: kind }
  })
  if (!board.offline.length && !board.chatsUnread.length && !board.workersUnread?.length) for (const id of [...asked.keys()]) if (!seen.has(id)) asked.delete(id)
  return { ...board, open, workingChats, ...(parentChats ? { parentChats } : {}) }
}
