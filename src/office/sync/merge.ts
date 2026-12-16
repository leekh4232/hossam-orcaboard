// 0.9.0 동기화의 합치기 규칙. 파일을 읽거나 쓰지 않는 순수 함수만 둔다.
// 맞춘 때(base)·이쪽(mine)·저쪽(theirs) 셋을 견준다. 겹치는 곳을 양쪽이 다르게 고쳤으면 고르지 않고 충돌로 돌려준다.
import { isSecretLine, normalizeEol } from '../backup'
import { diffLines } from '../soul'

export type Merged = { ok: true; text: string } | { ok: false }

/** base의 줄 번호 → other의 줄 번호(최장 공통 부분열) */
function matchLines(base: string[], other: string[]): Map<number, number> {
  const n = base.length
  const m = other.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i][j] = base[i] === other[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  }
  const out = new Map<number, number>()
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (base[i] === other[j]) {
      out.set(i, j)
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++
    else j++
  }
  return out
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** 줄 단위 세 방향 합치기(diff3). 양쪽이 같은 곳을 다르게 고쳤으면 ok:false */
export function merge3(base: string, mine: string, theirs: string): Merged {
  const o = normalizeEol(base).split('\n')
  const a = normalizeEol(mine).split('\n')
  const b = normalizeEol(theirs).split('\n')
  const ma = matchLines(o, a)
  const mb = matchLines(o, b)
  const out: string[] = []
  let io = 0
  let ia = 0
  let ib = 0
  while (io < o.length || ia < a.length || ib < b.length) {
    if (io < o.length && ma.get(io) === ia && mb.get(io) === ib) {
      out.push(o[io])
      io++
      ia++
      ib++
      continue
    }
    // 다음으로 셋이 함께 맞는 base 줄을 찾음
    let j = io
    while (j < o.length && !(ma.has(j) && mb.has(j) && (ma.get(j) as number) >= ia && (mb.get(j) as number) >= ib)) j++
    const oc = o.slice(io, j)
    const ac = a.slice(ia, j < o.length ? ma.get(j) : a.length)
    const bc = b.slice(ib, j < o.length ? mb.get(j) : b.length)
    if (same(ac, oc)) out.push(...bc)
    else if (same(bc, oc) || same(ac, bc)) out.push(...ac)
    else return { ok: false }
    io = j
    ia += ac.length
    ib += bc.length
  }
  return { ok: true, text: out.join('\n') }
}

/** 맞추는 데 쓰는 MEMORY.md 줄: 앞뒤 공백을 뺀, 비지 않은 줄 */
export function memoryLines(text: string): string[] {
  return normalizeEol(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
}

export type MemoryMerge = {
  /** 이쪽 끝에 더할 줄 */
  add: string[]
  /** 이쪽에서 뺄 줄(Orca의 bot memory forget으로) */
  remove: string[]
}

/**
 * MEMORY.md 줄 단위 합치기. 저쪽이 더한 줄은 더하고, 맞춘 때 있던 줄을 저쪽이 지웠으면 이쪽에서도 뺀다.
 * 이쪽이 더하거나 지운 것은 그대로 둔다(다음에 이쪽 것을 올림). 제목 줄(#)은 빼지 않는다
 */
export function mergeMemory(base: string, mine: string, theirs: string): MemoryMerge {
  const b = new Set(memoryLines(base))
  const m = memoryLines(mine)
  const mineSet = new Set(m)
  const t = memoryLines(theirs)
  const theirSet = new Set(t)
  const add = [...new Set(t.filter((l) => !b.has(l) && !mineSet.has(l)))]
  const remove = [...new Set(m.filter((l) => b.has(l) && !theirSet.has(l) && !l.startsWith('#')))]
  return { add, remove }
}

/** 처음 맞출 때의 합치기: 양쪽 줄을 모두 남김(순서는 이쪽을 따르고 저쪽에만 있는 줄을 제자리에 끼움) */
export function unionText(mine: string, theirs: string): string {
  const lines = diffLines(normalizeEol(mine), normalizeEol(theirs))
  return lines.map((l) => l.text).join('\n')
}

// ── 「이 컴퓨터만」 줄과 비밀값 줄 ──────────────────────────────

/** 숨긴 줄 하나와, 원래 글에서 그 줄 바로 앞 줄(숨긴 줄일 수도 있음, 맨 위면 null) */
export type Hidden = { line: string; after: string | null }

/**
 * 올리지 않을 줄을 뺌. 「이 컴퓨터만」으로 고른 줄(앞뒤 공백 무시)과 비밀값처럼 보이는 줄.
 * 뺀 줄은 바로 앞 줄을 기억해 두었다가 합친 뒤 제자리에 다시 넣는다
 */
export function hideLines(text: string, localOnly: string[]): { shown: string; hidden: Hidden[]; secrets: number } {
  const only = new Set(localOnly.map((l) => l.trim()).filter((l) => l !== ''))
  const shown: string[] = []
  const hidden: Hidden[] = []
  let secrets = 0
  let prev: string | null = null
  for (const line of normalizeEol(text).split('\n')) {
    const secret = isSecretLine(line)
    if (secret || only.has(line.trim())) {
      if (secret) secrets++
      hidden.push({ line, after: prev })
    } else shown.push(line)
    prev = line
  }
  return { shown: shown.join('\n'), hidden, secrets }
}

/** hideLines로 뺀 줄을 합친 글에 다시 넣음. 앞 줄을 못 찾으면 끝(마지막 빈 줄 앞)에 둠 */
export function restoreHidden(text: string, hidden: Hidden[]): string {
  if (hidden.length === 0) return text
  const lines = normalizeEol(text).split('\n')
  let cursor = 0
  for (const h of hidden) {
    let at: number
    if (h.after === null) at = cursor
    else {
      const found = lines.indexOf(h.after, Math.max(0, cursor - 1))
      const any = found >= 0 ? found : lines.indexOf(h.after)
      at = any >= 0 ? any + 1 : lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
    }
    lines.splice(at, 0, h.line)
    cursor = at + 1
  }
  return lines.join('\n')
}
