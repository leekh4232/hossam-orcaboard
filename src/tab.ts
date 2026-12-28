// 플러그인 목록에서 실행 중인 자기 항목을 찾는다. 작업 현황을 다시 열 때와 자동 업데이트가 쓴다.
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RunOrca } from './cli'
import { tr } from '../panel/i18n.js'

// 이 플러그인이 실행되는 폴더(src의 위). 설치본은 Orca의 plugins/<이름>/<내용 해시>/ 폴더다.
const ROOT = fileURLToPath(new URL('..', import.meta.url))

export type ListedPlugin = { pluginKey: string; source?: { contentHash?: string | null; reference?: string | null } }

const trimSlash = (path: string) => path.replace(/[\\/]+$/, '')

/**
 * 실행 중인 이 플러그인의 이름(pluginKey). 설치 방법에 따라 앞부분이 다르고(폴더는 local, GitHub는 저장소 주인)
 * 옛 설치본이 꺼진 채 남아 있을 수 있으므로, 이름 대신 지금 실행 중인 폴더로 자기 항목을 찾는다.
 * 설치본은 폴더 이름이 내용 해시이고, 개발 모드는 원본 폴더에서 바로 돈다
 */
export async function findPluginKey(runOrca: RunOrca, root = ROOT): Promise<string> {
  const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: ListedPlugin[] }
  const me = findSelf(plugins, root)
  if (!me) throw new Error(tr`실행 중인 Hossam OrcaBoard 플러그인을 플러그인 목록에서 찾지 못했습니다`)
  return me.pluginKey
}

/** 플러그인 목록에서 지금 실행 중인 폴더(root)의 항목. 자동 업데이트도 이것으로 설치 출처를 본다(0.9.0) */
export function findSelf<T extends ListedPlugin>(plugins: T[], root = ROOT): T | undefined {
  const here = trimSlash(root)
  const hash = basename(here)
  return (
    plugins.find(({ source }) => source?.contentHash === hash) ??
    plugins.find(({ source }) => source?.reference != null && trimSlash(source.reference) === here)
  )
}
