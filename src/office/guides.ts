// 지침 탭의 문안. 역할(총괄 팀장·팀원)마다 하나씩, 경고 기준은 지금 설정값으로 채운다.
// 같은 문안을 SOUL.md의 HOM 구간에 넣는다(soul.ts).
import type { Guide } from './protocol'
import { guideText, type GuideNumbers } from './soul'

export function buildGuides(n: GuideNumbers): Guide[] {
  return [
    { id: 'chief', title: '총괄 팀장 지침', text: guideText('총괄 팀장', n) },
    { id: 'member', title: '팀원 지침', text: guideText('팀원', n) }
  ]
}
