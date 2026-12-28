// 0.9.0: 같은 컴퓨터에 이 플러그인이 둘 켜졌을 때(예: local.hossam-orcaboard와 leekh4232.hossam-orcaboard) 자동으로 쓰는 일은 한쪽만 한다.
// 두 설치는 플러그인 key가 달라 저장소·설정은 따로지만 자료 폴더(~/.orca/hossam-orcaboard)와 봇 폴더는 함께 쓴다.
// 자료 폴더에 「지금 자동 작업을 맡은 설치」를 적은 파일을 두고 1분마다 새로 쓴다. 3분 넘게 새로 쓰지 않으면 다른 설치가 이어받는다.
// 설치마다 instances/<key>.json에도 1분마다 적어, 맡은 쪽과 쉬는 쪽 모두 다른 설치가 켜져 있음을 패널에 알린다.
// 0.8.9 이하는 이 파일을 모르므로 막을 수 없다. 그래서 옛 설치는 새 설치를 켜기 전에 꺼야 한다(README의 순서)
import { tr } from '../panel/i18n.js'

export const LEASE_FILE = 'instance.json'
export const LEASE_MS = 60_000
export const STALE_MS = 180_000

export type Lease = { version: 1; key: string; pluginVersion: string; at: number }

export type LeaseFs = {
  read(path: string): Promise<string | null>
  /** 임시 파일에 쓴 뒤 이름을 바꿈 */
  write(path: string, text: string): Promise<void>
  /** 폴더 안 파일 이름(없으면 빈 목록) */
  list(dir: string): Promise<string[]>
}

export type Instance = {
  /** 파일을 읽고, 비었거나 자기 것이거나 묵었으면 자기 것으로 씀. 자동 작업을 맡았는지 돌려줌 */
  tick(): Promise<boolean>
  /** 마지막 tick 결과. tick 전에는 false */
  active(): boolean
  /** 자동 작업을 맡은 다른 설치(맡지 못했을 때만) */
  other(): Lease | null
  /** 최근 3분 안에 켜져 있던 다른 설치 */
  others(): Lease[]
}

function parse(text: string | null): Lease | null {
  if (!text) return null
  try {
    const raw = JSON.parse(text) as Partial<Lease>
    if (raw.version !== 1 || typeof raw.key !== 'string' || typeof raw.at !== 'number') return null
    return { version: 1, key: raw.key, pluginVersion: String(raw.pluginVersion ?? ''), at: raw.at }
  } catch {
    return null
  }
}

const fileKey = (key: string) => key.replace(/[^\w.-]+/g, '_')

export function createInstance(deps: { fs: LeaseFs; dir: string; join: (...p: string[]) => string; key: string; version: string; now: () => number }): Instance {
  let isActive = false
  let otherLease: Lease | null = null
  let seen: Lease[] = []
  const path = deps.join(deps.dir, LEASE_FILE)
  const seenDir = deps.join(deps.dir, 'instances')
  const mine = (): Lease => ({ version: 1, key: deps.key, pluginVersion: deps.version, at: deps.now() })
  const lookAround = async () => {
    await deps.fs.write(deps.join(seenDir, `${fileKey(deps.key)}.json`), JSON.stringify(mine()))
    const found: Lease[] = []
    for (const name of await deps.fs.list(seenDir)) {
      if (!name.endsWith('.json') || name === `${fileKey(deps.key)}.json`) continue
      const one = parse(await deps.fs.read(deps.join(seenDir, name)))
      if (one && one.key !== deps.key && deps.now() - one.at < STALE_MS) found.push(one)
    }
    seen = found
  }
  return {
    async tick() {
      await lookAround()
      const held = parse(await deps.fs.read(path))
      if (held && held.key !== deps.key && deps.now() - held.at < STALE_MS) {
        isActive = false
        otherLease = held
        return false
      }
      await deps.fs.write(path, JSON.stringify(mine()))
      // 둘이 거의 함께 썼으면 나중에 쓴 쪽이 맡는다. 다시 읽어 자기 것이 아니면 물러남
      const after = parse(await deps.fs.read(path))
      isActive = after?.key === deps.key
      otherLease = isActive ? null : after
      return isActive
    },
    active: () => isActive,
    other: () => otherLease,
    others: () => seen
  }
}

/** 다른 설치가 켜져 있을 때 패널에 보일 한 줄. 폴더 설치(local.)가 있으면 그쪽을 끄라고 권함 */
export function duplicateNote(me: string, active: boolean, others: Lease[]): string | null {
  if (others.length === 0) return null
  const keys = [me, ...others.map((o) => o.key)]
  const off = keys.find((k) => k.startsWith('local.')) ?? me
  const who = active ? tr`이 설치가` : tr`다른 설치가`
  return tr`이 컴퓨터에 Hossam OrcaBoard가 ${keys.length}개 켜져 있습니다(${keys.join(', ')}). 자동 업데이트·자동 내보내기는 ${who} 맡습니다. 하나만 남기려면 터미널에서 orca plugin disable ${off}를 실행하세요.`
}
