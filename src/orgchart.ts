// 0.9.30 조직 탭 「조직도」의 직원 자료. 봇 목록(bot list, 연결된 컴퓨터 봇 포함)과 이 컴퓨터 봇의 SOUL.md에서 뽑는다.
// 다른 컴퓨터 봇의 SOUL.md는 Orca에 읽는 명령이 없어 담당 업무를 null(읽을 수 없음)로 둔다. 열린 항목은 화면이 board.read로 따로 읽는다
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunOrca } from './cli'
import { computerName } from './board'
import { findBotHome, outside } from './office/soul'

/** 팀이 쓰는 컴퓨터. Orca 정보에는 기종 이름이 없어 고정해 둔다 */
const TEAM_COMPUTERS: Record<string, string> = { '1팀': 'Mac Studio', '2팀': 'MacBook Air' }
/** 조직도에서 빼는 팀(주인 지시) */
const HIDDEN_TEAMS = new Set(['4팀'])

type RawBot = { id: string; name: string; specialty?: string; server?: { name: string; on: string } | null }

export type ChartBot = {
  id: string
  name: string
  /** 이름 머리의 [ ] 안. 없으면 「기타」 */
  team: string
  /** 이름의 ㅣ 뒤. 없으면 빈 글 */
  position: string
  computer: string
  /** SOUL.md 제목 다음 첫 문단(bot list의 specialty) */
  role: string
  /** 다른 컴퓨터 봇이라 읽을 수 없으면 null */
  duties: string[] | null
}
export type Chart = { bots: ChartBot[]; readAt: number }

/** 「[1팀] 민재ㅣ개발」 → 팀 1팀, 직책 개발 */
export function nameParts(name: string): { team: string; position: string } {
  const team = /^\[([^\]]+)\]/.exec(name)?.[1].trim() ?? '기타'
  const at = name.lastIndexOf('ㅣ')
  return { team, position: at >= 0 ? name.slice(at + 1).trim() : '' }
}

/**
 * SOUL.md의 주요 담당 업무. 사무실 지침 구간 밖에서 제목에 「전담」·「담당」이 든 ## 절의 목록,
 * 그런 절이 없으면 How I work 절의 목록이다. 전역 지침을 따른다는 공통 줄은 뺀다
 */
export function soulDuties(text: string): string[] {
  const sections = new Map<string, string[]>()
  let current: string[] | null = null
  for (const line of outside(text).replace(/\r\n?/g, '\n').split('\n')) {
    if (line.startsWith('## ')) sections.set(line.slice(3).trim(), (current = []))
    else if (line.startsWith('# ')) current = null
    else if (current && /^[-*] /.test(line)) current.push(line.slice(2).trim())
  }
  const titles = [...sections.keys()]
  const pick = titles.find((t) => /전담|담당/.test(t)) ?? titles.find((t) => /how i work/i.test(t))
  return (pick ? sections.get(pick)! : []).filter((d) => !d.startsWith('공통 규칙은'))
}

export async function readChart(runOrca: RunOrca, botsDir: string, now: number, signal?: AbortSignal): Promise<Chart> {
  const { bots = [] } = (await runOrca(['bot', 'list'], signal)) as { bots?: RawBot[] }
  const shown = bots.filter((b) => !HIDDEN_TEAMS.has(nameParts(b.name).team))
  return {
    readAt: now,
    bots: await Promise.all(
      shown.map(async (b) => {
        const { team, position } = nameParts(b.name)
        const computer = TEAM_COMPUTERS[team] ?? (b.server ? computerName(b.server.name) : '이 컴퓨터')
        return { id: b.id, name: b.name, team, position, computer, role: b.specialty ?? '', duties: b.server ? null : await localDuties(botsDir, b.id) }
      })
    )
  }
}

/** 봇 홈이나 SOUL.md를 찾지 못하면 빈 목록 */
async function localDuties(botsDir: string, id: string): Promise<string[]> {
  try {
    const home = await findBotHome(botsDir, id)
    return home ? soulDuties(await readFile(join(home, 'SOUL.md'), 'utf8')) : []
  } catch {
    return []
  }
}
