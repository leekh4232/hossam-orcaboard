// 화면이 보낸 id로 마지막으로 읽은 작업을 찾는다. 남은 작업과 끝낸 작업을 가리지 않는다.
import type { Known } from './board'
import { say, tr } from '../panel/i18n.js'

// 자동으로 다시 읽는 간격(30초)보다 조금 짧게 둔다.
const STALE = 25_000

const GONE = '작업을 찾지 못했습니다. 취소했거나, 지난주에 끝났거나, 연결이 끊긴 컴퓨터의 작업일 수 있습니다.'
const LOOSE_GONE = '대화나 워커를 찾지 못했습니다. 이미 끝났거나 닫혔거나, 연결이 끊긴 컴퓨터의 것일 수 있습니다.'

export function createFinder(
  readBoard: (now: number, signal?: AbortSignal) => Promise<unknown>,
  known: Known,
  clock: () => number = Date.now
) {
  function pick(id: string) {
    const found = known.tasks.get(id)
    if (found) return found
    const computer = known.away.get(id)
    throw new Error(
      computer ? tr`${computer} 연결이 끊겨 타임라인을 읽을 수 없습니다. 연결된 뒤 새로고침하고 다시 눌러 주세요.` : say(GONE)
    )
  }
  const loaded = (id: string) => known.tasks.has(id) || known.away.has(id) || !!known.loose?.has(id)
  return {
    /** 항목 없는 대화나 워커. 끝나서 현황에서 빠진 뒤에도 앞서 읽은 것이면 찾는다 */
    async loose(id: string, signal?: AbortSignal) {
      if (!loaded(id)) await readBoard(clock(), signal)
      const found = known.loose?.get(id)
      if (!found) throw new Error(say(LOOSE_GONE))
      return found
    },
    /** 탭을 열기 전에, 열 수 있는 작업인지 본다. Orca나 worker가 다시 켜진 뒤에는 읽은 것이 없어 한 번 읽는다 */
    async check(id: string): Promise<void> {
      if (!loaded(id)) await readBoard(clock())
      if (!known.loose?.has(id)) pick(id)
    },
    /** 사이드바가 닫혀 있으면 현황이 낡는다. 그때는 여기서 읽는다 */
    async find(id: string, signal?: AbortSignal) {
      const readAt = known.tasks.get(id)?.readAt ?? 0
      if (clock() - readAt > STALE) await readBoard(clock(), signal)
      return pick(id)
    }
  }
}
