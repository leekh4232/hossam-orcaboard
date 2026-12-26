// 사무실 지침 문안과 조직 정책. 사람마다 다른 자료라 코드에 넣지 않고 사용자 파일에서 읽는다.
// 파일: ~/.orca/hossam-orcaboard/guides.json. 없거나 읽지 못하면 지침은 일반 예시 문안이다.
// 백업에는 settings/guides.json으로 담기고, 복원하면 그 컴퓨터의 이 경로에 쓴다(restore.ts의 GUIDES_REL).
import { readFile } from 'node:fs/promises'

/**
 * 지침 문안 한 절. chief는 총괄 팀장, member는 팀원 문안이다.
 * 글 안의 {warn5h}, {warnWeekly}, {workerLimit}는 지금 설정값으로 바꾼다
 */
export type GuideSection = { title: string; chief: string[]; member: string[] }

/** 어느 AI도 기준으로 삼지 않는다(0.8.7). 예전 파일에 남은 chiefAgent·automationAgent는 읽지 않는다 */
export type OfficePolicy = {
  /** 백업과 org.json에 함께 남기는 정책 설명 */
  notes: string[]
}

export type OfficeProfile = { sections: GuideSection[] | null; policy: OfficePolicy }

export const NO_POLICY: OfficePolicy = { notes: [] }

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

/** 파일 글을 읽어 모양이 맞는 것만 남김. JSON이 아니면 null */
export function parseProfile(text: string): OfficeProfile | null {
  let raw: unknown
  try {
    // 메모장이나 PowerShell이 저장한 파일은 BOM으로 시작할 수 있다
    raw = JSON.parse(text.replace(/^\ufeff/, ''))
  } catch {
    return null
  }
  if (typeof raw !== 'object' || !raw) return null
  const { sections, policy } = raw as { sections?: unknown; policy?: Record<string, unknown> }
  const list = Array.isArray(sections)
    ? sections
        .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null && typeof (s as { title?: unknown }).title === 'string')
        // 팀원 문안(member)이 없는 옛 파일은 그 절의 옛 팀장 문안(lead)을 팀원 문안으로 읽는다. member: []는 그 절을 팀원 지침에서 뺀다
        .map((s) => ({ title: String(s.title), chief: strings(s.chief), member: strings(s.member === undefined ? s.lead : s.member) }))
    : null
  const p = typeof policy === 'object' && policy ? policy : {}
  return {
    sections: list && list.length > 0 ? list : null,
    policy: { notes: strings(p.notes) }
  }
}

export async function readProfile(path: string): Promise<OfficeProfile | null> {
  // 읽지 못한 것을 없는 것으로 보면 예시 문안으로 덮을 수 있어 던진다
  const text = await readFile(path, 'utf8').catch((error) => {
    if ((error as { code?: string })?.code === 'ENOENT') return null
    throw error
  })
  return text === null ? null : parseProfile(text)
}
