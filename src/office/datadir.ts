// 자료 폴더 ~/.orca/hossam-orcaboard(0.8.9~). 0.8.8까지 쓴 ~/.orca/hossam-office-manager가 있으면 처음 켤 때 한 번 옮긴다.
// 자료를 잃는 길이 없게: 덮어쓰지 않고, 합치지 않고, 옛 폴더는 완전히 비었을 때만 지운다(안까지 한꺼번에 지우지 않음).
// 옮기기는 같은 디스크 안의 이름 바꾸기(rename)라 항목마다 통째로 옮겨지거나 그대로 남는다. 맥·윈도우 같음
import { lstat, readdir, rename, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tr } from '../../panel/i18n.js'

/** ~/.orca 아래 자료 폴더 이름. 자료 폴더 경로는 이 상수로만 만든다 */
export const DATA_DIR_NAME = 'hossam-orcaboard'
/** 0.8.8까지의 자료 폴더 이름(옮기기와 옛 기록의 경로 바꾸기에만 씀) */
export const OLD_DATA_DIR_NAME = 'hossam-office-manager'
/** 플러그인이 자료 폴더에 두는 이름. 새 폴더에 이 가운데 하나라도 있으면 이미 쓰는 폴더로 봄 */
export const PLUGIN_NAMES = ['guides.json', 'journal', 'org.json', 'backups', 'restore-points']

export type DirFs = {
  /** 'dir'·'file'(폴더가 아닌 것), 없으면 null */
  kind(path: string): Promise<'dir' | 'file' | null>
  list(dir: string): Promise<string[]>
  rename(from: string, to: string): Promise<void>
  /** 빈 폴더만 지움. 비어 있지 않으면 실패 */
  rmdirEmpty(dir: string): Promise<void>
}

export type DataDir = {
  /** 이번 실행에서 쓸 자료 폴더 */
  dir: string
  oldDir: string
  newDir: string
  /** moved: 옮김, new: 새 폴더만 있음, fresh: 둘 다 없음, both: 둘 다 있어 옮기지 않음, failed: 옮기지 못해 옛 폴더를 씀 */
  outcome: 'moved' | 'new' | 'fresh' | 'both' | 'failed'
  /** 사람에게 보일 한 줄(new·fresh면 '') */
  message: string
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** 자료 폴더를 정하고, 옛 폴더만 있으면(또는 새 폴더가 비어 있으면) 옮김 */
export async function settleDataDir(fs: DirFs, orcaDir: string, pathJoin: (...p: string[]) => string = join): Promise<DataDir> {
  const oldDir = pathJoin(orcaDir, OLD_DATA_DIR_NAME)
  const newDir = pathJoin(orcaDir, DATA_DIR_NAME)
  const base = { oldDir, newDir }
  let oldKind: 'dir' | 'file' | null
  let newKind: 'dir' | 'file' | null
  try {
    oldKind = await fs.kind(oldDir)
    newKind = await fs.kind(newDir)
  } catch (error) {
    // 있는지조차 모르면 아무것도 하지 않고 옛 이름을 씀(옛 폴더가 없으면 첫 쓰기 때 생김)
    return { ...base, dir: oldDir, outcome: 'failed', message: tr`자료 폴더를 확인하지 못해 옮기지 않았습니다: ${why(error)}` }
  }
  if (oldKind !== 'dir') return { ...base, dir: newDir, outcome: newKind ? 'new' : 'fresh', message: '' }
  if (newKind === 'file') {
    return { ...base, dir: oldDir, outcome: 'failed', message: tr`${newDir}가 폴더가 아니라 옮기지 않았습니다. 옛 자료 폴더 ${oldDir}를 그대로 씁니다.` }
  }
  if (newKind === null) {
    // 새 폴더가 없으면 옛 폴더를 통째로 이름만 바꿈
    try {
      await fs.rename(oldDir, newDir)
      return { ...base, dir: newDir, outcome: 'moved', message: tr`자료 폴더를 ${oldDir}에서 ${newDir}로 옮겼습니다.` }
    } catch (error) {
      return { ...base, dir: oldDir, outcome: 'failed', message: tr`자료 폴더를 옮기지 못해 옛 폴더 ${oldDir}를 그대로 씁니다: ${why(error)}` }
    }
  }
  // 둘 다 있음: 새 폴더에 플러그인 자료가 없고 이름이 하나도 겹치지 않을 때만 항목을 하나씩 옮김. 새 폴더의 다른 파일은 그대로 둠
  let oldItems: string[]
  let newItems: string[]
  try {
    oldItems = await fs.list(oldDir)
    newItems = await fs.list(newDir)
  } catch (error) {
    return { ...base, dir: oldDir, outcome: 'failed', message: tr`자료 폴더를 읽지 못해 옮기지 않고 옛 폴더 ${oldDir}를 그대로 씁니다: ${why(error)}` }
  }
  // 윈도우·맥은 대소문자를 가리지 않으므로 소문자로 견줌
  const taken = new Set(newItems.map((n) => n.toLowerCase()))
  const clash = [...PLUGIN_NAMES.filter((n) => taken.has(n)), ...oldItems.filter((n) => taken.has(n.toLowerCase()) && !PLUGIN_NAMES.includes(n.toLowerCase()))]
  if (clash.length > 0) {
    return {
      ...base,
      dir: newDir,
      outcome: 'both',
      message: tr`옛 자료 폴더 ${oldDir}가 남아 있습니다. 새 폴더 ${newDir}에 같은 이름(${clash.join(', ')})이 있어 덮어쓰거나 합치지 않고 새 폴더를 씁니다. 옛 폴더의 기록·복구 지점·사본이 필요하면 직접 옮겨 주세요.`
    }
  }
  const moved: string[] = []
  try {
    for (const name of oldItems) {
      const to = pathJoin(newDir, name)
      // rename은 파일을 덮어쓸 수 있어 바로 앞에서 한 번 더 확인함
      if ((await fs.kind(to)) !== null) throw new Error(tr`새 폴더에 ${name}가 생겼습니다.`)
      await fs.rename(pathJoin(oldDir, name), to)
      moved.push(name)
    }
  } catch (error) {
    // 이미 옮긴 항목을 옛 폴더로 되돌리고 옛 폴더를 씀
    const stuck: string[] = []
    for (const name of [...moved].reverse()) {
      try {
        await fs.rename(pathJoin(newDir, name), pathJoin(oldDir, name))
      } catch {
        stuck.push(name)
      }
    }
    const left = stuck.length ? tr` 되돌리지 못해 새 폴더에 남은 항목: ${stuck.join(', ')}.` : ''
    return { ...base, dir: oldDir, outcome: 'failed', message: tr`자료 폴더를 옮기다 멈추고 옛 폴더 ${oldDir}를 그대로 씁니다: ${why(error)}.${left}` }
  }
  let note = ''
  try {
    await fs.rmdirEmpty(oldDir)
  } catch (error) {
    note = tr` 옛 폴더는 비어 있지 않아 지우지 않았습니다(${why(error)}).`
  }
  return { ...base, dir: newDir, outcome: 'moved', message: tr`자료 폴더를 ${oldDir}에서 ${newDir}로 옮겼습니다(${moved.length}개 항목).${note}` }
}

/** 옛 기록에 남은 옛 자료 폴더 경로(복구 지점, guides.json)를 지금 자료 폴더 경로로 */
export function movedPath(path: string, data: Pick<DataDir, 'dir' | 'oldDir'>): string {
  if (data.dir === data.oldDir) return path
  for (const sep of ['/', '\\']) {
    if (path === data.oldDir) return data.dir
    if (path.startsWith(data.oldDir + sep)) return data.dir + path.slice(data.oldDir.length)
  }
  return path
}

export const nodeDirFs: DirFs = {
  async kind(path) {
    try {
      const st = await lstat(path)
      return st.isDirectory() ? 'dir' : 'file'
    } catch (error) {
      if ((error as { code?: string })?.code === 'ENOENT') return null
      throw error
    }
  },
  list: (dir) => readdir(dir),
  rename: (from, to) => rename(from, to),
  rmdirEmpty: (dir) => rmdir(dir)
}
