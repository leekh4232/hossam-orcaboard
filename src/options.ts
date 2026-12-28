// 이 플러그인만의 설정(0.9.55). 패널 맨 위 「설정」에서 고치고 플러그인 저장소에 둔다.
// 매니페스트의 설정으로 두지 않는 까닭: 설정을 더하거나 기본값을 바꾸면 이미 설치한 사람의 업데이트가 승인 필요로 멈출 수 있다(DEVELOPMENT.md)
//
// 「공유·받기」는 0.9.54까지 물어보지 않고 켜져 있었다. 새 설치는 모두 끄고, 전부터 쓰던 설치만 켜진 채로 이어 간다.
// 전부터 쓰던 설치인지는 업데이트 기록의 마지막으로 켜진 버전(update.ran)으로 가린다. 이 버전에서 처음 켜졌거나 알 수 없으면 새 설치로 본다
import type { OrcaWorkerApi } from 'orca/worker'
import type { Options } from './protocol'
import { GUIDE_EXTRAS } from './office/soul'
import { compareVersions, STATE_KEY } from './update'

export const OPTIONS_KEY = 'options'
/** 이 버전부터 새 설치는 공유·받기가 꺼져 있다 */
const SHARING_ASKED = '0.9.55'
/** 이 버전부터 새 설치는 언어가 자동이다. 전부터 쓰던 설치는 운영체제 언어와 관계없이 한국어로 이어진다 */
const LANGUAGE_ASKED = '0.9.56'
/** 0.9.54까지 조직도에 고정되어 있던 팀 순서. 전부터 쓰던 설치에만 이어 준다 */
const OLD_TEAMS = ['운영팀', '개발팀', '교무팀', '기획팀']

export const NEW_OPTIONS: Options = { version: 1, language: 'auto', shareUsage: false, weekStart: 'mon', watchDir: '', teamOrder: [], topTeam: '', guideExtras: [], bots: {} }
export const KEPT_OPTIONS: Options = { ...NEW_OPTIONS, language: 'ko', shareUsage: true, teamOrder: OLD_TEAMS, topTeam: OLD_TEAMS[0], guideExtras: GUIDE_EXTRAS.map(({ id }) => id) }

const line = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** 저장했거나 패널이 보낸 값을 검사해 읽는다. 틀린 칸은 새 설치의 값으로 둔다. 언어가 없으면 0.9.55가 저장한 것이라 한국어다 */
export function parseOptions(value: unknown): Options {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const bots: Options['bots'] = {}
  for (const [id, one] of Object.entries((v.bots ?? {}) as Record<string, { team?: unknown; intro?: unknown } | null>)) {
    const team = line(one?.team, 30)
    const intro = line(one?.intro, 80)
    if (team || intro) bots[id] = { ...(team ? { team } : {}), ...(intro ? { intro } : {}) }
  }
  return {
    version: 1,
    language: v.language === 'auto' || v.language === 'en' ? v.language : 'ko',
    shareUsage: v.shareUsage === true,
    weekStart: v.weekStart === 'sun' ? 'sun' : 'mon',
    watchDir: typeof v.watchDir === 'string' ? v.watchDir.trim() : '',
    teamOrder: Array.isArray(v.teamOrder) ? [...new Set(v.teamOrder.map((team) => line(team, 30)).filter(Boolean))].slice(0, 50) : [],
    topTeam: line(v.topTeam, 30),
    guideExtras: Array.isArray(v.guideExtras) ? GUIDE_EXTRAS.map(({ id }) => id).filter((id) => (v.guideExtras as unknown[]).includes(id)) : [],
    bots
  }
}

export type OptionsStore = {
  /** 아직 정하지 못했으면(저장소 오류) 던진다. 부르는 쪽은 꺼진 것으로 본다 */
  read: () => Promise<Options>
  write: (value: unknown) => Promise<Options>
}

/** @param ready 옛 설치본에서 이어받기가 끝나는 때. 그 전에 보면 전부터 쓰던 설치를 새 설치로 본다 */
export function createOptions(orca: Pick<OrcaWorkerApi, 'storage' | 'settings'>, ready: Promise<unknown>): OptionsStore {
  // 처음 켤 때 한 번 본 것을 기억한다. 조금 뒤 업데이트 확인이 update.ran을 이 버전으로 고쳐 쓴다
  let first: Options | null = null
  let settling: Promise<Options> | null = null
  const settle = async (): Promise<Options> => {
    await ready
    const saved = await orca.storage.get(OPTIONS_KEY)
    if (saved !== null) return parseOptions(saved)
    if (first === null) {
      const ran = ((await orca.storage.get(STATE_KEY)) as { ran?: unknown } | null)?.ran
      const before = (version: string) => typeof ran === 'string' && compareVersions(ran, version) < 0
      first = before(SHARING_ASKED) ? KEPT_OPTIONS : { ...NEW_OPTIONS, language: before(LANGUAGE_ASKED) ? 'ko' : 'auto' }
    }
    if (!first.shareUsage) {
      await orca.settings.set('receiveGuides', false)
      await orca.settings.set('receiveOrg', false)
    }
    await orca.storage.set(OPTIONS_KEY, first)
    return first
  }
  const read = () =>
    (settling ??= settle().finally(() => {
      settling = null
    }))
  return {
    read,
    write: async (value) => {
      await read()
      const next = parseOptions(value)
      await orca.storage.set(OPTIONS_KEY, next)
      return next
    }
  }
}
