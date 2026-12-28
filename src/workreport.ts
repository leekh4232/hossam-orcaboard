// 0.9.53 「업무 보고」·「전체 업무 보고」. 답글과 같은 길(sendReply)로 봇의 Home 채팅에 업무 보고 요청을 보낸다.
// 보고서는 받은 봇이 work-report 스킬로 만들고, 여기서는 만들거나 띄우지 않는다
import { sendToHome, type BotRow } from './accounts'
import type { RunOrca } from './cli'
import type { WorkReportSent } from './protocol'
import { SentUnknown } from './reply'

/** 같은 요청을 다시 받지 않는 시간. 화면을 닫았다 열거나 다른 탭에서 눌러도 겹쳐 가지 않게 worker가 센다 */
export const REPORT_GAP_MS = 3 * 60_000

/** 봇에게 보낼 글. work-report 스킬의 기본 절차와 다른 곳을 모두 적는다. here는 버튼을 누른 컴퓨터, away는 봇이 다른 컴퓨터에 있는지 */
export function workReportText(all: boolean, here: string, away: boolean): string {
  return [
    `[작업보드 · 주인 직접 지시] 주인이 OrcaBoard의 「${all ? '전체 업무 보고' : '업무 보고'}」 버튼을 눌러 직접 시킨 업무 보고입니다. 지금 하던 일은 멈추지 말고 이어서 하면서, 이 보고도 바로 만들어 주세요.`,
    all
      ? '대상: 연결된 모든 컴퓨터에 있는 모든 봇의 진행 중인 업무 전부입니다. 총괄 팀장으로서 직접 취합해 주세요.'
      : '대상: 당신이 지금 맡고 있는 업무 전부입니다. 다른 봇의 업무는 넣지 말고, 총괄 팀장에게 넘기지 말고 직접 만들어 주세요.',
    '',
    'work-report 스킬(~/.claude/skills/work-report/SKILL.md)로 만들되, 아래는 스킬의 기본 절차보다 우선합니다.',
    '- 업무 고르기: 고르는 카드를 띄우지 않습니다. 위 대상을 모두 넣어 바로 만듭니다.',
    '- 저장: 저장하지 않고, 저장할지 묻지도 않습니다.',
    '- 보여 주기: 완성되면 묻지 않고 시스템 브라우저 창으로 바로 띄웁니다. Mac Studio에서 만들었어도 9909 포트 주소만 알리고 끝내지 말고 창을 직접 띄웁니다.',
    `- 띄울 컴퓨터: 버튼을 누른 컴퓨터는 「${here}」이고, ${away ? '당신이 있는 컴퓨터와 다릅니다' : '당신이 있는 컴퓨터와 같습니다'}. 「${here}」에서 띄우고, 거기서 띄울 수 없으면 까닭과 함께 열어 볼 주소나 파일 위치를 이 채팅에 알립니다.`,
    '- 자료: 업무 항목(Orca Items)은 쓰지 않습니다. 진행 상황은 워커 목록(orca bot work list), 작업공간 목록(orca worktree ps), 봇 대화(orca bot chats)에서 모읍니다.',
    `- 업무가 없을 때: ${all ? '진행 중인 업무가 하나도 없으면' : '맡은 업무가 없으면'} 보고서를 만들지 말고 이 채팅에 없다고 보고합니다.`
  ].join('\n')
}

export function createWorkReport(deps: {
  runOrca: RunOrca
  bots: () => Promise<BotRow[]>
  computerName: (server: string) => string
  /** 버튼을 누른 이 컴퓨터의 이름 */
  here: () => Promise<string>
  now: () => number
}) {
  /** 요청마다 보내기 시작한 시각 */
  const sentAt = new Map<string, number>()
  return async ({ botId, all }: { botId: string; all: boolean }): Promise<WorkReportSent> => {
    const key = `${all ? 'all' : 'one'}:${botId}`
    const now = deps.now()
    if (now - (sentAt.get(key) ?? -Infinity) < REPORT_GAP_MS) throw new Error('방금 같은 업무 보고를 요청해 다시 보내지 않았습니다. 3분 뒤에 다시 누를 수 있습니다.')
    sentAt.set(key, now)
    try {
      const [rows, here] = await Promise.all([deps.bots(), deps.here()])
      const bot = rows.find((one) => one.id === botId)
      if (!bot) throw new Error('그 봇을 찾지 못해 보내지 않았습니다. 새로고침한 뒤 다시 눌러 주세요.')
      const computer = bot.server ? deps.computerName(bot.server.name) : null
      const { queued } = await sendToHome(deps.runOrca, bot, deps.computerName, workReportText(all, here, computer !== null))
      return { bot: bot.name ?? botId, computer, queued }
    } catch (error) {
      // 갔는지 모르는 요청은 다시 보내면 겹칠 수 있어 그대로 막아 둔다
      if (!(error instanceof SentUnknown)) sentAt.delete(key)
      throw error
    }
  }
}
