// 백업 zip 파일 만들기와 백업(zip 파일·옛 폴더) 읽기, 봇 파일 모으기. 파일 접근은 넘겨받은 Fs로만 한다(시험에서는 메모리 Fs).
// 지우는 동작은 없다. 쓰기는 새로 만든 백업 zip 파일·복구 지점 폴더 안과, 허용 검사를 통과한 봇 홈 파일에만 한다.
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BACKUP_PREFIX, FORMAT, FORMAT_VERSION, isSecretFile, OLD_BACKUP_PREFIX, type Manifest, type Office } from './backup'
import { createFile, replaceFile } from './safewrite'
import { cleanText } from './secrets'
import { makeZip, unzip, zipEntries, zipRead, type ZipSource } from './zip'
import { tr } from '../../panel/i18n.js'

export type Entry = { name: string; kind: 'file' | 'dir' | 'link' }

export type Fs = {
  /** 폴더가 없으면 빈 목록 */
  list(dir: string): Promise<Entry[]>
  /** 파일이 없으면 null */
  read(path: string): Promise<Uint8Array | null>
  /** 부모 폴더를 만들고 씀. 있던 파일의 권한은 지키고, executable이면 실행 권한을 더함 */
  write(path: string, data: Uint8Array, executable?: boolean): Promise<void>
  /** 실행 권한이 있는 파일인지. 윈도우에는 없음 */
  executable(path: string): Promise<boolean>
  /** 새 폴더 만들기. 이미 있으면 실패 */
  mkdirNew(path: string): Promise<void>
  /** 새 파일 쓰기(부모 폴더는 만듦). 이미 있으면 EEXIST로 실패 */
  writeNew(path: string, data: Uint8Array): Promise<void>
  /** 파일 크기. 파일이 아니면 null */
  size(path: string): Promise<number | null>
  /** 파일의 start부터 length바이트 */
  readPart(path: string, start: number, length: number): Promise<Uint8Array>
  /** 폴더를 만들고 본인만 열 수 있게 함(맥·리눅스 0700. 윈도우는 사용자 폴더의 권한을 이어받음) */
  lock(dir: string): Promise<void>
  /** 실제 경로(심볼릭 링크를 따라감). 없으면 null */
  real(path: string): Promise<string | null>
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')
export const toBytes = (text: string) => encoder.encode(text)
export const toText = (data: Uint8Array) => decoder.decode(data)

export function hashBytes(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/** BOM을 남기는 글. 이진 파일이나 UTF-8이 아닌 글이면 null */
export function utf8Text(data: Uint8Array): string | null {
  if (data.subarray(0, 8192).includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch {
    return null
  }
}

/** UTF-8이 아닌 글(메모장의 UTF-16, 옛 한글 CP949)에 비밀값 줄이 있는지. 줄만 빼면 글이 깨지므로 파일째 담지 않는 데 씀 */
function hasForeignSecret(data: Uint8Array): boolean {
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : data.subarray(0, 8192).includes(0) ? null : 'euc-kr'
  return encoding !== null && cleanText(new TextDecoder(encoding).decode(data)).removed > 0
}

/** 줄이 빠지면 망가지는 파일. 스킬 폴더에서 설명 글(md)이 아닌 것 */
export const breaksWithoutLines = (rel: string) => rel.startsWith('skills/') && !rel.toLowerCase().endsWith('.md')

/** 한 파일이 이보다 크면 담지 않음 */
const MAX_FILE = 4 * 1024 * 1024

export type Collected = {
  /** bots/<폴더>/ 아래 상대 경로(/ 구분) → 내용 */
  files: Map<string, Uint8Array>
  removed: Record<string, number>
  skipped: string[]
  /** files 가운데 실행 권한이 있던 것 */
  executable: string[]
}

async function walk(fs: Fs, dir: string, rel: string, out: { rel: string; path: string }[], skipped: string[]): Promise<void> {
  for (const e of await fs.list(dir)) {
    const path = join(dir, e.name)
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.name === '.DS_Store' || e.name === 'Thumbs.db') continue
    if (e.kind === 'link') {
      skipped.push(tr`${r} (심볼릭 링크)`)
      continue
    }
    if (isSecretFile(e.name)) {
      skipped.push(tr`${r} (이름이 키·로그인 파일 같음)`)
      continue
    }
    if (e.kind === 'dir') await walk(fs, path, r, out, skipped)
    else out.push({ rel: r, path })
  }
}

/**
 * 봇 홈에서 담을 파일을 모음: SOUL.md, MEMORY.md, memory/ 아래 md, skills/ 아래 전부, avatar.png.
 * 글 파일은 줄바꿈을 LF로 맞추고 비밀값처럼 보이는 줄을 뺌. AGENTS.md·CLAUDE.md·bot.json은 담지 않음.
 * raw면 원본 그대로 모음(이 컴퓨터에만 두는 복구 지점)
 */
export async function collectBot(fs: Fs, home: string, raw = false): Promise<Collected> {
  const picked: { rel: string; path: string }[] = []
  const skipped: string[] = []
  const links = new Set((await fs.list(home)).filter((e) => e.kind === 'link').map((e) => e.name))
  for (const name of ['SOUL.md', 'MEMORY.md', 'avatar.png', 'memory', 'skills']) {
    if (links.has(name)) skipped.push(tr`${name} (심볼릭 링크)`)
    else if (name.includes('.')) picked.push({ rel: name, path: join(home, name) })
  }
  const notes: { rel: string; path: string }[] = []
  if (!links.has('memory')) await walk(fs, join(home, 'memory'), 'memory', notes, skipped)
  picked.push(...notes.filter((n) => n.rel.toLowerCase().endsWith('.md')))
  if (!links.has('skills')) await walk(fs, join(home, 'skills'), 'skills', picked, skipped)
  const files = new Map<string, Uint8Array>()
  const removed: Record<string, number> = {}
  const executable: string[] = []
  for (const { rel, path } of picked) {
    const data = await fs.read(path)
    if (!data) continue
    if (data.length > MAX_FILE) {
      skipped.push(tr`${rel} (${Math.round(data.length / 1024 / 1024)}MB, 너무 큼)`)
      continue
    }
    if (rel.startsWith('skills/') && (await fs.executable(path))) executable.push(rel)
    const text = raw || rel === 'avatar.png' ? null : utf8Text(data)
    if (text === null) {
      if (raw || rel === 'avatar.png' || !hasForeignSecret(data)) files.set(rel, data)
      else skipped.push(tr`${rel} (비밀값처럼 보이는 줄이 있으나 UTF-8이 아니라 뺄 수 없음)`)
      continue
    }
    const clean = cleanText(text, breaksWithoutLines(rel))
    if (clean.removed > 0) removed[rel] = clean.removed
    files.set(rel, toBytes(clean.text))
  }
  return { files, removed, skipped, executable: executable.filter((rel) => files.has(rel)) }
}

export type Bundle = { folder: string; manifest: Manifest; office: Office; files: Map<string, Uint8Array> }

/** office.json과 봇 파일로 manifest(파일 해시)를 만듦 */
export function makeBundle(
  folder: string,
  office: Office,
  botFiles: Map<string, Uint8Array>,
  meta: { hom: string; orca: string; computer: string; os: string; at: number; removed: Record<string, number>; skipped: string[]; raw?: boolean; executable?: string[] }
): Bundle {
  const files = new Map<string, Uint8Array>([['office.json', toBytes(JSON.stringify(office, null, 2) + '\n')], ...botFiles])
  const hashes: Record<string, string> = {}
  for (const [rel, data] of files) hashes[rel] = hashBytes(data)
  const manifest: Manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    hom: meta.hom,
    orca: meta.orca,
    computer: meta.computer,
    os: meta.os,
    createdAt: new Date(meta.at).toISOString(),
    createdAtMs: meta.at,
    files: hashes,
    ...(meta.raw ? { raw: true } : {}),
    ...(meta.executable?.length ? { executable: meta.executable } : {}),
    filtered: { lines: Object.values(meta.removed).reduce((a, b) => a + b, 0), byFile: meta.removed, skippedFiles: meta.skipped }
  }
  return { folder, manifest, office, files }
}

/** 새 백업 폴더를 만들고 파일을 씀. 같은 이름이 있으면 -2, -3…을 붙임. 만든 폴더 경로를 돌려줌 */
export async function writeBundle(fs: Fs, parent: string, bundle: Bundle): Promise<string> {
  let dir = ''
  for (let n = 1; n < 100; n++) {
    const candidate = join(parent, n === 1 ? bundle.folder : `${bundle.folder}-${n}`)
    try {
      await fs.mkdirNew(candidate)
      dir = candidate
      break
    } catch (error) {
      if (!String(error).includes('EEXIST')) throw error
    }
  }
  if (!dir) throw new Error(tr`백업 폴더 이름을 정하지 못했습니다.`)
  for (const [rel, data] of bundle.files) {
    if (rel.split('/').some((p) => p === '..' || p === '')) throw new Error(tr`잘못된 파일 경로: ${rel}`)
    await fs.write(join(dir, ...rel.split('/')), data)
  }
  await fs.write(join(dir, 'manifest.json'), manifestBytes(bundle))
  return dir
}

const manifestBytes = (bundle: Bundle) => toBytes(JSON.stringify(bundle.manifest, null, 2) + '\n')

/**
 * 백업 zip 파일 하나를 새로 씀(0.8.8). 안의 모양은 옛 백업 폴더와 같음(manifest.json, office.json, bots/…).
 * 같은 이름이 있으면 -2, -3…을 붙이고 덮어쓰지 않음. 만든 파일 경로를 돌려줌
 */
export async function writeZip(fs: Fs, parent: string, bundle: Bundle): Promise<string> {
  for (const rel of bundle.files.keys()) if (rel.split('/').some((p) => p === '..' || p === '')) throw new Error(tr`잘못된 파일 경로: ${rel}`)
  const data = makeZip([['manifest.json', manifestBytes(bundle)], ...bundle.files], bundle.manifest.createdAtMs, new Set(bundle.manifest.executable))
  for (let n = 1; n < 100; n++) {
    const candidate = join(parent, `${n === 1 ? bundle.folder : `${bundle.folder}-${n}`}.zip`)
    try {
      await fs.writeNew(candidate, data)
      return candidate
    } catch (error) {
      if (!String(error).includes('EEXIST')) throw error
    }
  }
  throw new Error(tr`백업 파일 이름을 정하지 못했습니다.`)
}

function parseJson(data: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(toText(data))
  } catch {
    throw new Error(tr`백업의 ${name}이 깨져 읽지 못했습니다. 다른 백업을 골라 주세요.`)
  }
}

export type ReadBundle = Bundle & { dir: string; problems: string[]; extra: string[] }

/** 백업 안 파일을 읽는 곳: 옛 백업 폴더나 zip 파일 */
type Source = { read(rel: string): Promise<Uint8Array | null>; all(): Promise<string[]> }

export const isZipPath = (path: string) => /\.zip$/i.test(path)

async function listAll(fs: Fs, dir: string, rel: string, out: string[]): Promise<void> {
  for (const e of await fs.list(dir)) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.kind === 'dir') await listAll(fs, join(dir, e.name), r, out)
    else out.push(r)
  }
}

async function zipSource(fs: Fs, path: string): Promise<Source> {
  const data = await fs.read(path)
  if (!data) throw new Error(tr`백업 zip 파일이 없습니다: ${path}`)
  const files = await unzip(data)
  return { read: async (rel) => files.get(rel) ?? null, all: async () => [...files.keys()] }
}

function folderSource(fs: Fs, dir: string): Source {
  return {
    read: (rel) => fs.read(join(dir, ...rel.split('/'))),
    all: async () => {
      const out: string[] = []
      await listAll(fs, dir, '', out)
      return out
    }
  }
}

/**
 * 백업을 읽고 manifest의 해시와 맞춰 봄. 맞지 않는 파일은 problems에.
 * 경로가 .zip으로 끝나면 zip 파일(0.8.8~), 아니면 옛 백업 폴더(0.8.7까지)로 읽음
 */
export async function readBundle(fs: Fs, dir: string): Promise<ReadBundle> {
  const src = isZipPath(dir) ? await zipSource(fs, dir) : folderSource(fs, dir)
  const raw = await src.read('manifest.json')
  if (!raw) throw new Error(tr`manifest.json이 없습니다. OrcaBoard 백업(zip 파일이나 옛 백업 폴더)을 골라 주세요.`)
  const manifest = parseJson(raw, 'manifest.json') as Manifest | null
  if (manifest?.format !== FORMAT || !manifest.files || typeof manifest.files !== 'object') throw new Error(tr`OrcaBoard 백업이 아닙니다(manifest.json 형식이 다름).`)
  const files = new Map<string, Uint8Array>()
  const problems: string[] = []
  for (const [rel, hash] of Object.entries(manifest.files)) {
    if (rel.split('/').some((p) => p === '..' || p === '')) {
      problems.push(tr`잘못된 경로: ${rel}`)
      continue
    }
    const data = await src.read(rel)
    if (!data) problems.push(tr`없음: ${rel}`)
    else if (hashBytes(data) !== hash) problems.push(tr`해시 다름: ${rel}`)
    else files.set(rel, data)
  }
  const all = await src.all()
  const extra = all.filter((rel) => rel !== 'manifest.json' && !(rel in manifest.files) && !rel.endsWith('.DS_Store'))
  const officeBytes = files.get('office.json')
  if (!officeBytes) throw new Error(tr`office.json을 읽지 못했습니다. ${problems.join(', ')}`)
  const office = parseJson(officeBytes, 'office.json') as Office
  return { folder: dir, dir, manifest, office, files, problems, extra }
}

/** zip 파일 안 manifest.json만 읽음. 파일 전체를 읽지 않고 끝의 목록과 그 항목만 읽음 */
async function zipManifest(fs: Fs, path: string): Promise<Uint8Array | null> {
  const size = await fs.size(path)
  if (size === null) return null
  const src: ZipSource = { size, read: (start, length) => fs.readPart(path, start, length) }
  const entry = (await zipEntries(src)).find((e) => e.name === 'manifest.json')
  return entry ? zipRead(src, entry) : null
}

/** 백업 목록: <BACKUP_PREFIX>-*.zip 파일(0.8.8~)과 manifest.json이 있는 옛 hom-backup-* 폴더 */
export async function listBundles(fs: Fs, parent: string): Promise<{ path: string; name: string; manifest: Manifest | null }[]> {
  const out: { path: string; name: string; manifest: Manifest | null }[] = []
  for (const e of await fs.list(parent)) {
    const zip = e.kind === 'file' && isZipPath(e.name) && e.name.startsWith(`${BACKUP_PREFIX}-`)
    const old = e.kind === 'dir' && e.name.startsWith(`${OLD_BACKUP_PREFIX}-`)
    if (!zip && !old) continue
    const path = join(parent, e.name)
    let manifest: Manifest | null = null
    try {
      const raw = zip ? await zipManifest(fs, path) : await fs.read(join(path, 'manifest.json'))
      manifest = raw ? (JSON.parse(toText(raw)) as Manifest) : null
    } catch {}
    out.push({ path, name: e.name, manifest })
  }
  return out.sort((a, b) => (b.manifest?.createdAtMs ?? 0) - (a.manifest?.createdAtMs ?? 0))
}

// ── 봇 홈 쓰기 허용 ───────────────────────────────────────────

const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')

/** 복원이 쓸 수 있는 봇 홈 안 경로 */
export function allowedBotFile(rel: string): boolean {
  const parts = rel.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false
  if (parts.length === 1) return ['SOUL.md', 'MEMORY.md', 'avatar.png'].includes(rel)
  if (parts[0] === 'memory') return rel.toLowerCase().endsWith('.md')
  return parts[0] === 'skills' && parts.length >= 3
}

/**
 * 봇 홈 파일 쓰기 허용 검사. `<botsDir>/<폴더 하나>/<허용 경로>`이고, 그 폴더 bot.json의 id가
 * 지금 Orca 봇 목록에 있고, 이미 있는 상위 폴더와 파일이 심볼릭 링크로 밖을 가리키지 않을 때만 null
 */
export async function botFileRefusal(fs: Fs, path: string, botsDir: string, botIds: Set<string>): Promise<string | null> {
  const p = slash(path)
  const base = slash(botsDir) + '/'
  if (!p.startsWith(base)) return tr`봇 홈 안의 파일만 쓸 수 있습니다.`
  const [folder, ...rest] = p.slice(base.length).split('/')
  const rel = rest.join('/')
  if (!folder || folder === '.' || folder === '..' || !allowedBotFile(rel)) return tr`복원이 쓰지 않는 파일입니다: ${rel || folder}`
  const home = join(botsDir, folder)
  try {
    const json = JSON.parse(toText((await fs.read(join(home, 'bot.json'))) ?? toBytes('{}'))) as { id?: string }
    if (!json.id || !botIds.has(json.id)) return tr`Orca 봇 목록에 없는 봇 폴더입니다.`
    const realBots = await fs.real(botsDir)
    const realHome = await fs.real(home)
    if (!realBots || !realHome || slash(realHome) !== slash(join(realBots, folder))) return tr`심볼릭 링크로 연결된 봇 폴더에는 쓰지 않습니다.`
    // 이미 있는 상위 폴더·파일의 실제 경로가 봇 홈 안에 있어야 함
    let cur = home
    for (const part of rel.split('/')) {
      cur = join(cur, part)
      const real = await fs.real(cur)
      if (real === null) break
      if (slash(real) !== slash(join(realHome, slash(cur).slice(slash(home).length + 1)))) return tr`심볼릭 링크로 연결된 경로에는 쓰지 않습니다.`
    }
  } catch (error) {
    return tr`봇 폴더를 확인하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`
  }
  return null
}

// ── 실제 파일 시스템 ─────────────────────────────────────────

const code = (error: unknown) => (error as { code?: string })?.code

export const nodeFs: Fs = {
  async list(dir) {
    try {
      const entries = await readdir(dir, { withFileTypes: true })
      return entries.map((e) => ({ name: e.name, kind: e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : 'file' }))
    } catch (error) {
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return []
      throw error
    }
  },
  async read(path) {
    try {
      const st = await lstat(path)
      if (!st.isFile()) return null
      return await readFile(path)
    } catch (error) {
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return null
      throw error
    }
  },
  async write(path, data, executable) {
    await mkdir(dirname(path), { recursive: true })
    await replaceFile(path, data, executable)
  },
  async executable(path) {
    return process.platform !== 'win32' && ((await stat(path)).mode & 0o111) !== 0
  },
  async mkdirNew(path) {
    await mkdir(dirname(path), { recursive: true })
    await mkdir(path)
  },
  async lock(dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700)
  },
  async real(path) {
    try {
      return await realpath(path)
    } catch {
      return null
    }
  },
  async writeNew(path, data) {
    await mkdir(dirname(path), { recursive: true })
    await createFile(path, data)
  },
  async size(path) {
    try {
      const st = await lstat(path)
      return st.isFile() ? st.size : null
    } catch (error) {
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return null
      throw error
    }
  },
  async readPart(path, start, length) {
    const handle = await open(path, 'r')
    try {
      const buf = new Uint8Array(length)
      const { bytesRead } = await handle.read(buf, 0, length, start)
      return buf.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }
}
