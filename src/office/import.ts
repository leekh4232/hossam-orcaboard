// 따로 쓰던 Hossam Office Manager(HOM) 플러그인이 저장한 설정과 기록을 처음 켤 때 한 번 가져온다.
// 플러그인 저장소(storage:own)와 설정(settings:own)은 플러그인 key마다 따로라 새 플러그인에서는 보이지 않는다.
// Orca는 이를 <사용자 자료>/plugins-data/<플러그인 key>/storage.json, settings.json에 둔다(Orca 1.4.310 확인).
// HOM 파일은 읽기만 하고, 이미 값이 있는 키는 덮어쓰지 않는다. ~/.orca 아래 자료 폴더는 0.8.9부터 datadir.ts가 새 이름으로 옮긴다.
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

/** 0.9.0 설치 방식이 바뀔 때 이어받은 결과를 남기는 키 */
export const CARRY_KEY = 'installCarry'

/** 이어받는 설정 키: 사무실 설정, 0.9.0 자동 업데이트, 0.9.55 꺼 둔 받기 설정 */
export const CARRY_SETTINGS = [...OFFICE_SETTINGS, 'autoUpdate', 'receiveGuides', 'receiveOrg', 'autoReapplyGuides']

/**
 * 0.9.0: 폴더 설치(local.hossam-orcaboard)를 GitHub 설치(<저장소 주인>.hossam-orcaboard)로 바꾸면 플러그인 key가 달라져
 * 저장소(변경 기록·되돌리기 자료·모델 목록 등)와 바꾼 설정이 새 설치에 보이지 않는다.
 * 처음 켤 때 한 번, 같은 플러그인의 다른 설치본 가운데 저장소를 가장 최근에 쓴 것에서 비어 있는 키만 가져온다.
 * 옛 설치본 파일은 읽기만 한다. 개발판처럼 자기 key를 모르면 아무것도 하지 않는다
 */
export async function carryOverInstall(
  orca: Store,
  ownKey: string | null,
  now = Date.now(),
  root = join(userDataPath(process.env, process.platform, homedir()), 'plugins-data'),
  fs: ImportFs = nodeFs
): Promise<void> {
  if (!ownKey || (await orca.storage.get(CARRY_KEY)) !== null) return
  const names = (await fs.list(root)).filter((name) => name.endsWith('.hossam-orcaboard') && name !== ownKey)
  let best: { name: string; at: number } | null = null
  for (const name of names) {
    const at = (await fs.modified(join(root, name, 'storage.json'))) ?? (await fs.modified(join(root, name, 'settings.json')))
    if (at !== null && (!best || at > best.at)) best = { name, at }
  }
  const storage: string[] = []
  const settings: string[] = []
  if (best) {
    const dir = join(root, best.name)
    const stored = objectOf(await fs.read(join(dir, 'storage.json'))) ?? {}
    for (const [key, value] of Object.entries(stored)) {
      if (SKIP.has(key) || key === CARRY_KEY || value === null || (await orca.storage.get(key)) !== null) continue
      await orca.storage.set(key, value as never)
      storage.push(key)
    }
    const chosen = objectOf(await fs.read(join(dir, 'settings.json'))) ?? {}
    for (const key of CARRY_SETTINGS) {
      if (!(key in chosen)) continue
      await orca.settings.set(key, chosen[key] as never)
      settings.push(key)
    }
  }
  await orca.storage.set(CARRY_KEY, { version: 1, at: now, from: best?.name ?? null, storage, settings })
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
