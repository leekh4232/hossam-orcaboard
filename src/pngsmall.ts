// 올린 사진(avatar.png)을 작은 PNG로 줄인다(0.9.1). 다른 컴퓨터에 기록 한 줄(최대 8192자)로 보내려고 쓴다.
// 그림 라이브러리를 묶어 보내지 않으므로 node:zlib만으로 PNG를 풀고 다시 만든다.
// 받는 것: 겹침 없는(interlace 0) PNG, 비트 깊이 8·16(회색·RGB·회색+알파·RGBA)과 팔레트(1·2·4·8). 그 밖이면 null
import { deflateSync, inflateSync } from 'node:zlib'
import { crc32 } from './office/zip'

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** 풀었을 때 메모리를 지나치게 쓰지 않게 막는 크기 */
const MAX_SIDE = 4096
const MAX_FILE = 8 * 1024 * 1024

type Rgba = { width: number; height: number; pixels: Uint8Array }

const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0

/** PNG를 RGBA 8비트로 푼다. 받지 않는 형식이거나 깨졌으면 null */
export function decodePng(file: Uint8Array): Rgba | null {
  try {
    if (file.length > MAX_FILE || !SIGNATURE.every((byte, at) => file[at] === byte)) return null
    let at = 8
    let head: { width: number; height: number; depth: number; type: number; interlace: number } | null = null
    let palette: Uint8Array | null = null
    let alpha: Uint8Array | null = null
    const data: Uint8Array[] = []
    while (at + 12 <= file.length) {
      const length = u32(file, at)
      const type = String.fromCharCode(...file.subarray(at + 4, at + 8))
      const body = file.subarray(at + 8, at + 8 + length)
      if (body.length !== length) return null
      if (type === 'IHDR') head = { width: u32(body, 0), height: u32(body, 4), depth: body[8], type: body[9], interlace: body[12] }
      else if (type === 'PLTE') palette = body
      else if (type === 'tRNS') alpha = body
      else if (type === 'IDAT') data.push(body)
      else if (type === 'IEND') break
      at += 12 + length
    }
    if (!head || head.interlace !== 0 || head.width < 1 || head.height < 1 || head.width > MAX_SIDE || head.height > MAX_SIDE) return null
    const { width, height, depth, type } = head
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type]
    if (!channels) return null
    if (type === 3 ? ![1, 2, 4, 8].includes(depth) || !palette : ![8, 16].includes(depth)) return null
    const bits = channels * depth
    const stride = Math.ceil((width * bits) / 8)
    const bpp = Math.max(1, bits >> 3)
    const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (stride + 1) * height + 1024 })
    if (raw.length < (stride + 1) * height) return null
    const rows = new Uint8Array(stride * height)
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)]
      const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
      const out = rows.subarray(y * stride, (y + 1) * stride)
      const up = y > 0 ? rows.subarray((y - 1) * stride, y * stride) : null
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? out[x - bpp] : 0
        const b = up ? up[x] : 0
        const c = up && x >= bpp ? up[x - bpp] : 0
        let value = src[x]
        if (filter === 1) value += a
        else if (filter === 2) value += b
        else if (filter === 3) value += (a + b) >> 1
        else if (filter === 4) {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        } else if (filter !== 0) return null
        out[x] = value & 0xff
      }
    }
    const pixels = new Uint8Array(width * height * 4)
    const step = depth === 16 ? 2 : 1
    for (let y = 0; y < height; y++) {
      const row = rows.subarray(y * stride, (y + 1) * stride)
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4
        if (type === 3) {
          const per = 8 / depth
          const index = (row[Math.floor(x / per)] >> ((per - 1 - (x % per)) * depth)) & ((1 << depth) - 1)
          if (!palette || index * 3 + 2 >= palette.length) return null
          pixels.set([palette[index * 3], palette[index * 3 + 1], palette[index * 3 + 2], alpha && index < alpha.length ? alpha[index] : 255], o)
          continue
        }
        // 16비트는 위 바이트만 쓴다
        const s = (k: number) => row[(x * channels + k) * step]
        if (type === 0) pixels.set([s(0), s(0), s(0), 255], o)
        else if (type === 4) pixels.set([s(0), s(0), s(0), s(1)], o)
        else if (type === 2) pixels.set([s(0), s(1), s(2), 255], o)
        else pixels.set([s(0), s(1), s(2), s(3)], o)
      }
    }
    return { width, height, pixels }
  } catch {
    return null
  }
}

/** 가운데 정사각형을 잘라 side×side로 줄인다(칸 평균, 투명한 곳의 색은 덜 셈) */
export function shrink(image: Rgba, side: number): Rgba {
  const crop = Math.min(image.width, image.height)
  const left = (image.width - crop) / 2
  const top = (image.height - crop) / 2
  const pixels = new Uint8Array(side * side * 4)
  for (let y = 0; y < side; y++) {
    const y0 = Math.floor(top + (y * crop) / side)
    const y1 = Math.max(y0 + 1, Math.floor(top + ((y + 1) * crop) / side))
    for (let x = 0; x < side; x++) {
      const x0 = Math.floor(left + (x * crop) / side)
      const x1 = Math.max(x0 + 1, Math.floor(left + ((x + 1) * crop) / side))
      let r = 0, g = 0, b = 0, a = 0, n = 0
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * image.width + xx) * 4
          const w = image.pixels[o + 3]
          r += image.pixels[o] * w
          g += image.pixels[o + 1] * w
          b += image.pixels[o + 2] * w
          a += w
          n++
        }
      }
      const o = (y * side + x) * 4
      if (a > 0) pixels.set([Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round(a / n)], o)
    }
  }
  return { width: side, height: side, pixels }
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(body, 8)
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)))
  return out
}

/** RGBA 8비트 PNG로 만든다. 줄마다 거르개 5가지 중 차이가 가장 작은 것을 고른다 */
export function encodePng({ width, height, pixels }: Rgba): Uint8Array {
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  const trial = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride)
    const up = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null
    let bestSum = Infinity
    for (let filter = 0; filter < 5; filter++) {
      let sum = 0
      for (let x = 0; x < stride; x++) {
        const a = x >= 4 ? row[x - 4] : 0
        const b = up ? up[x] : 0
        const c = up && x >= 4 ? up[x - 4] : 0
        let pred = 0
        if (filter === 1) pred = a
        else if (filter === 2) pred = b
        else if (filter === 3) pred = (a + b) >> 1
        else if (filter === 4) {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        }
        const value = (row[x] - pred) & 0xff
        trial[x] = value
        sum += value < 128 ? value : 256 - value
      }
      if (sum < bestSum) {
        bestSum = sum
        raw[y * (stride + 1)] = filter
        raw.set(trial, y * (stride + 1) + 1)
      }
    }
  }
  const head = new Uint8Array(13)
  const view = new DataView(head.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  head.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Uint8Array.from(SIGNATURE), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', new Uint8Array(0))])
}

/** 사진을 base64 길이가 limit 이하가 될 때까지 줄여 본다. 안 되면 null */
export function smallPng(file: Uint8Array, limit: number, sides = [56, 48, 40, 32]): string | null {
  const image = decodePng(file)
  if (!image) return null
  for (const side of sides) {
    const text = Buffer.from(encodePng(shrink(image, Math.min(side, image.width, image.height)))).toString('base64')
    if (text.length <= limit) return text
  }
  return null
}
