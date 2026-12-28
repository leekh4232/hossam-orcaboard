// 워커 목록 읽기. 보드·종료 단추(src/board.ts)와 사무실(src/office/worker.ts)이 함께 쓴다
import type { RunOrca } from './cli'
import { tr } from '../panel/i18n.js'

/**
 * scope는 목록이 덮는 범위다. source가 all이면 전체, bound면 부른 쪽이 묶인 Run 하나, flag면 --run으로 고른 Run 하나.
 * 옛 Orca는 주지 않고, 그때는 늘 전체다
 */
type Page<T> = { workers: T[]; nextCursor?: string | null; scope?: { source?: string } }

/** 한꺼번에 읽는 Run 수 */
const AT_ONCE = 4

/** 이어 읽을 자리가 없을 때까지 읽는다. 읽은 자리를 다시 주면 끝까지 읽을 수 없으므로 던진다 */
async function* pagesOf<P extends { nextCursor?: string | null }>(runOrca: RunOrca, args: string[], on: string[], signal?: AbortSignal) {
  const seen = new Set<string>()
  let cursor: string | null | undefined
  do {
    const page = (await runOrca([...args, ...(cursor ? ['--cursor', cursor] : []), ...on], signal)) as P
    yield page
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw new Error(tr`Orca가 목록의 같은 자리를 다시 주어 끝까지 읽지 못했습니다.`)
    if (cursor) seen.add(cursor)
  } while (cursor)
}

/**
 * 한 컴퓨터의 모든 워커 기록을 나눠 준다. 끝까지 읽지 못하면 던지므로, 받은 쪽은 일부를 전체로 보지 않는다.
 * worker-list는 --run이 없으면 부른 쪽이 묶인 Run의 워커만 준다. 터미널이 없는 이 플러그인도 묶일 수 있고 묶임을 푸는 인자는 없어,
 * 전체가 아니면 Run마다 따로 읽는다. 워커는 모두 한 Run에 속하고 run-list는 Run을 모두 주므로 빠지는 워커가 없다
 */
export async function* workerPages<T extends { dispatchId?: string }>(runOrca: RunOrca, on: string[] = [], signal?: AbortSignal): AsyncGenerator<T[]> {
  const list = ['orchestration', 'worker-list']
  const given = new Set<string>()
  let whole = true
  for await (const { workers, scope } of pagesOf<Page<T>>(runOrca, list, on, signal)) {
    whole = !scope || scope.source === 'all'
    if (!whole) break
    for (const { dispatchId } of workers) if (dispatchId) given.add(dispatchId)
    yield workers
  }
  if (whole) return

  const runs: string[] = []
  for await (const page of pagesOf<{ runs: { id: string }[]; nextCursor?: string | null }>(runOrca, ['orchestration', 'run-list', '--limit', '100'], on, signal)) {
    runs.push(...page.runs.map(({ id }) => id))
  }
  const readRun = async (id: string) => {
    const found: T[] = []
    for await (const { workers } of pagesOf<Page<T>>(runOrca, [...list, '--run', id], on, signal)) found.push(...workers)
    return found
  }
  for (let i = 0; i < runs.length; i += AT_ONCE) {
    const found = (await Promise.all(runs.slice(i, i + AT_ONCE).map(readRun))).flat()
    // 전체를 읽다가 중간에 묶이면 앞에서 준 워커가 다시 나온다
    yield found.filter(({ dispatchId }) => !dispatchId || !given.has(dispatchId))
  }
}
