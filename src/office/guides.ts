// 지침 탭의 문안. 역할(비서실장·팀장)마다 하나씩, 경고 기준은 지금 설정값으로 채운다.
// 같은 문안을 SOUL.md의 HOM 구간에 넣는다(soul.ts).
import type { Guide } from './protocol'
import { guideText, type GuideNumbers } from './soul'

export function buildGuides(n: GuideNumbers): Guide[] {
  return [
    { id: 'chief', title: '비서실장 지침', text: guideText('비서실장', n) },
    { id: 'lead', title: '팀장 지침', text: guideText('팀장', n) }
  ]
}
