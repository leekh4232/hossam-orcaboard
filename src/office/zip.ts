// 백업 zip 파일 만들기·읽기(0.8.8). 운영체제 명령(zip·unzip·ditto·tar)을 부르지 않고 node:zlib의 deflate만 씀.
// 저장소는 의존성을 설치본에 묶어 보내지 않아(node_modules 없음, orca가 저장소 파일을 그대로 씀) 직접 짰다.
// 만드는 쪽: 폴더 항목 없이 파일만, 이름은 UTF-8(플래그 비트 11, 만든 곳 유닉스), 압축이 줄지 않으면 그대로 담음(방식 0).
// 읽는 쪽: 방식 0·8만 받음. zip64·암호·폴더 밖을 가리키는 이름(.., 절대 경로, \, 드라이브 문자)·겹친 이름은 거부함.
// 풀어서 임시 폴더에 쓰지 않고 메모리에서만 읽는다.
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { locale, tr } from '../../panel/i18n.js'

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const UTF8 = 0x0800
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })

/** 그 시각(이 컴퓨터 시간대)을 zip의 DOS 날짜·시각으로. 1980년 앞이면 1980-01-01 */
function dosTime(at: number): { time: number; date: number } {
  const d = new Date(at)
  if (d.getFullYear() < 1980) return { time: 0, date: (1 << 5) | 1 }
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

/** zip64 없이 담을 수 있는 수와 크기. 넘으면 수가 넘쳐 일부만 읽힌다 */
const MAX_FILES = 0xfffe
const MAX_BYTES = 0xfffffffe

/** 파일들([zip 안 이름, 내용])로 zip 하나를 만듦. 이름은 / 구분 상대 경로. executable은 실행 권한을 적을 이름 */
export function makeZip(files: [string, Uint8Array][], at: number, executable: ReadonlySet<string> = new Set()): Uint8Array {
  if (files.length > MAX_FILES) throw new Error(tr`담을 파일이 ${files.length.toLocaleString(locale())}개라 백업을 만들지 않았습니다(${MAX_FILES.toLocaleString(locale())}개까지). 스킬 폴더의 node_modules 같은 폴더를 옮긴 뒤 다시 해 주세요.`)
  const { time, date } = dosTime(at)
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const [name, data] of files) {
    const nameBytes = enc.encode(name)
    const deflated = deflateRawSync(data)
    const stored = deflated.length >= data.length
    const body = stored ? data : deflated
    const crc = crc32(data)
    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, UTF8, true)
    lv.setUint16(8, stored ? 0 : 8, true)
    lv.setUint16(10, time, true)
    lv.setUint16(12, date, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, body.length, true)
    lv.setUint32(22, data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    // 만든 곳을 유닉스(3)로 적음. MS-DOS(0)로 두면 맥·리눅스의 unzip이 UTF-8 표시를 무시하고 한글 이름을 깨뜨림
    cv.setUint16(4, (3 << 8) | 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, UTF8, true)
    cv.setUint16(10, stored ? 0 : 8, true)
    cv.setUint16(12, time, true)
    cv.setUint16(14, date, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, body.length, true)
    cv.setUint32(24, data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    // 유닉스 권한 rw-r--r--(보통 파일)나 rwxr-xr-x. 0이면 풀었을 때 아무도 읽지 못하는 파일이 됨
    cv.setUint32(38, ((executable.has(name) ? 0o100755 : 0o100644) << 16) >>> 0, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    locals.push(local, body)
    centrals.push(central)
    offset += local.length + body.length
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0)
  if (offset + cdSize > MAX_BYTES) throw new Error(tr`담을 파일이 모두 4GB를 넘어 백업을 만들지 않았습니다. 스킬 폴더의 큰 파일을 옮긴 뒤 다시 해 주세요.`)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + 22)
  let at2 = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at2)
    at2 += part.length
  }
  return out
}

/** zip 안 이름이 이 백업 안을 가리키는지. 아니면 그 까닭 */
export function badZipName(name: string): string | null {
  if (name.includes('\\')) return tr`\\가 든 이름`
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return tr`절대 경로`
  const parts = name.replace(/\/$/, '').split('/')
  if (parts.some((p) => p === '..')) return tr`..가 든 이름`
  if (parts.some((p) => p === '' || p === '.')) return tr`빈 경로 조각`
  return null
}

export type ZipEntry = { name: string; method: number; crc: number; packed: number; size: number; offset: number }

/** 읽을 곳: 전체 크기와 범위 읽기. 파일 전체를 메모리에 둔 것이든 디스크의 일부를 읽는 것이든 같게 씀 */
export type ZipSource = { size: number; read(start: number, length: number): Promise<Uint8Array> }

export const bytesSource = (data: Uint8Array): ZipSource => ({
  size: data.length,
  read: async (start, length) => data.subarray(start, start + length)
})

/** 한 파일이 이보다 크다고 적혀 있으면 풀지 않음(잘못 만든 zip이 메모리를 다 쓰지 않게) */
const MAX_ENTRY = 256 * 1024 * 1024

const fail = (why: string): never => {
  throw new Error(tr`백업 zip 파일을 읽지 못했습니다: ${why}`)
}

/** 중앙 디렉터리를 읽어 항목 목록을 줌. 파일 항목만(폴더 항목은 이름 검사 뒤 뺌) */
export async function zipEntries(src: ZipSource): Promise<ZipEntry[]> {
  const tailLen = Math.min(src.size, 22 + 0xffff)
  const tail = await src.read(src.size - tailLen, tailLen)
  let e = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
      e = i
      break
    }
  }
  if (e < 0) fail(tr`zip 파일이 아니거나 끝이 잘렸습니다.`)
  const ev = new DataView(tail.buffer, tail.byteOffset + e, 22)
  const count = ev.getUint16(10, true)
  const cdSize = ev.getUint32(12, true)
  const cdOffset = ev.getUint32(16, true)
  if (count === 0xffff || cdOffset === 0xffffffff) fail(tr`zip64는 읽지 않습니다.`)
  if (cdOffset + cdSize > src.size) fail(tr`중앙 디렉터리가 파일 밖을 가리킵니다.`)
  const cd = await src.read(cdOffset, cdSize)
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.length)
  const out: ZipEntry[] = []
  const seen = new Set<string>()
  let p = 0
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cv.getUint32(p, true) !== 0x02014b50) fail(tr`중앙 디렉터리가 깨졌습니다.`)
    const flags = cv.getUint16(p + 8, true)
    const method = cv.getUint16(p + 10, true)
    const nameLen = cv.getUint16(p + 28, true)
    const extraLen = cv.getUint16(p + 30, true)
    const commentLen = cv.getUint16(p + 32, true)
    let name = ''
    try {
      name = dec.decode(cd.subarray(p + 46, p + 46 + nameLen))
    } catch {
      fail(tr`UTF-8이 아닌 파일 이름이 있습니다.`)
    }
    const bad = badZipName(name)
    if (bad) fail(tr`폴더 밖을 가리키는 이름이 있어 열지 않았습니다(${bad}): ${name}`)
    if (flags & 1) fail(tr`암호가 걸린 항목은 읽지 않습니다: ${name}`)
    const entry = { name, method, crc: cv.getUint32(p + 16, true), packed: cv.getUint32(p + 20, true), size: cv.getUint32(p + 24, true), offset: cv.getUint32(p + 42, true) }
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    if (seen.has(name)) fail(tr`같은 이름이 두 번 있습니다: ${name}`)
    seen.add(name)
    if (method !== 0 && method !== 8) fail(tr`읽지 않는 압축 방식(${method})입니다: ${name}`)
    if (entry.size > MAX_ENTRY || entry.packed > src.size) fail(tr`너무 큰 항목입니다: ${name}`)
    out.push(entry)
  }
  return out
}

/** 항목 하나를 풀고 CRC를 맞춰 봄 */
export async function zipRead(src: ZipSource, entry: ZipEntry): Promise<Uint8Array> {
  const head = await src.read(entry.offset, 30)
  const hv = new DataView(head.buffer, head.byteOffset, head.length)
  if (head.length < 30 || hv.getUint32(0, true) !== 0x04034b50) fail(tr`항목 머리가 깨졌습니다: ${entry.name}`)
  const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
  if (start + entry.packed > src.size) fail(tr`항목이 파일 밖을 가리킵니다: ${entry.name}`)
  const body = await src.read(start, entry.packed)
  let data: Uint8Array = body
  if (entry.method === 8) {
    try {
      data = inflateRawSync(body, { maxOutputLength: Math.max(1, entry.size) })
    } catch {
      fail(tr`압축을 풀지 못했습니다: ${entry.name}`)
    }
  }
  if (data.length !== entry.size || crc32(data) !== entry.crc) fail(tr`내용이 깨졌습니다(CRC 다름): ${entry.name}`)
  return data
}

/** zip 전체를 이름 → 내용으로 */
export async function unzip(data: Uint8Array): Promise<Map<string, Uint8Array>> {
  const src = bytesSource(data)
  const out = new Map<string, Uint8Array>()
  for (const entry of await zipEntries(src)) out.set(entry.name, await zipRead(src, entry))
  return out
}
