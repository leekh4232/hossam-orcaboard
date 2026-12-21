// 0.9.30 조직 탭 「조직도」의 직원 자료. 봇 목록(bot list)에서 지금 연결된 컴퓨터의 봇만 뽑는다.
// 열린 항목은 화면이 board.read로 따로 읽는다
import { hostname } from 'node:os'
import type { RunOrca } from './cli'

type RawBot = { id: string; name: string; specialty?: string; server?: { name: string; on: string } | null }

export type ChartBot = {
  id: string
  name: string
  /** 이름 머리의 [ ] 안. 없으면 「기타」 */
  team: string
  /** 이름의 ㅣ 뒤. 없으면 빈 글 */
  position: string
  /** 이 컴퓨터는 컴퓨터 이름, 연결된 컴퓨터는 Orca에 등록된 server 이름 */
  computer: string
  /** SOUL.md 제목 다음 첫 문단(bot list의 specialty) */
  role: string
}
/** offline은 연결되지 않아 봇을 뺀 컴퓨터 */
export type Chart = { bots: ChartBot[]; offline: string[]; readAt: number }

/** 「[1팀] 민재ㅣ개발」 → 팀 1팀, 직책 개발 */
export function nameParts(name: string): { team: string; position: string } {
  const team = /^\[([^\]]+)\]/.exec(name)?.[1].trim() ?? '기타'
  const at = name.lastIndexOf('ㅣ')
  return { team, position: at >= 0 ? name.slice(at + 1).trim() : '' }
}

export async function readChart(runOrca: RunOrca, now: number, signal?: AbortSignal): Promise<Chart> {
  const { bots = [], unreachable = [] } = (await runOrca(['bot', 'list'], signal)) as { bots?: RawBot[]; unreachable?: { name: string }[] }
  const offline = unreachable.map((c) => c.name)
  const here = hostname().replace(/\.local$/, '')
  return {
    readAt: now,
    offline,
    bots: bots
      .filter((b) => !b.server || !offline.includes(b.server.name))
      .map((b) => ({ id: b.id, name: b.name, ...nameParts(b.name), computer: b.server?.name ?? here, role: b.specialty ?? '' }))
  }
}
