// 연결된 컴퓨터에 설치된 이 플러그인의 key(0.9.55). key의 앞부분은 설치 방법마다 다르다(폴더는 local, GitHub는 저장소 주인).
// 다른 key로 기록을 물으면 Orca가 오류 없이 빈 기록을 줘서, 설치 방법이 다른 컴퓨터끼리 서로를 보지 못했다
import type { Run } from './office/cli'

/** 이 플러그인의 key인지. 앞부분은 보지 않는다 */
export const isOwnKey = (key: unknown): key is string => typeof key === 'string' && /^[\w-]+\.hossam-orcaboard$/.test(key)

const KEEP_MS = 10 * 60_000

type Listed = { pluginKey?: unknown; status?: unknown }

/** 서버마다 그 컴퓨터의 key. 같은 key가 있으면 그것, 없으면 돌고 있는 것을 고른다. 목록을 읽지 못하면 자기 key를 쓴다 */
export function createKeyOn(run: Run, ownKey: string, now: () => number) {
  const seen = new Map<string, { at: number; key: Promise<string> }>()
  return (environment: string): Promise<string> => {
    const known = seen.get(environment)
    if (known && now() - known.at < KEEP_MS) return known.key
    const key = run(['plugin', 'list', '--environment', environment]).then(
      (answer) => {
        const mine = ((answer as { plugins?: Listed[] } | null)?.plugins ?? []).filter((one) => isOwnKey(one.pluginKey))
        const found = mine.find((one) => one.pluginKey === ownKey) ?? mine.find((one) => one.status === 'running') ?? mine[0]
        return (found?.pluginKey as string | undefined) ?? ownKey
      },
      () => {
        seen.delete(environment)
        return ownKey
      }
    )
    seen.set(environment, { at: now(), key })
    return key
  }
}
