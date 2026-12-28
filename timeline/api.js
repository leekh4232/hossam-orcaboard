// 대시보드 페이지와 플러그인 worker의 로컬 서버 사이의 연결. 주소의 첫 경로가 실행마다 달라 상대 주소로만 부른다. 접근 토큰은 쿠키로 간다.
// @ts-check

import { tr, translatePage } from '../panel/i18n.js'

translatePage()

/** 서버 주소(/<실행마다 다른 값>/) */
const base = new URL('../', location.href)

/**
 * 패널의 orca.plugin.request와 같은 자료를 서버에 묻는다
 * @template {'avatar.read' | 'task.read' | 'task.usage' | 'board.read' | 'chat.open' | 'task.open' | 'org.chart' | 'app.info' | 'update.check'} K
 * @param {K} name @param {import('orca').PluginRequests[K]['input']} input
 * @returns {Promise<import('orca').PluginRequests[K]['output']>}
 */
export async function request(name, input) {
  const response = await fetch(new URL(`api/${name}`, base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  })
  const answer = await response.json().catch(() => null)
  if (!answer?.ok) throw new Error(answer?.error ?? tr`대시보드 서버가 ${response.status}로 답했습니다`)
  return answer.result
}

/**
 * 서버와 계속 열어 두는 연결. 이 연결이 모두 끊기고 10초가 지나면 서버가 꺼진다(탭을 닫은 것으로 봄).
 * 숨겨진 탭에서는 타이머가 느려지지만 연결은 그대로 열려 있다
 * @param {{ lost: (lost: boolean) => void }} on
 */
export function connect({ lost }) {
  const events = new EventSource(new URL('events', base))
  events.addEventListener('open', () => lost(false))
  // 서버가 꺼졌으면 브라우저가 다시 붙으려다 실패한다.
  events.addEventListener('error', () => lost(true))
}
