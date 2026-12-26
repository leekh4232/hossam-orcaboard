// 새 폴더 등록 후보. `~/workspace` 바로 아래 폴더 중 Orca에 없는 것을 찾는다. 읽기만 한다.
import { existsSync } from 'node:fs'
import { readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homePath, pathKey, within, type RawRepo } from './projects'
import type { FolderCandidate } from './protocol'

export type FolderEntry = { name: string; isDirectory: boolean }

export type ScanInput = {
  root: string
  entries: FolderEntry[]
  /** 등록된 저장소 경로를 실제 경로로 맞춘 것(pathKey까지 거침) */
  registered: Set<string>
  /** 폴더 실제 경로(pathKey까지 거침) */
  realOf: (path: string) => string
  isGit: (path: string) => boolean
  home: string
  dismissed: string[]
  protectedPaths: string[]
}

/** 후보 계산(순수 함수). 숨은 폴더(.으로 시작), 숨김 처리한 후보, 보호 목록은 뺌 */
export function candidatesOf(input: ScanInput): FolderCandidate[] {
  const dismissed = new Set(input.dismissed.map((p) => pathKey(p, input.home)))
  const guarded = input.protectedPaths.map((p) => pathKey(p, input.home))
  return input.entries
    .filter((e) => e.isDirectory && !e.name.startsWith('.'))
    .map((e) => join(input.root, e.name))
    .filter((path) => {
      const real = input.realOf(path)
      const plain = pathKey(path, input.home)
      if (input.registered.has(real) || input.registered.has(plain)) return false
      if (dismissed.has(plain)) return false
      return !guarded.some((g) => within(plain, g) || within(real, g))
    })
    .map((path) => ({
      path,
      home: homePath(path, input.home),
      name: basename(path),
      kind: input.isGit(path) ? ('git' as const) : ('folder' as const)
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

async function realOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return path
  }
}

/** 실제 파일 시스템으로 후보를 찾음. git은 실제 경로(/private/tmp 등)로 저장되므로 양쪽을 실제 경로로 맞춤(0단계 확인) */
export async function scanFolders(options: {
  root: string
  repos: RawRepo[]
  home: string
  dismissed: string[]
  protectedPaths: string[]
}): Promise<FolderCandidate[]> {
  const dirents = await readdir(options.root, { withFileTypes: true })
  const entries = dirents.map((d) => ({ name: d.name, isDirectory: d.isDirectory() }))
  const registered = new Set<string>()
  for (const repo of options.repos) {
    registered.add(pathKey(repo.path, options.home))
    registered.add(pathKey(await realOrSelf(repo.path), options.home))
  }
  const reals = new Map<string, string>()
  for (const e of entries) {
    const path = join(options.root, e.name)
    if (e.isDirectory) reals.set(path, pathKey(await realOrSelf(path), options.home))
  }
  return candidatesOf({
    root: options.root,
    entries,
    registered,
    realOf: (path) => reals.get(path) ?? pathKey(path, options.home),
    isGit: (path) => existsSync(join(path, '.git')),
    home: options.home,
    dismissed: options.dismissed,
    protectedPaths: options.protectedPaths
  })
}
