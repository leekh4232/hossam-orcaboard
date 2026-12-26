import { assert, test } from 'orca/testing'
import { badZipName, crc32, makeZip, unzip, zipEntries, bytesSource } from './zip'

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 중앙 디렉터리의 이름 하나를 같은 길이의 다른 이름으로 바꿔 「잘못 만든 zip」을 흉내 냄 */
function rename(zip: Uint8Array, from: string, to: string): Uint8Array {
  const a = enc.encode(from)
  const b = enc.encode(to)
  assert.equal(a.length, b.length)
  const out = zip.slice()
  for (let i = 0; i + a.length <= out.length; i++) if (a.every((x, j) => out[i + j] === x)) out.set(b, i)
  return out
}

test('zip: 만든 것을 다시 읽으면 같은 내용(압축·그대로 담기·빈 파일·이진)', async () => {
  const big = enc.encode('같은 줄\n'.repeat(2000))
  const bin = new Uint8Array(256).map((_, i) => i)
  const files: [string, Uint8Array][] = [['manifest.json', enc.encode('{}\n')], ['bots/a/big.md', big], ['bots/a/avatar.png', bin], ['empty.md', new Uint8Array(0)]]
  const zip = makeZip(files, Date.UTC(2026, 11, 16, 3, 0))
  assert.ok(zip.length < big.length, '되풀이가 많은 글은 압축됨')
  const back = await unzip(zip)
  assert.deepEqual([...back.keys()], files.map(([n]) => n))
  for (const [n, d] of files) assert.deepEqual([...back.get(n)!], [...d], n)
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926)
})

test('zip: 한글 이름은 UTF-8 표시(비트 11)를 켜고 그대로 읽힘', async () => {
  const zip = makeZip([['bots/개발팀장/SOUL.md', enc.encode('# 개발팀장\n')]], Date.UTC(2026, 11, 16))
  const entries = await zipEntries(bytesSource(zip))
  assert.deepEqual(entries.map((e) => e.name), ['bots/개발팀장/SOUL.md'])
  const view = new DataView(zip.buffer)
  assert.equal(view.getUint16(6, true) & 0x0800, 0x0800, '로컬 머리')
  const cd = view.getUint32(zip.length - 6, true)
  assert.equal(view.getUint16(cd + 8, true) & 0x0800, 0x0800, '중앙 디렉터리')
  assert.equal(dec.decode((await unzip(zip)).get('bots/개발팀장/SOUL.md')), '# 개발팀장\n')
})

test('zip: 폴더 밖을 가리키는 이름(.., 절대 경로, \\, 드라이브)은 열지 않음', async () => {
  assert.equal(badZipName('bots/a/SOUL.md'), null)
  for (const name of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', 'a//b', './a']) assert.ok(badZipName(name), name)
  const base = makeZip([['ab/c', enc.encode('x')], ['ok.md', enc.encode('y')]], 0)
  for (const evil of ['../c', '/b/c', 'C:/c', 'ab\\c']) {
    await assert.rejects(unzip(rename(base, 'ab/c', evil)), /폴더 밖을 가리키는 이름/)
  }
})

test('zip: 깨진 파일·zip이 아닌 파일·겹친 이름은 까닭을 적고 거부', async () => {
  await assert.rejects(unzip(enc.encode('그냥 글')), /zip 파일이 아니거나/)
  const zip = makeZip([['a.md', enc.encode('내용 내용 내용 내용')]], 0)
  const broken = zip.slice()
  broken[40] ^= 0xff
  await assert.rejects(unzip(broken), /읽지 못했습니다/)
  await assert.rejects(unzip(rename(makeZip([['a.md', enc.encode('1')], ['b.md', enc.encode('2')]], 0), 'b.md', 'a.md')), /같은 이름이 두 번/)
})

test('zip: 65,534개를 넘으면 일부만 담긴 zip을 만들지 않고 까닭을 알림', () => {
  const empty = new Uint8Array(0)
  const files = Array.from({ length: 65_535 }, (_, i): [string, Uint8Array] => [`f${i}`, empty])
  assert.throws(() => makeZip(files, 0), /65,535개라 백업을 만들지 않았습니다/)
})

test('zip: 실행 권한이 있던 파일은 풀어도 실행할 수 있게 적음', () => {
  const zip = makeZip([['a.md', enc.encode('글')], ['run.sh', enc.encode('#!/bin/sh')]], 0, new Set(['run.sh']))
  const view = new DataView(zip.buffer)
  let at = view.getUint32(zip.length - 6, true)
  const modes = [0, 1].map(() => {
    const mode = (view.getUint32(at + 38, true) >>> 16) & 0o777
    at += 46 + view.getUint16(at + 28, true)
    return mode
  })
  assert.deepEqual(modes, [0o644, 0o755])
})
