// 0.9.40 다른 컴퓨터 봇의 조직 설정(역할·하는 일·SOUL.md 구간 밖 글·모델·강도) 보기와 바꾸기.
// 「지침 다시 적용」(src/remotereapply.ts)과 같은 통로, 곧 자기 플러그인 기록의 줄로 주고받는다. 줄은 세 가지다.
// - 상태 줄: 봇마다 역할, 모델·강도, SOUL.md 해시. SOUL.md 원문은 넣지 않는다
// - 요청 줄: 봇 하나를 바꾸거나(set) SOUL.md 원문을 달라고(read) 한다
// - 결과 줄: 요청 번호마다 한 번. read의 결과에만 SOUL.md 원문이 들어간다
// 요청과 결과는 길 수 있어 JSON 글을 조각으로 나눠 싣는다. 받은 값은 믿지 않고 형식·길이·글자를 검사하며 걸리면 버린다
import type { Outcome, SoulRole } from './office/protocol'
import { hashText } from './office/soul'
import { body, clip, CONTROL, HASH, ID, int, isObject, MAX_LINE, SELF, text, time } from './remotereapply'

export const ORG_STATE_TAG = 'orcaboard-org/1 '
export const ORG_ASK_TAG = 'orcaboard-org-ask/1 '
export const ORG_DONE_TAG = 'orcaboard-org-done/1 '
/** 한 조각에 싣는 JSON 글자 수. 줄에 넣을 때 따옴표·역슬래시가 두 배가 되어도 MAX_LINE 안에 든다 */
const SLICE = 3500
const MAX_PARTS = 16
const SOUL_MAX = 40_000
const PURPOSE_MAX = 2000

/** role이 null이면 사무실 지침 구간이 없는 봇(「그 밖」) */
export type OrgBot = { id: string; role: SoulRole | 'broken' | null; hash: string; model: string | null; effort: string | null }
/** guides는 그 컴퓨터에 지침 문안 파일(guides.json)이 있는지 */
export type OrgState = { at: number; self: string; receive: boolean; guides: boolean; bots: OrgBot[]; reads: string[] }

/** 바꿀 값. null은 그대로 둠. 총괄 팀장은 이 길로 지정할 수 없어 값에 없다 */
export type OrgSet = { role: '팀원' | 'none' | null; purpose: string | null; soul: string | null; model: string | null; effort: string | null }
/** 바꾸라고 한 쪽이 본 값. 지금 값과 다르면 쓰지 않는다 */
export type OrgBase = Pick<OrgBot, 'hash' | 'model' | 'effort'>
export type OrgAskBody = { kind: 'read'; bot: string } | { kind: 'set'; bot: string; base: OrgBase; set: OrgSet }
export type OrgDoneState = 'done' | 'off' | 'expired' | 'invalid'
export type OrgDoneBody = { state: OrgDoneState; outcomes: Outcome[]; soul: string | null }

type Head = { id: string; at: number; from: string; to: string }
/** value가 null이면 조각의 해시나 JSON이 틀린 것 */
export type Packet = Head & { value: unknown }

const PACKET_ID = /^o-[0-9a-f]{16}$/
const MODEL = /^[A-Za-z0-9][\w.:/[\]-]{0,99}$/
const ROLES: readonly unknown[] = ['총괄 팀장', '비서실장', '팀장', '팀원', 'broken', null]
const DONE_STATES: readonly unknown[] = ['done', 'off', 'expired', 'invalid']

const modelOk = (value: unknown): value is string | null => value === null || (typeof value === 'string' && MODEL.test(value))
/** SOUL.md 글. 줄바꿈과 탭 말고 제어 문자는 막는다 */
const soulOk = (value: unknown): value is string => typeof value === 'string' && value.length <= SOUL_MAX && !CONTROL.test(value.replace(/[\n\r\t]/g, ''))

/** 바꿀 값의 형식. 틀리면 까닭을 던진다. 명령과 다른 컴퓨터에서 온 값이 함께 쓴다 */
export function orgSetOf(value: unknown): OrgSet {
  if (!isObject(value)) throw new Error('바꿀 값을 알 수 없습니다.')
  const { role = null, purpose = null, soul = null, model = null, effort = null } = value
  if (role !== null && role !== '팀원' && role !== 'none') throw new Error('역할은 「팀원」이나 「없음」(지침 빼기)만 고를 수 있습니다. 총괄 팀장은 주인이 그 컴퓨터의 조직 탭에서 정합니다.')
  if (purpose !== null && (!text(purpose, PURPOSE_MAX) || /<!--|-->/.test(purpose) || /^\s*(#|$)/.test(purpose))) throw new Error(`하는 일은 제목 표시(#)나 주석이 없는 한 문단 ${PURPOSE_MAX}자까지입니다.`)
  if (soul !== null && !soulOk(soul)) throw new Error(`SOUL.md 글은 제어 문자 없이 ${SOUL_MAX.toLocaleString('ko-KR')}자까지입니다.`)
  if (!modelOk(model) || !modelOk(effort)) throw new Error('모델이나 강도의 형식이 올바르지 않습니다.')
  if ([role, purpose, soul, model, effort].every((one) => one === null)) throw new Error('바꿀 값이 없습니다.')
  return { role, purpose, soul, model, effort }
}

export function parseAskBody(value: unknown): OrgAskBody | null {
  if (!isObject(value)) return null
  const { kind, bot, base, set } = value
  if (typeof bot !== 'string' || !ID.test(bot)) return null
  if (kind === 'read') return { kind, bot }
  if (kind !== 'set' || !isObject(base) || typeof base.hash !== 'string' || !HASH.test(base.hash) || !modelOk(base.model) || !modelOk(base.effort)) return null
  try {
    return { kind, bot, base: { hash: base.hash, model: base.model, effort: base.effort }, set: orgSetOf(set) }
  } catch {
    return null
  }
}

export function parseDoneBody(value: unknown): OrgDoneBody | null {
  if (!isObject(value)) return null
  const { state, outcomes: list, soul } = value
  if (!DONE_STATES.includes(state) || !Array.isArray(list) || list.length > 16 || (soul !== null && !soulOk(soul))) return null
  const outcomes = list.map((o) => (isObject(o) && text(o.name, 120) && typeof o.ok === 'boolean' && text(o.message, 500) ? { name: o.name, ok: o.ok, message: o.message } : null))
  if (outcomes.some((o) => o === null)) return null
  return { state: state as OrgDoneState, outcomes: outcomes as Outcome[], soul }
}

/** 결과 글을 한 줄에 맞게 다듬는다(parseDoneBody가 받는 모양) */
export const doneBody = (state: OrgDoneState, outcomes: Outcome[] = [], soul: string | null = null): OrgDoneBody => ({
  state,
  outcomes: outcomes.slice(0, 16).map(({ name, ok, message }) => ({ name: clip(name, 120), ok, message: clip(message, 500) })),
  soul
})

// ── 상태 줄 ─────────────────────────────────────────────────

/** 상태 줄. 한 줄을 넘으면 null(남기지 않음) */
export function orgStateLine(state: OrgState): string | null {
  const line = ORG_STATE_TAG + JSON.stringify(state)
  return line.length <= MAX_LINE ? line : null
}

function orgBotOf(value: unknown): OrgBot | null {
  if (!isObject(value)) return null
  const { id, role, hash, model, effort } = value
  if (typeof id !== 'string' || !ID.test(id) || !ROLES.includes(role) || typeof hash !== 'string' || !HASH.test(hash)) return null
  return modelOk(model) && modelOk(effort) ? { id, role: role as OrgBot['role'], hash, model, effort } : null
}

function parseOrgState(line: string): OrgState | null {
  const v = body(line, ORG_STATE_TAG)
  if (!v) return null
  const { at, self, receive, guides, bots, reads } = v
  if (!time(at) || typeof self !== 'string' || !SELF.test(self) || typeof receive !== 'boolean' || typeof guides !== 'boolean') return null
  if (!Array.isArray(bots) || bots.length > 64 || !Array.isArray(reads) || reads.length > 16) return null
  if (!reads.every((r) => typeof r === 'string' && SELF.test(r))) return null
  const parsed = bots.map(orgBotOf)
  return parsed.some((b) => b === null) ? null : { at, self, receive, guides, bots: parsed as OrgBot[], reads: reads as string[] }
}

/** 기록에서 가장 새 상태 줄 */
export function latestOrgState(lines: string[]): OrgState | null {
  let found: OrgState | null = null
  for (const line of lines) {
    const state = parseOrgState(line)
    if (state && (!found || state.at >= found.at)) found = state
  }
  return found
}

// ── 요청·결과 줄 ─────────────────────────────────────────────

/** 값을 조각낸 줄들. MAX_PARTS를 넘으면 null */
export function packLines(tag: string, head: Head, value: OrgAskBody | OrgDoneBody): string[] | null {
  const json = JSON.stringify(value)
  const parts = Math.ceil(json.length / SLICE)
  if (parts > MAX_PARTS) return null
  const sha = hashText(json)
  return Array.from({ length: parts }, (_, i) => tag + JSON.stringify({ ...head, sha, part: i + 1, parts, data: json.slice(i * SLICE, (i + 1) * SLICE) }))
}

type Part = Head & { sha: string; part: number; parts: number; data: string }

function partOf(line: string, tag: string): Part | null {
  const v = body(line, tag)
  if (!v) return null
  const { id, at, from, to, sha, part, parts, data } = v
  if (typeof id !== 'string' || !PACKET_ID.test(id) || !time(at)) return null
  if (typeof from !== 'string' || !SELF.test(from) || typeof to !== 'string' || !SELF.test(to)) return null
  if (typeof sha !== 'string' || !HASH.test(sha) || !int(parts, 1, MAX_PARTS) || !int(part, 1, parts) || typeof data !== 'string') return null
  return { id, at, from, to, sha, part, parts, data }
}

/** 기록에서 from이 self에게 남긴 것을 모은다. 조각이 다 모인 것만 돌려주고, 머리가 섞였거나 해시가 틀리면 value가 null */
export function packetsFor(lines: string[], tag: string, from: string, self: string): Packet[] {
  const byId = new Map<string, Part[]>()
  for (const line of lines) {
    const part = partOf(line, tag)
    if (part && part.from === from && part.to === self) byId.set(part.id, [...(byId.get(part.id) ?? []), part])
  }
  const out: Packet[] = []
  for (const [id, parts] of byId) {
    const { at, sha, parts: count } = parts[0]
    const same = parts.every((p) => p.at === at && p.sha === sha && p.parts === count)
    const unique = new Map(parts.map((p) => [p.part, p.data]))
    if (same && unique.size < count) continue
    const json = same ? Array.from({ length: count }, (_, i) => unique.get(i + 1)).join('') : ''
    let value: unknown = null
    if (same && hashText(json) === sha) {
      try {
        value = JSON.parse(json)
      } catch {}
    }
    out.push({ id, at, from, to: self, value })
  }
  return out
}
