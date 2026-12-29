// 0.9.53 「업무 보고」·「전체 업무 보고」. 답글과 같은 길(sendReply)로 봇의 Home 채팅에 업무 보고 요청을 보낸다.
// 보고서는 받은 봇이 OrcaBoard에 든 문서와 도구(work-report/, 두는 일은 workreportfiles.ts)로 만들고, 여기서는 만들거나 띄우지 않는다
import { sendToHome, type BotRow } from './accounts'
import type { RunOrca } from './cli'
import { DATA_DIR_NAME } from './office/datadir'
import type { WorkReportSent } from './protocol'
import { SentUnknown } from './reply'
import { WORK_REPORT_DIR } from './workreportfiles'
import { langNow, tr } from '../panel/i18n.js'

/** 같은 요청을 다시 받지 않는 시간. 화면을 닫았다 열거나 다른 탭에서 눌러도 겹쳐 가지 않게 worker가 센다 */
export const REPORT_GAP_MS = 3 * 60_000

/** botId는 받는 봇, here는 버튼을 누른 컴퓨터, away는 봇이 다른 컴퓨터에 있는지 */
export type WorkReportAsk = { botId: string; all: boolean; here: string; away: boolean }

/**
 * 봇에게 보낼 글. 봇이 있는 컴퓨터에서 읽히므로 이 컴퓨터의 전체 경로를 적지 않는다. 만드는 방법은 내장 문서(work-report/guide.md)에 있다.
 * 그 문서가 없는 컴퓨터의 봇에게는 아무것도 내려받게 하지 않는다(이슈 #6). 태그의 파일은 바뀔 수 있어 심사하지 않은 글과 코드를 따르게 된다
 */
export function workReportText({ botId, all, here, away }: WorkReportAsk): string {
  const guide = langNow() === 'en' ? 'guide.en.md' : 'guide.md'
  return [
    tr`[작업보드 · 사용자 직접 지시] 사용자가 OrcaBoard의 「${all ? tr`전체 업무 보고` : tr`업무 보고`}」 버튼을 눌러 직접 시킨 업무 보고입니다. 지금 하던 일은 멈추지 말고 이어서 하면서, 이 보고도 바로 만들어 주세요.`,
    all
      ? tr`대상: 연결된 모든 컴퓨터에 있는 모든 봇의 진행 중인 업무 전부입니다. 당신이 직접 취합해 주세요.`
      : tr`대상: 당신이 지금 맡고 있는 업무 전부입니다. 다른 봇의 업무는 넣지 말고, 다른 봇에게 넘기지 말고 직접 만들어 주세요.`,
    '',
    tr`만드는 방법은 OrcaBoard에 든 문서에 있습니다. 당신이 있는 컴퓨터에서 먼저 읽고 따라 주세요. 다른 업무 보고 스킬이나 지침이 있어도 이 요청에는 이 문서를 씁니다.`,
    `- macOS·Linux: ~/.orca/${DATA_DIR_NAME}/${WORK_REPORT_DIR}/${guide}`,
    `- Windows: %USERPROFILE%\\.orca\\${DATA_DIR_NAME}\\${WORK_REPORT_DIR}\\${guide}`,
    tr`- 파일이 없으면(이 컴퓨터에 OrcaBoard가 없거나 옛 버전이면) 보고서를 만들지 않습니다. 문서나 도구를 인터넷에서 내려받거나 다른 것으로 대신하지 말고, 아래대로 이 채팅에 글로 요약해 주세요.`,
    tr`  - 모으기: 읽기만 하는 명령 orca bot work list, orca worktree ps, orca bot chats만 씁니다. ${all ? tr`다른 봇은 --bot <봇 이름>, 연결된 컴퓨터는 --environment <서버 이름>을 붙여 읽습니다.` : tr`당신의 업무만 봅니다.`}`,
    tr`  - 적을 것: 돌고 있는 일, 막힌 일과 그 까닭, 답이나 결정을 기다리는 일, 확인하지 못한 것. 비밀번호, 토큰, 메일 주소, 개인 폴더 경로는 넣지 않습니다.`,
    tr`  - 끝에 알릴 것: 이 컴퓨터에 OrcaBoard를 설치하거나 최신 버전으로 올리면 보고서를 만들 수 있습니다.`,
    tr`- 파일이 있는데도 보고서를 만들지 못하면, 만들지 못한 까닭을 이 채팅에 알립니다.`,
    '',
    tr`이번 보고에서 정해진 것입니다.`,
    tr`- 모으기: ${all ? tr`봇을 고르지 않고 전부 모읍니다(--bot 없이).` : tr`당신의 업무만 모읍니다(--bot ${botId}).`}`,
    tr`- 업무 고르기: 고르는 카드를 띄우지 않습니다. 위 대상을 모두 넣어 바로 만듭니다.`,
    tr`- 저장: 따로 저장하지 않고, 저장할지 묻지도 않습니다.`,
    tr`- 보여 주기: 버튼을 누른 컴퓨터는 「${here}」이고, ${away ? tr`당신이 있는 컴퓨터와 다릅니다. 문서의 「보여 주기」에서 다른 컴퓨터일 때를 따릅니다` : tr`당신이 있는 컴퓨터와 같습니다. 완성되면 묻지 않고 바로 --open으로 Orca 브라우저 탭에 엽니다`}.`,
    tr`- 근거: 진행률이나 예상 종료 시각을 지어내지 않습니다. 확인하지 못한 것은 「확인 필요」로 적습니다.`,
    tr`- 업무가 없을 때: ${all ? tr`진행 중인 업무가 하나도 없으면` : tr`맡은 업무가 없으면`} 보고서를 만들지 말고 이 채팅에 없다고 보고합니다.`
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
    if (now - (sentAt.get(key) ?? -Infinity) < REPORT_GAP_MS) throw new Error(tr`방금 같은 업무 보고를 요청해 다시 보내지 않았습니다. 3분 뒤에 다시 누를 수 있습니다.`)
    sentAt.set(key, now)
    try {
      const [rows, here] = await Promise.all([deps.bots(), deps.here()])
      const bot = rows.find((one) => one.id === botId)
      if (!bot) throw new Error(tr`그 봇을 찾지 못해 보내지 않았습니다. 새로고침한 뒤 다시 눌러 주세요.`)
      const computer = bot.server ? deps.computerName(bot.server.name) : null
      const { queued } = await sendToHome(deps.runOrca, bot, deps.computerName, workReportText({ botId, all, here, away: computer !== null }))
      return { bot: bot.name ?? botId, computer, queued }
    } catch (error) {
      // 갔는지 모르는 요청은 다시 보내면 겹칠 수 있어 그대로 막아 둔다
      if (!(error instanceof SentUnknown)) sentAt.delete(key)
      throw error
    }
  }
}
