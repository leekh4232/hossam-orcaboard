// 중간에 끊기면 안 되는 일(백업·복원·봇 저장·설정 쓰기 등)이 진행 중인지 센다(0.9.0).
// 자동 업데이트는 이 수가 0일 때만 설치를 시작하고, 설치하는 동안에는 새 일을 받지 않는다.
// 업데이트가 끝나면 Orca가 워커를 새 버전으로 다시 켜므로, 그 사이에 시작한 일이 끊기지 않게 막는 것이다.

import { say } from '../panel/i18n.js'
export type Busy = {
  /** 진행 중인 일의 수 */
  count(): number
  /** 일 하나를 세며 실행. 업데이트 설치 중이면 시작하지 않고 까닭을 오류로 돌려줌 */
  run<T>(work: () => Promise<T>): Promise<T>
  /** 진행 중인 일이 없을 때만 잠그고 true. 잠근 동안 run은 거절함 */
  lock(): boolean
  unlock(): void
  locked(): boolean
}

export const UPDATING_MESSAGE = '플러그인 업데이트를 설치하는 중입니다. 잠시 뒤 다시 눌러 주세요.'

export function createBusy(): Busy {
  let running = 0
  let held = false
  return {
    count: () => running,
    async run(work) {
      if (held) throw new Error(say(UPDATING_MESSAGE))
      running++
      try {
        return await work()
      } finally {
        running--
      }
    },
    lock() {
      if (running > 0 || held) return false
      held = true
      return true
    },
    unlock() {
      held = false
    },
    locked: () => held
  }
}

/** 작업 현황·사무실 관리·업데이트가 함께 보는 하나 */
export const busy = createBusy()
