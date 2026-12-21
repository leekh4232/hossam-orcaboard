// 0.9.30 조직 탭 「조직도」의 직원 자료. 봇 목록(bot list)에서 지금 연결된 컴퓨터의 봇만 뽑는다.
// 열린 항목은 화면이 board.read로 따로 읽는다
// 0.9.31 컴퓨터는 시스템 설정 이름으로 보인다. 연결된 컴퓨터는 그 컴퓨터의 보드가 사용량 기록 줄에 남긴 이름을 쓰고,
// 0.9.30 이하라 이름을 남기지 않았으면 Orca에 등록된 server 이름을 쓴다
import { computerName } from './board'
import type { RunOrca } from './cli'
import type { RemoteUsage } from './protocol'

type RawBot = { id: string; name: string; specialty?: string; server?: { name: string; on: string } | null }

export type ChartBot = {
  id: string
  name: string
  /** 이름 머리의 [ ] 안. 없으면 「기타」 */
  team: string
  /** 시스템 설정의 컴퓨터 이름. 연결된 컴퓨터가 이름을 남기지 않았으면 Orca에 등록된 server 이름 */
  computer: string
  /** SOUL.md 제목 다음 첫 문단(bot list의 specialty) */
  role: string
}
/** offline은 연결되지 않아 봇을 뺀 컴퓨터 */
export type Chart = { bots: ChartBot[]; offline: string[]; readAt: number }

/** 「[개발팀] 민재ㅣMac Studio」 → 개발팀. 0.9.34부터 ㅣ 뒤는 컴퓨터라 직책으로 나누지 않는다 */
export function teamOf(name: string): string {
  return /^\[([^\]]+)\]/.exec(name)?.[1].trim() ?? '기타'
}

/** here는 이 컴퓨터의 시스템 설정 이름, remote는 연결된 컴퓨터마다 그 보드가 남긴 사용량 기록(name이 시스템 설정 이름) */
export async function readChart(
  runOrca: RunOrca,
  now: number,
  names: { here: () => Promise<string>; remote: () => Promise<RemoteUsage[]> },
  signal?: AbortSignal
): Promise<Chart> {
  const [list, here, remote] = await Promise.all([runOrca(['bot', 'list'], signal), names.here(), names.remote().catch(() => [])])
  const { bots = [], unreachable = [] } = list as { bots?: RawBot[]; unreachable?: { name: string }[] }
  const known = new Map(remote.flatMap((r) => (r.name ? [[r.computer, r.name] as const] : [])))
  const shown = (server: string) => known.get(computerName(server)) ?? server
  const offline = unreachable.map((c) => c.name)
  return {
    readAt: now,
    offline: offline.map(shown),
    bots: bots
      .filter((b) => !b.server || !offline.includes(b.server.name))
      .map((b) => ({ id: b.id, name: b.name, team: teamOf(b.name), computer: b.server ? shown(b.server.name) : here, role: b.specialty ?? '' }))
  }
}
