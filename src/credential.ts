// 「불편한 점 보내기」의 GitHub 로그인을 운영체제의 자격 증명 저장소(macOS 키체인, 윈도우 자격 증명 관리자)에 둔다.
// security·cmdkey 같은 명령을 부르면 비밀값이 인자로 다른 프로세스에 보이므로 Bun에 든 함수(Bun.secrets)를 쓴다.
// Orca 1.4.317부터 worker가 Bun으로 돈다. 그 전처럼 Electron의 Node로 돌면 이 함수가 없어 모든 호출이 실패하고,
// 부른 쪽(feedback.ts)은 켜 둔 동안만 기억한다. 파일에는 쓰지 않는다

import { tr } from '../panel/i18n.js'

export type SecretStore = {
  /** 없으면 null. 저장소를 쓸 수 없거나 접근을 거부하면 던진다 */
  load(): Promise<string | null>
  save(value: string): Promise<void>
  delete(): Promise<void>
}

type Item = { service: string; name: string }
type BunSecrets = {
  get(item: Item): Promise<string | null>
  set(item: Item & { value: string }): Promise<void>
  delete(item: Item): Promise<boolean>
}

const SERVICE = 'kr.hossam.orcaboard.feedback'

/** name은 설치 key. 같은 컴퓨터에 둘 설치해도 토큰을 함께 쓰지 않게 한다(한쪽이 갱신하면 다른 쪽 토큰이 무효가 됨) */
export function createSecretStore(name: string): SecretStore {
  const item = { service: SERVICE, name }
  const secrets = () => {
    const found = (globalThis as { Bun?: { secrets?: BunSecrets } }).Bun?.secrets
    if (!found) throw new Error(tr`자격 증명 저장소를 쓸 수 없습니다.`)
    return found
  }
  return {
    load: async () => secrets().get(item),
    save: async (value) => secrets().set({ ...item, value }),
    delete: async () => void (await secrets().delete(item))
  }
}
