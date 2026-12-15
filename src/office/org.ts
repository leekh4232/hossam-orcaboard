// 조직 현황과 정책 어긋남 계산. 읽기만 한다.
import type { Automation, Bot, Drift, Org, Role } from './protocol'
import type { Launch } from './orcastate'
import { agentLabel, NO_POLICY, type OfficePolicy } from './profile'

export type RawBot = { id: string; name: string; agent: string; paused?: boolean; specialty?: string; linked?: string[] }
export type RawAutomation = {
  id: string
  name: string
  agentId?: string | null
  enabled?: boolean
  bot?: { botId?: string; runsIn?: string; agentSetup?: AgentSetup | null } | null
}

/** Orca 1.4.310은 모델을 `launch.model`, 강도를 `launch.options.effort`에 둠(시험 자동화로 확인) */
export type AgentSetup = { agent?: string; launch?: { model?: string; options?: { effort?: string } } | null }

export function setupModel(setup: AgentSetup | null | undefined): string | null {
  return setup?.launch?.model ?? null
}

export function setupEffort(setup: AgentSetup | null | undefined): string | null {
  return setup?.launch?.options?.effort ?? null
}
/** storage `botRecords`: HOM이 적용한 봇 모델·강도. 봇 id는 컴퓨터마다 달라 이름으로 기록함 */
export type BotRecords = { version: 1; bots: Record<string, { model: string | null; effort: string | null; at: number }> }

export function roleOf(name: string): Role {
  if (name.includes('비서실장')) return '비서실장'
  if (name.includes('팀장')) return '팀장'
  return '그 밖'
}

export function automationAgent(raw: RawAutomation): string | null {
  return raw.agentId ?? raw.bot?.agentSetup?.agent ?? null
}

/** `automations edit --agent`는 새 대화에서 도는 봇 자동화만 받음(CLI 도움말) */
export function automationLock(raw: RawAutomation): string | null {
  if (!raw.bot?.botId) return '봇 자동화만 AI를 바꿀 수 있습니다.'
  if ((raw.bot.runsIn ?? 'new') !== 'new') return '봇 대화에서 이어 도는 자동화는 AI를 바꿀 수 없습니다(runs-in new만 가능).'
  return null
}

/** 정책 어긋남. 정책은 사용자 파일(guides.json)에 있고, 정하지 않은 것은 검사하지 않는다 */
export function findDrift(bots: Bot[], automations: Automation[], policy: OfficePolicy = NO_POLICY): Drift[] {
  const drift: Drift[] = []
  const { chiefAgent, automationAgent } = policy
  if (chiefAgent) {
    for (const bot of bots) {
      if (bot.role === '비서실장' && bot.agent !== chiefAgent) {
        drift.push({ kind: 'chief', target: bot.name, rule: `비서실장 ${agentLabel(chiefAgent)} 고정`, detail: `지금 ${bot.agent}` })
      }
    }
  }
  if (automationAgent) {
    for (const auto of automations) {
      if (auto.agent !== automationAgent) {
        drift.push({ kind: 'automation', target: auto.name, rule: `자동화 ${agentLabel(automationAgent)} 고정`, detail: `지금 ${auto.agent ?? '확인 불가'}` })
      }
    }
  }
  return drift
}

/** launches는 Orca가 저장한 실제 값(orcastate.ts). 읽지 못했으면 null이고 HOM 기록으로 대신함 */
export function botModel(id: string, name: string, launches: Map<string, Launch> | null, records: BotRecords | null): Launch {
  if (launches) return launches.get(id) ?? { model: null, effort: null }
  const record = records?.bots[name]
  return { model: record?.model ?? null, effort: record?.effort ?? null }
}

/** 성공한 bot set 하나: Orca 저장소에서 읽은 바꾸기 전 값과 바꾼 값 */
export type PendingSet = { before: Launch; after: Launch }

const sameLaunch = (a: Launch, b: Launch) => a.model === b.model && a.effort === b.effort

/**
 * bot set이 성공해도 Orca가 profile-state.db에 늦게 써서 한동안 바꾸기 전 값을 읽게 된다.
 * 저장소 값이 아직 바꾸기 전 값이면 바꾼 값을 보인다. 저장소 값이 달라지면(따라왔거나 Orca에서 또 바꿈)
 * 저장소를 믿고 그 봇의 기억을 지운다. 시간으로 기다리지 않고 값으로만 판단함
 */
export function settleLaunches(launches: Map<string, Launch> | null, pending: Map<string, PendingSet>): Map<string, Launch> | null {
  if (!launches || pending.size === 0) return launches
  const out = new Map(launches)
  for (const [id, p] of pending) {
    const now = launches.get(id) ?? { model: null, effort: null }
    if (sameLaunch(now, p.before)) out.set(id, p.after)
    else pending.delete(id)
  }
  return out
}

const DAYS: Record<string, string> = { MO: '월', TU: '화', WE: '수', TH: '목', FR: '금', SA: '토', SU: '일' }

/** RRULE을 「평일 18:00」 같은 짧은 글로. 모르는 모양은 원문 */
export function scheduleText(rrule: string | null | undefined): string {
  if (!rrule) return '일정 없음'
  const parts = new Map(rrule.split(';').map((p) => p.split('=') as [string, string]))
  const hour = parts.get('BYHOUR')
  const time = hour !== undefined ? ` ${hour.padStart(2, '0')}:${(parts.get('BYMINUTE') ?? '0').padStart(2, '0')}` : ''
  const freq = parts.get('FREQ')
  if (freq === 'DAILY') return `매일${time}`
  if (freq === 'WEEKLY') {
    const days = (parts.get('BYDAY') ?? '').split(',').filter(Boolean)
    const label = days.join(',') === 'MO,TU,WE,TH,FR' ? '평일' : days.length ? days.map((d) => DAYS[d] ?? d).join('·') : '매주'
    return `${label}${time}`
  }
  if (freq === 'HOURLY') return `${parts.get('INTERVAL') ?? '1'}시간마다`
  return rrule
}

export function buildOrg(
  rawBots: RawBot[],
  rawAutos: RawAutomation[],
  records: BotRecords | null,
  now: number,
  launches: Map<string, Launch> | null = null,
  policy: OfficePolicy = NO_POLICY
): Org {
  const bots: Bot[] = rawBots.map((raw) => {
    const record = botModel(raw.id, raw.name, launches, records)
    return {
      name: raw.name,
      agent: raw.agent,
      role: roleOf(raw.name),
      model: record?.model ?? null,
      effort: record?.effort ?? null,
      paused: raw.paused === true,
      purpose: raw.specialty ?? ''
    }
  })
  const names = new Map(rawBots.map((raw) => [raw.id, raw.name]))
  const automations: Automation[] = rawAutos.map((raw) => ({
    id: raw.id,
    name: raw.name,
    bot: raw.bot?.botId ? (names.get(raw.bot.botId) ?? '다른 봇') : null,
    agent: automationAgent(raw),
    model: setupModel(raw.bot?.agentSetup),
    effort: setupEffort(raw.bot?.agentSetup),
    enabled: raw.enabled !== false,
    locked: automationLock(raw)
  }))
  return { bots, automations, drift: findDrift(bots, automations, policy), readAt: now, automationAgent: policy.automationAgent }
}
