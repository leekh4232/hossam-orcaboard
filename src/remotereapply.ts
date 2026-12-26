// 다른 컴퓨터 봇에 「지침 다시 적용」(0.9.36).
// Orca CLI·플러그인 API에는 다른 컴퓨터의 플러그인을 부르거나 파일을 쓰는 길이 없다. 그래서 원격 그림·사용량과 같은 통로를 쓴다:
// 각 컴퓨터의 보드가 자기 플러그인 기록(orca.log)에 줄을 남기고, 다른 컴퓨터가 `orca plugin logs <자기 key> --environment <서버>`로 읽는다.
// 줄은 세 가지다.
// - 상태 줄: 받는 쪽이 자기 봇마다 역할·지침 구간 해시(또는 다시 쓰지 않는 까닭), 경고 기준 숫자, 받기 설정, 읽을 수 있는 컴퓨터를 남긴다.
//   보내는 쪽은 이것으로 왕복 없이 「바뀜/같음/제외」를 미리 보인다. SOUL.md 원문은 보내지 않는다
// - 요청 줄: 보내는 쪽이 받을 컴퓨터(그 컴퓨터가 상태 줄에 남긴 self), 대상 봇 id, 지침 문안(sections)을 남긴다. 길면 절 단위로 여러 줄에 나눈다
// - 결과 줄: 받는 쪽이 요청 번호마다 한 번 처리 결과를 남긴다
// 원격에서 온 값은 믿지 않는다. 형식·길이·글자를 검사하고 걸리면 그 줄을 버린다
import type { GuideRole, Outcome } from './office/protocol'
import type { GuideSection } from './office/profile'
import { findBlock, hashText, refreshNotice, soulBlock, type GuideNumbers } from './office/soul'

export const STATE_TAG = 'orcaboard-guide/1 '
export const ASK_TAG = 'orcaboard-reapply/1 '
export const DONE_TAG = 'orcaboard-reapply-done/1 '
/** Orca가 받는 한 줄 길이(8192자)보다 넉넉히 작게 */
export const MAX_LINE = 8000
/** 요청 하나를 나눠 싣는 최대 줄 수. 넘으면 보내지 않는다 */
export const MAX_PARTS = 8
/** 요청 하나가 맡을 수 있는 봇 수. 넘으면 요청을 나눈다 */
export const MAX_ASK_BOTS = 64
/** 받는 쪽이 이보다 오래된 요청은 처리하지 않고 「시간 초과」로 답한다 */
export const ASK_TTL_MS = 30 * 60_000
/** 보내는 쪽이 결과를 이만큼 기다려도 없으면 「시간 초과」로 보인다(받는 쪽 유효 시간 + 여유) */
export const ASK_WAIT_MS = ASK_TTL_MS + 5 * 60_000
/** 상태 줄이 바뀌지 않아도 이 간격마다 다시 남긴다 */
export const STATE_BEAT_MS = 30 * 60_000
/** 보내는 쪽: 남긴 지 이보다 오래된 상태 줄은 「오래됨」을 붙인다 */
export const STATE_STALE_MS = 45 * 60_000

export type StateBot = { id: string; name: string; role: GuideRole | null; hash: string | null; skip: string | null }
export type GuideState = {
  at: number
  /** 이 설치를 가리키는 번호(플러그인 저장소에 한 번 만들어 둠). 요청의 받을 곳 */
  self: string
  receive: boolean
  numbers: Pick<GuideNumbers, 'warn5h' | 'warnWeekly' | 'workerLimit'>
  bots: StateBot[]
  /** 기록을 읽을 수 있는 컴퓨터의 self. 보내는 쪽이 자기가 여기 없으면 「한쪽 연결」로 본다 */
  reads: string[]
}
export type AskHead = { id: string; at: number; from: string; to: string; bots: string[] }
type AskPart = AskHead & { sha: string; part: number; parts: number; sections: GuideSection[] }
export type Ask = AskHead & { sections: GuideSection[] | null }
export type DoneState = 'done' | 'off' | 'expired' | 'older' | 'invalid'
export type Done = { id: string; at: number; from: string; state: DoneState; outcomes: Outcome[] }

export const SELF = /^[0-9a-f]{16}$/
export const ID = /^[A-Za-z0-9_-]{1,64}$/
const ASK_ID = /^r-[0-9a-z-]{1,40}$/
export const HASH = /^[0-9a-f]{16}$/
const ROLES: readonly GuideRole[] = ['총괄 팀장', '팀원']
const DONE_STATES: readonly DoneState[] = ['done', 'off', 'expired', 'older', 'invalid']
/** 제어 문자. 받은 글은 화면과 SOUL.md에 들어가므로 막는다 */
export const CONTROL = /[\u0000-\u001f\u007f]/

export const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
export const int = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max
export const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !CONTROL.test(value)
export const time = (value: unknown): value is number => int(value, 0, Number.MAX_SAFE_INTEGER)
/** 남길 글을 한 줄로: 제어 문자는 빈칸, 길면 줄임, 비면 「-」 */
export const clip = (value: string, max: number) => {
  const one = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || '-'
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** 줄에서 태그 뒤 JSON 객체를 꺼낸다. 아니면 null */
export function body(line: unknown, tag: string): Record<string, unknown> | null {
  if (typeof line !== 'string' || !line.startsWith(tag) || line.length > 8192) return null
  try {
    const value: unknown = JSON.parse(line.slice(tag.length))
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

/** 사무실 지침 구간 표시와 겹치면 SOUL.md의 구간을 깰 수 있어 막는다 */
const safeLine = (value: unknown, max: number): value is string => text(value, max) && !value.includes('<!--') && !value.includes('-->')

function sectionOf(value: unknown): GuideSection | null {
  if (!isObject(value)) return null
  const { title, chief, member } = value
  if (!safeLine(title, 200)) return null
  const lines = (list: unknown) => (Array.isArray(list) && list.length <= 100 && list.every((line) => safeLine(line, 2000)) ? (list as string[]) : null)
  const c = lines(chief)
  const m = lines(member)
  return c && m ? { title, chief: c, member: m } : null
}

/** 받은 지침 문안. 하나라도 틀리면 전체를 버린다 */
export function sectionsOf(value: unknown): GuideSection[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 60) return null
  const out = value.map(sectionOf)
  return out.every((s): s is GuideSection => s !== null) ? out : null
}

const sendable = (sections: GuideSection[]): GuideSection[] => sections.map(({ title, chief, member }) => ({ title, chief, member }))

/** 문안 전체의 해시. 나눠 받은 줄을 모은 뒤 같은지 본다 */
export const sectionsHash = (sections: GuideSection[]) => hashText(JSON.stringify(sendable(sections)))

// ── 상태 줄 ─────────────────────────────────────────────────

const MAX_STATE_PARTS = 8
const MAX_LINE_BOTS = 64
/** 나눈 줄의 태그. 옛 판이 조각을 전체 상태로 읽지 않게 다른 번호를 쓴다 */
const partTag = (tag: string) => tag.replace('/1 ', '/2 ')

type AnyState = { at: number; self: string; bots: unknown[] }

/** 상태를 줄로 적는다. 봇이 한 줄에 들지 않으면 여러 줄로 나눈다. MAX_STATE_PARTS를 넘으면 null */
export function stateLines(tag: string, state: AnyState): string[] | null {
  const lineOf = (bots: unknown[], part: number, parts: number) =>
    parts === 1 ? tag + JSON.stringify({ ...state, bots }) : partTag(tag) + JSON.stringify({ ...state, bots, part, parts })
  const groups: unknown[][] = [[]]
  for (const bot of state.bots) {
    const next = [...groups.at(-1)!, bot]
    // 줄 수는 아직 모르므로 나눈 줄의 가장 긴 모양으로 잰다
    if (next.length <= MAX_LINE_BOTS && lineOf(next, MAX_STATE_PARTS, MAX_STATE_PARTS).length <= MAX_LINE) groups[groups.length - 1] = next
    else groups.push([bot])
  }
  const lines = groups.map((bots, i) => lineOf(bots, i + 1, groups.length))
  return groups.length <= MAX_STATE_PARTS && lines.every((line) => line.length <= MAX_LINE) ? lines : null
}

/** 기록에서 가장 새 상태. 나눈 줄은 조각이 다 모인 것만 쓴다 */
export function newestState<T extends AnyState>(lines: string[], tag: string, read: (value: Record<string, unknown>) => T | null): T | null {
  let found: T | null = null
  const partsOf = new Map<string, Map<number, T>>()
  for (const line of lines) {
    const whole = body(line, tag)
    const piece = whole ? null : body(line, partTag(tag))
    let state = whole || piece ? read((whole ?? piece)!) : null
    if (state && piece) {
      const { part, parts } = piece
      if (!int(parts, 2, MAX_STATE_PARTS) || !int(part, 1, parts)) continue
      const key = `${state.self} ${state.at} ${parts}`
      const got = partsOf.get(key) ?? new Map<number, T>()
      partsOf.set(key, got.set(part, state))
      state = got.size === parts ? { ...state, bots: [...got].sort(([a], [b]) => a - b).flatMap(([, one]) => one.bots) } : null
    }
    if (state && (!found || state.at >= found.at)) found = state
  }
  return found
}

/** 지금 구간의 해시. 옛 안내·옛 표시와 줄바꿈 차이는 같은 것으로 본다(applyBlock의 same 판단과 같게) */
export function blockHash(soul: string): string | null {
  const found = findBlock(soul)
  return found ? hashText(refreshNotice(soul.slice(found.start, found.end)).replace(/\r\n/g, '\n')) : null
}

/** 보내는 쪽: 그 컴퓨터의 숫자와 이 컴퓨터의 문안으로 만들 구간의 해시 */
export const expectedHash = (role: GuideRole, numbers: GuideState['numbers'], sections: GuideSection[]) => hashText(soulBlock(role, { ...numbers, sections }))

/** 상태 줄. 길면 까닭 글을 줄이고, 그래도 넘으면 여러 줄로 나눈다 */
export function guideStateLines(state: GuideState): string[] | null {
  let lines: string[] | null = null
  for (const max of [300, 120, 40]) {
    const bots = state.bots.map((b) => ({ ...b, name: clip(b.name, 80), skip: b.skip === null ? null : clip(b.skip, max) }))
    lines = stateLines(STATE_TAG, { ...state, bots })
    if (lines?.length === 1) break
  }
  return lines
}

function stateBotOf(value: unknown): StateBot | null {
  if (!isObject(value)) return null
  const { id, name, role, hash, skip } = value
  if (typeof id !== 'string' || !ID.test(id) || !text(name, 80)) return null
  if (role !== null && !ROLES.includes(role as GuideRole)) return null
  if (hash !== null && (typeof hash !== 'string' || !HASH.test(hash))) return null
  if (skip !== null && !text(skip, 300)) return null
  // 다시 쓸 수 있는 봇은 역할과 해시가 있고, 아니면 까닭이 있다
  if (skip === null && (role === null || hash === null)) return null
  return { id, name, role: role as GuideRole | null, hash: hash as string | null, skip: skip as string | null }
}

function stateOf(v: Record<string, unknown>): GuideState | null {
  const { at, self, receive, numbers, bots, reads } = v
  if (!time(at) || typeof self !== 'string' || !SELF.test(self) || typeof receive !== 'boolean') return null
  if (!isObject(numbers) || !int(numbers.warn5h, 1, 100) || !int(numbers.warnWeekly, 1, 100) || !int(numbers.workerLimit, 0, 32)) return null
  if (!Array.isArray(bots) || bots.length > MAX_LINE_BOTS || !Array.isArray(reads) || reads.length > 16) return null
  if (!reads.every((r) => typeof r === 'string' && SELF.test(r))) return null
  const parsed = bots.map(stateBotOf)
  if (parsed.some((b) => b === null)) return null
  return {
    at,
    self,
    receive,
    numbers: { warn5h: numbers.warn5h as number, warnWeekly: numbers.warnWeekly as number, workerLimit: numbers.workerLimit as number },
    bots: parsed as StateBot[],
    reads: reads as string[]
  }
}

/** 기록에서 가장 새 상태 줄 */
export const latestState = (lines: string[]): GuideState | null => newestState(lines, STATE_TAG, stateOf)

// ── 요청 줄 ─────────────────────────────────────────────────

/** 요청 줄들. 절 단위로 나눠 한 줄이 MAX_LINE을 넘지 않게 하고, MAX_PARTS를 넘거나 한 절이 한 줄에 들지 않으면 null */
export function askLines(head: AskHead, sections: GuideSection[]): string[] | null {
  const all = sendable(sections)
  const sha = sectionsHash(all)
  const lineOf = (part: number, parts: number, list: GuideSection[]) => ASK_TAG + JSON.stringify({ ...head, sha, part, parts, sections: list })
  const groups: GuideSection[][] = []
  for (const s of all) {
    const last = groups.at(-1)
    // 줄 수는 아직 모르므로 가장 긴 번호(MAX_PARTS)로 길이를 잰다
    if (last && lineOf(MAX_PARTS, MAX_PARTS, [...last, s]).length <= MAX_LINE) last.push(s)
    else if (lineOf(MAX_PARTS, MAX_PARTS, [s]).length <= MAX_LINE) groups.push([s])
    else return null
  }
  if (groups.length === 0 || groups.length > MAX_PARTS) return null
  return groups.map((list, i) => lineOf(i + 1, groups.length, list))
}

function askPartOf(line: unknown): AskPart | null {
  const v = body(line, ASK_TAG)
  if (!v) return null
  const { id, at, from, to, bots, sha, part, parts, sections } = v
  if (typeof id !== 'string' || !ASK_ID.test(id) || !time(at)) return null
  if (typeof from !== 'string' || !SELF.test(from) || typeof to !== 'string' || !SELF.test(to)) return null
  if (!Array.isArray(bots) || bots.length === 0 || bots.length > MAX_ASK_BOTS || !bots.every((b) => typeof b === 'string' && ID.test(b))) return null
  if (typeof sha !== 'string' || !HASH.test(sha) || !int(parts, 1, MAX_PARTS) || !int(part, 1, parts as number)) return null
  if (!Array.isArray(sections) || sections.length === 0) return null
  return { id, at, from, to, bots: bots as string[], sha, part: part as number, parts: parts as number, sections: sections as GuideSection[] }
}

/**
 * 기록에서 이 컴퓨터(self)로 온 요청을 모은다. 조각이 다 모인 것만 돌려주고, 모았는데 해시·문안이 틀리면 sections가 null.
 * 같은 번호에 머리(at·from·bots·sha·parts)가 다른 조각이 섞이면 그 요청도 틀린 것으로 본다
 */
export function asksFor(lines: string[], self: string): Ask[] {
  const byId = new Map<string, AskPart[]>()
  for (const line of lines) {
    const part = askPartOf(line)
    if (part && part.to === self) byId.set(part.id, [...(byId.get(part.id) ?? []), part])
  }
  const out: Ask[] = []
  for (const [id, parts] of byId) {
    const first = parts[0]
    const head: AskHead = { id, at: first.at, from: first.from, to: first.to, bots: first.bots }
    const key = (p: AskPart) => JSON.stringify([p.at, p.from, p.bots, p.sha, p.parts])
    const unique = new Map(parts.map((p) => [p.part, p]))
    const consistent = parts.every((p) => key(p) === key(first))
    // 아직 오지 않은 조각이 있으면 다음에 다시 본다
    if (consistent && unique.size < first.parts) continue
    const joined = consistent ? sectionsOf([...unique.values()].sort((a, b) => a.part - b.part).flatMap((p) => p.sections)) : null
    out.push({ ...head, sections: joined && sectionsHash(joined) === first.sha ? joined : null })
  }
  return out
}

// ── 결과 줄 ─────────────────────────────────────────────────

/** 결과 줄. 길면 봇마다 글을 줄인다 */
export function doneLine(done: Done): string {
  for (const max of [300, 120, 40]) {
    const outcomes = done.outcomes.slice(0, 64).map(({ name, ok, message }) => ({ name: clip(name, 120), ok, message: clip(message, max) }))
    const line = DONE_TAG + JSON.stringify({ ...done, outcomes })
    if (line.length <= MAX_LINE) return line
  }
  return DONE_TAG + JSON.stringify({ ...done, outcomes: [] })
}

export function parseDone(line: unknown): Done | null {
  const v = body(line, DONE_TAG)
  if (!v) return null
  const { id, at, from, state, outcomes } = v
  if (typeof id !== 'string' || !ASK_ID.test(id) || !time(at) || typeof from !== 'string' || !SELF.test(from)) return null
  if (!DONE_STATES.includes(state as DoneState) || !Array.isArray(outcomes) || outcomes.length > 64) return null
  const parsed = outcomes.map((o) => (isObject(o) && text(o.name, 120) && typeof o.ok === 'boolean' && text(o.message, 300) ? { name: o.name, ok: o.ok, message: o.message } : null))
  if (parsed.some((o) => o === null)) return null
  return { id, at, from, state: state as DoneState, outcomes: parsed as Outcome[] }
}
