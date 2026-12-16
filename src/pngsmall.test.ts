import { assert, test } from 'orca/testing'
import { deflateSync } from 'node:zlib'
import { crc32 } from './office/zip'
import { decodePng, encodePng, shrink, smallPng } from './pngsmall'

function chunk(type: string, body: number[] | Uint8Array) {
  const data = Uint8Array.from(body)
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}
function png(width: number, height: number, depth: number, type: number, rows: number[][], extra: Uint8Array[] = [], interlace = 0) {
  const head = [0, 0, 0, width, 0, 0, 0, height, depth, type, 0, 0, interlace]
  const raw = Uint8Array.from(rows.flatMap((row) => [0, ...row]))
  return Buffer.concat([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), ...extra, chunk('IDAT', deflateSync(raw)), chunk('IEND', [])])
}

test('PNG를 만들고 다시 풀면 같은 그림이다(거르개 포함)', () => {
  const pixels = new Uint8Array(5 * 3 * 4).map((_, i) => (i * 37) & 0xff)
  const back = decodePng(encodePng({ width: 5, height: 3, pixels }))
  assert.deepEqual(back && [back.width, back.height, [...back.pixels]], [5, 3, [...pixels]])
})

test('회색·RGB·16비트·팔레트를 RGBA로 푼다', () => {
  assert.deepEqual([...decodePng(png(2, 1, 8, 0, [[10, 20]]))!.pixels], [10, 10, 10, 255, 20, 20, 20, 255])
  assert.deepEqual([...decodePng(png(1, 1, 8, 2, [[1, 2, 3]]))!.pixels], [1, 2, 3, 255])
  assert.deepEqual([...decodePng(png(1, 1, 16, 6, [[1, 0, 2, 0, 3, 0, 4, 0]]))!.pixels], [1, 2, 3, 4])
  const palette = png(3, 1, 2, 3, [[0b00011000]], [chunk('PLTE', [9, 9, 9, 50, 60, 70, 1, 2, 3]), chunk('tRNS', [0])])
  assert.deepEqual([...decodePng(palette)!.pixels], [9, 9, 9, 0, 50, 60, 70, 255, 1, 2, 3, 255])
})

test('받지 않는 형식이나 깨진 파일은 null이다', () => {
  assert.equal(decodePng(new TextEncoder().encode('GIF89a')), null)
  assert.equal(decodePng(png(1, 1, 8, 2, [[1, 2, 3]], [], 1)), null)
  assert.equal(decodePng(png(1, 1, 4, 2, [[1]])), null)
  assert.equal(decodePng(png(1, 1, 8, 3, [[0]])), null)
  const cut = png(4, 4, 8, 6, [[1], [2]])
  assert.equal(decodePng(cut), null)
  assert.equal(smallPng(new Uint8Array(10), 7000), null)
})

test('가운데 정사각형을 잘라 줄이고, 한도 안의 base64로 만든다', () => {
  const wide = { width: 4, height: 2, pixels: new Uint8Array(32) }
  for (let x = 0; x < 4; x++) for (let y = 0; y < 2; y++) wide.pixels.set([x * 60, 0, 0, 255], (y * 4 + x) * 4)
  const small = shrink(wide, 1)
  assert.deepEqual([...small.pixels], [90, 0, 0, 255])
  const big = encodePng({ width: 300, height: 300, pixels: new Uint8Array(300 * 300 * 4).fill(255) })
  const text = smallPng(big, 7000)!
  const back = decodePng(Buffer.from(text, 'base64'))
  assert.deepEqual(back && [back.width, back.height], [56, 56])
  assert.equal(smallPng(big, 10), null)
})
