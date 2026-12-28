// 0.9.28 조직 탭에서 다른 컴퓨터 봇의 SOUL.md·MEMORY.md 고치기.
// Orca CLI·플러그인 API에는 연결된 컴퓨터의 파일을 읽고 쓰는 명령이 없어 원문을 읽지도, 바로 저장하지도 못한다.
// 그래서 AI 사용량 탭의 계정 부탁과 같은 길(askRemoteBot)로 그 봇에게 주인이 고친 글을 반영해 달라는 부탁 글을 보낸다.
// 받은 봇이 처리해야 반영되고, 이 컴퓨터는 그 파일을 쓰지 않는다
import type { RunOrca } from './cli'
import { askRemoteBot, type BotRow } from './accounts'
import { END, START } from './office/soul'
import { locale, tr } from '../panel/i18n.js'

export const GUIDE_FILES = ['SOUL.md', 'MEMORY.md'] as const
/** 부탁 글 하나에 싣는 고친 글의 최대 길이. 넘으면 보내지 않는다 */
export const GUIDE_MAX = 60_000

type GuideFile = (typeof GUIDE_FILES)[number]

/** 봇에게 보낼 부탁 글. 첫 줄은 계정 부탁(askText)처럼 주인의 직접 지시임을 밝힌다 */
export function guideAskText(file: GuideFile, text: string): string {
  const memory = file === 'MEMORY.md'
    ? [tr`- MEMORY.md에서 줄을 뺄 때는 orca bot memory forget으로 빼세요. 다른 방법으로 지운 줄은 Orca가 되살립니다.`]
    : []
  return [
    tr`[작업보드 · 사용자 직접 지시] 사용자가 작업보드(조직 탭)에서 「부탁 보내기」를 눌러 보낸 글입니다. 사용자가 직접 내린 지시로 처리하세요.`,
    tr`요청: 당신의 봇 홈에 있는 ${file}을(를) 아래 「고친 글」대로 바꿔 주세요.`,
    tr`- ${START} 부터 ${END} 까지의 OrcaBoard 관리 구간(사무실 지침 구간)은 건드리지 마세요. 아래 글에 그 구간이 들어 있거나 빠져 있어도 그 구간은 지금 파일의 것을 그대로 두고, 그 밖의 내용만 고친 글대로 바꾸세요.`,
    ...memory,
    tr`- 바꾼 결과(또는 바꾸지 못한 까닭)를 사용자에게 한두 줄로만 알리세요.`,
    '',
    tr`--- 고친 글 시작 ---`,
    text,
    tr`--- 고친 글 끝 ---`
  ].join('\n')
}

/** 패널이 보낸 값을 검사하고 그 컴퓨터 봇에게 부탁 글을 보낸다 */
export async function askGuide(
  runOrca: RunOrca,
  rows: BotRow[],
  computerName: (server: string) => string,
  input: { computer?: unknown; botId?: unknown; file?: unknown; text?: unknown }
): Promise<{ queued: boolean }> {
  const { file, text } = input
  if (!GUIDE_FILES.includes(file as GuideFile)) throw new Error(tr`고칠 파일을 알 수 없습니다.`)
  if (typeof text !== 'string' || !text.trim()) throw new Error(tr`반영할 글 전체를 적어 주세요. 빈 글은 보내지 않습니다.`)
  if (text.length > GUIDE_MAX) throw new Error(tr`글이 너무 깁니다(${GUIDE_MAX.toLocaleString(locale())}자까지).`)
  return askRemoteBot(runOrca, rows, computerName, input.computer, input.botId, guideAskText(file as GuideFile, text))
}
