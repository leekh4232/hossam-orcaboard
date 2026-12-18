// 0.9.14 0.9.13에서 뺀 동기화가 남긴 것을 켤 때 지운다. 자료 폴더의 sync/와, 공용 폴더 저장 위치에서는 이 컴퓨터 칸
// (orcaboard-sync/computers/<id>/)만 지운다. 다른 컴퓨터 칸·orcaboard-sync/ 전체·GitHub 원격은 옛 판 컴퓨터가
// 아직 쓸 수 있어 두며, 경로가 예상과 다르거나 읽지 못하면 아무것도 지우지 않는다.

import { readFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DATA_DIR_NAME } from './datadir'

export type LeftoverFs = {
  /** 파일이 없으면 null, 그 밖의 읽기 실패는 던짐 */
  read(path: string): Promise<string | null>
  isDir(path: string): Promise<boolean>
  /** 폴더를 통째로 지움 */
  remove(path: string): Promise<void>
}

/** 옛 동기화가 쓰던 이름(src/office/sync/의 SYNC_DIR, 공용 폴더 저장 위치 kind) */
const SYNC_DIR = 'orcaboard-sync'
const FOLDER_KINDS = ['dropbox', 'gdrive-folder', 'folder']
/** 옛 동기화의 컴퓨터 id(randomBytes(9)의 base64url) */
const COMPUTER_ID = /^[A-Za-z0-9_-]{4,64}$/

/** 지운 것을 한 줄로 돌려줌. 지울 것이 없으면 null. 지우지 않고 넘어가면 까닭을 던짐 */
export async function removeSyncLeftovers(fs: LeftoverFs, dataDir: string): Promise<string | null> {
  const syncDir = join(dataDir, 'sync')
  if (basename(dataDir) !== DATA_DIR_NAME) throw new Error(`자료 폴더 이름이 예상과 달라 두었습니다: ${dataDir}`)
  if (!(await fs.isDir(syncDir))) return null
  const configText = await fs.read(join(syncDir, 'config.json'))
  const location = configText === null ? null : (JSON.parse(configText) as { location?: { kind?: string; path?: string | null } | null }).location
  const removed: string[] = []
  if (location?.path && FOLDER_KINDS.includes(location.kind ?? '')) {
    const stateText = await fs.read(join(syncDir, 'state.json'))
    const id = stateText === null ? null : (JSON.parse(stateText) as { computerId?: unknown }).computerId
    if (typeof id !== 'string' || !COMPUTER_ID.test(id)) throw new Error('이 컴퓨터의 동기화 id를 읽지 못해 두었습니다.')
    // 저장 위치 폴더가 없으면(Dropbox가 꺼져 있는 등) 다음에 켤 때 다시 봄
    if (!(await fs.isDir(location.path))) throw new Error(`동기화 저장 위치가 보이지 않아 두었습니다: ${location.path}`)
    const mine = join(location.path, SYNC_DIR, 'computers', id)
    if (await fs.isDir(mine)) {
      await fs.remove(mine)
      removed.push(mine)
    }
  }
  await fs.remove(syncDir)
  removed.push(syncDir)
  return `동기화를 뺀 판이라 남은 폴더를 지웠습니다: ${removed.join(', ')}`
}

export const nodeLeftoverFs: LeftoverFs = {
  async read(path) {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if ((error as { code?: string })?.code === 'ENOENT') return null
      throw error
    }
  },
  isDir: async (path) => (await stat(path).catch(() => null))?.isDirectory() ?? false,
  remove: (path) => rm(path, { recursive: true })
}
