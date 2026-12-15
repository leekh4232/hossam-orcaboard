// 따로 쓰던 Hossam Office Manager(HOM) 플러그인이 저장한 설정과 기록을 처음 켤 때 한 번 가져온다.
// 플러그인 저장소(storage:own)와 설정(settings:own)은 플러그인 key마다 따로라 새 플러그인에서는 보이지 않는다.
// Orca는 이를 <사용자 자료>/plugins-data/<플러그인 key>/storage.json, settings.json에 둔다(Orca 1.4.310 확인).
// HOM 파일은 읽기만 하고, 이미 값이 있는 키는 덮어쓰지 않는다. ~/.orca/hossam-office-manager 아래 파일은 같은 곳을 그대로 쓴다.
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { userDataPath } from './orcastate'

export const IMPORT_KEY = 'officeImport'

/** 가져오지 않는 저장소 키. 마지막으로 본 탭은 작업 현황부터 보이게 둔다 */
const SKIP = new Set(['tab'])

/** HOM이 선언했던 설정 키. 이 밖의 키는 가져오지 않는다 */
export const OFFICE_SETTINGS = [
  'warn5h',
  'warnWeekly',
  'workerLimit',
  'idleHours',
  'autoUnregister',
  'autoRegister',
  'protectedPaths',
  'backupDir',
  'autoExportHours'
]

export type ImportFs = {
  list: (dir: string) => Promise<string[]>
  read: (path: string) => Promise<string | null>
  modified: (path: string) => Promise<number | null>
}

const nodeFs: ImportFs = {
  list: (dir) => readdir(dir).catch(() => []),
  read: (path) => readFile(path, 'utf8').catch(() => null),
  modified: async (path) => (await stat(path).catch(() => null))?.mtimeMs ?? null
}

type Store = Pick<OrcaWorkerApi, 'storage' | 'settings'>

function objectOf(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as unknown
    return typeof value === 'object' && value && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** HOM 자료 폴더. 같은 HOM을 여러 출처(로컬 폴더·Git)로 설치했으면 저장소를 가장 최근에 쓴 것 */
async function findHomData(root: string, fs: ImportFs): Promise<string | null> {
  const names = (await fs.list(root)).filter((name) => name.endsWith('.hossam-office-manager'))
  let best: { dir: string; at: number } | null = null
  for (const name of names) {
    const dir = join(root, name)
    const at = (await fs.modified(join(dir, 'storage.json'))) ?? (await fs.modified(join(dir, 'settings.json')))
    if (at !== null && (!best || at > best.at)) best = { dir, at }
  }
  return best?.dir ?? null
}

/** 한 번만 가져온다. 결과(가져온 키)를 IMPORT_KEY에 남긴다 */
export async function importOfficeData(
  orca: Store,
  now = Date.now(),
  root = join(userDataPath(process.env, process.platform, homedir()), 'plugins-data'),
  fs: ImportFs = nodeFs
): Promise<void> {
  if ((await orca.storage.get(IMPORT_KEY)) !== null) return
  const dir = await findHomData(root, fs)
  const storage: string[] = []
  const settings: string[] = []
  if (dir) {
    const stored = objectOf(await fs.read(join(dir, 'storage.json'))) ?? {}
    for (const [key, value] of Object.entries(stored)) {
      if (SKIP.has(key) || value === null || (await orca.storage.get(key)) !== null) continue
      await orca.storage.set(key, value as never)
      storage.push(key)
    }
    // settings.json에는 사람이 Settings에서 바꾼 값만 있다. 나머지는 같은 기본값을 그대로 쓴다.
    const chosen = objectOf(await fs.read(join(dir, 'settings.json'))) ?? {}
    for (const key of OFFICE_SETTINGS) {
      if (!(key in chosen)) continue
      await orca.settings.set(key, chosen[key] as never)
      settings.push(key)
    }
  }
  await orca.storage.set(IMPORT_KEY, { version: 1, at: now, found: dir !== null, storage, settings })
}

/**
 * 가져오기가 끝날 때까지 사무실 쪽의 저장소·설정 읽기와 쓰기를 기다리게 한 orca.
 * 요청 처리기는 바로 등록해 패널이 먼저 물어도 답하고, 값만 가져온 뒤에 읽는다.
 */
export function afterImport(orca: OrcaWorkerApi, ready: Promise<unknown>): OrcaWorkerApi {
  const wait = <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await ready
      return call(...args)
    }
  const storage: OrcaWorkerApi['storage'] = {
    get: wait((key: string) => orca.storage.get(key)),
    set: wait((key: string, value: Parameters<OrcaWorkerApi['storage']['set']>[1]) => orca.storage.set(key, value)),
    delete: wait((key: string) => orca.storage.delete(key)),
    keys: wait(() => orca.storage.keys()),
    onDidChange: (listener) => orca.storage.onDidChange(listener)
  }
  const getSettings = wait((key?: string) => (key === undefined ? orca.settings.get() : orca.settings.get(key)))
  const settings = {
    get: getSettings,
    set: wait((key: string, value: Parameters<OrcaWorkerApi['settings']['set']>[1]) => orca.settings.set(key, value)),
    onDidChange: (listener: Parameters<OrcaWorkerApi['settings']['onDidChange']>[0]) => orca.settings.onDidChange(listener)
  } as OrcaWorkerApi['settings']
  return {
    api: orca.api,
    commands: orca.commands,
    events: orca.events,
    hooks: orca.hooks,
    host: orca.host,
    panels: orca.panels,
    storage,
    settings,
    secrets: orca.secrets,
    grantedCapabilities: orca.grantedCapabilities,
    log: (message) => orca.log(message)
  }
}
