// 사무실 지침 문안과 조직 정책. 사람마다 다른 자료라 코드에 넣지 않고 사용자 파일에서 읽는다.
// 파일: ~/.orca/hossam-office-manager/guides.json. 없거나 읽지 못하면 지침은 일반 예시 문안이고 정책 경고는 꺼진다.
// 이 파일은 백업·복원으로 옮겨지지 않는다(컴퓨터마다 따로 둔다).
import { readFile } from 'node:fs/promises'

/** 지침 문안 한 절. 글 안의 {warn5h}, {warnWeekly}, {workerLimit}는 지금 설정값으로 바꾼다 */
export type GuideSection = { title: string; chief: string[]; lead: string[] }

export type OfficePolicy = {
  /** 비서실장 역할 봇이 써야 하는 AI(claude·codex 등). 없으면 검사하지 않음 */
  chiefAgent: string | null
  /** 자동화가 써야 하는 AI. 없으면 검사하지 않음 */
  automationAgent: string | null
  /** 백업과 org.json에 함께 남기는 정책 설명 */
  notes: string[]
}

export type OfficeProfile = { sections: GuideSection[] | null; policy: OfficePolicy }

export const NO_POLICY: OfficePolicy = { chiefAgent: null, automationAgent: null, notes: [] }

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
const agentOf = (value: unknown): string | null => (typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value) ? value : null)

/** 파일 글을 읽어 모양이 맞는 것만 남김. JSON이 아니면 null */
export function parseProfile(text: string): OfficeProfile | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || !raw) return null
  const { sections, policy } = raw as { sections?: unknown; policy?: Record<string, unknown> }
  const list = Array.isArray(sections)
    ? sections
        .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null && typeof (s as { title?: unknown }).title === 'string')
        .map((s) => ({ title: String(s.title), chief: strings(s.chief), lead: strings(s.lead) }))
    : null
  const p = typeof policy === 'object' && policy ? policy : {}
  return {
    sections: list && list.length > 0 ? list : null,
    policy: { chiefAgent: agentOf(p.chiefAgent), automationAgent: agentOf(p.automationAgent), notes: strings(p.notes) }
  }
}

export async function readProfile(path: string): Promise<OfficeProfile | null> {
  const text = await readFile(path, 'utf8').catch(() => null)
  return text === null ? null : parseProfile(text)
}

/** 화면에 적을 AI 이름 */
export const agentLabel = (agent: string): string => ({ claude: 'Claude', codex: 'Codex' })[agent] ?? agent
