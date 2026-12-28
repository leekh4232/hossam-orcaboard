// 대표 카드: 주인의 지시 한 건을 처음 받은 봇의 항목 한 장에, 그 지시를 넘겨받아 실행한 항목을 묶는다.
// Orca에는 항목과 항목을 잇는 필드가 없어서, 아래 근거가 모두 맞을 때만 잇는다. 제목·이름·글의 뜻은 보지 않는다.
//  1. 보낸 쪽 항목 P의 기록(설명·댓글·닫는 글)에 봇이 적은 메시지 id(msg_…)
//  2. 그 메시지가 handoff이고 P의 대화가 보냈으며 받은 곳이 봇 대화임(orchestration inbox)
//  3. 받은 대화의 항목 C: 그 메시지 id를 기록에 적은 항목. 그 대화의 어느 항목도 받은 메시지 id를 적지 않았으면,
//     받은 대화가 Home이 아니고 그 대화에서 만든 항목이 정확히 하나일 때 그 항목
//  4. P가 C보다 먼저 만들어짐(메시지 시각은 읽지 않으므로 만든 시각으로 견줌). 이미 있던 C에 뒤에 온 전달은 C를 접어 넣지 않는다
// 그런 P가 여럿이면 가장 먼저 만든 것이 대표다. 확실할 때만 묶고, 애매하면 지금처럼 따로 둔다. 읽기 명령만 쓴다.
import type { RunOrca } from './cli'
import type { DoneTask, Eta, Extra, Member, OpenTask } from './protocol'
import type { ItemEvent } from './steps'
import { tr } from '../panel/i18n.js'

const MESSAGE = /msg_[0-9a-f]{12}/g
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** 인계 메시지 하나. from·to는 대화 id(봇 대화가 아니면 null). 본문은 담지 않는다 */
export type Handoff = { from: string | null; to: string | null }

/** 잇는 데 쓰는 항목 하나 */
export type LinkItem = {
  uid: string
  /** 항목을 만든 대화. 모르면 null */
  chatId: string | null
  /** 그 대화가 봇의 Home 대화인지 */
  home: boolean
  /** 항목 기록에 적힌 메시지 id */
  mentions: string[]
  createdAt: number
  /** 워커(dispatch)가 연결돼 있는지 */
  dispatched: boolean
}

/** 「orca_session_id:<대화 id>」 → 대화 id. 봇 대화가 아니면(run:, 워커 등) null */
export function chatOfHandle(handle: unknown): string | null {
  if (typeof handle !== 'string') return null
  const [kind, id = ''] = handle.split(':')
  return kind.toLowerCase() === 'orca_session_id' && UUID.test(id) ? id.toLowerCase() : null
}

/** 항목 기록(설명, 닫는 글, 사건 자료)에 적힌 메시지 id. 적힌 순서이고 겹치지 않는다 */
export function mentionedMessages(texts: (string | null | undefined)[], events: ItemEvent[]): string[] {
  const all = [...texts.filter((text): text is string => typeof text === 'string'), ...events.map((event) => JSON.stringify(event.data ?? {}))]
  return [...new Set(all.flatMap((text) => text.match(MESSAGE) ?? []))]
}

/** 대표 카드 묶음. groups는 대표 항목 id → 그 아래 실행 항목 id(위에서 아래 순서), extras는 대표 항목 id → 추가 전달 */
export type Plan = { groups: Map<string, string[]>; extras: Map<string, { id: string; folded: boolean }[]> }

/**
 * 근거로 대표 카드를 짠다.
 * - 대표: 받은 항목 C마다 C보다 먼저 만든, C로 풀리는 전달 항목 가운데 가장 먼저 만든 것. 넘겨받은 항목이 다시 넘긴 일도 맨 위 대표 아래에 둔다
 * - 추가 전달: C로 풀리지만 대표가 아닌 전달 가운데 대표와 같은 대화의 항목(같은 봇이 같은 자리에서 다시 넘김). 다른 대화가 보낸 것은 묶지 않는다
 * - 추가 전달을 접음(folded, 따로 카드를 두지 않음): 그 항목이 보낸 인계가 모두 같은 대표 카드 아래 실행 항목으로 풀리고,
 *   그 항목이 대표인 실행 항목이 없고, 그 항목이 실행 항목도 아니고, 연결된 워커가 없을 때만. 아니면 자기 카드를 두고 「추가 전달」 줄로만 나온다
 * 서로를 가리키는 고리는 잇지 않는다
 * @param handoffs 메시지 id → 인계 메시지(받은 곳이 봇 대화가 아니면 to가 null). 인계가 아닌 메시지는 넣지 않는다
 * @param chatCounts 대화 id → 그 대화에서 만든 항목 수(닫힌·취소된 항목 포함). 읽지 못했으면 넣지 않는다
 */
export function planGroups(items: LinkItem[], handoffs: Map<string, Handoff>, chatCounts: Map<string, number>): Plan {
  const byId = new Map(items.map((item) => [item.uid, item]))
  const byChat = new Map<string, LinkItem[]>()
  for (const item of items) if (item.chatId) byChat.set(item.chatId, [...(byChat.get(item.chatId) ?? []), item])
  const earlier = (a: LinkItem, b: LinkItem) => a.createdAt - b.createdAt || a.uid.localeCompare(b.uid)

  /** 메시지가 풀리는 받은 항목들. 풀리지 않으면 빈 목록 */
  const resolve = (id: string, sender: LinkItem): LinkItem[] => {
    const handoff = handoffs.get(id)
    if (!handoff?.to || handoff.to === sender.chatId) return []
    const there = (byChat.get(handoff.to) ?? []).filter((item) => item.uid !== sender.uid)
    const named = there.filter((item) => item.mentions.includes(id))
    if (named.length) return named
    const only = byChat.get(handoff.to) ?? []
    // 받은 대화의 항목이 받은 메시지 id를 적는 대화이면, 적히지 않은 메시지는 그 항목의 일이 아니다(예: 다른 일의 조율 메시지)
    const recorded = only.some((item) => item.mentions.some((other) => handoffs.get(other)?.to === handoff.to))
    if (recorded) return []
    return only.length === 1 && !only[0].home && chatCounts.get(handoff.to) === 1 && only[0].uid !== sender.uid ? only : []
  }
  /** 이 항목이 보낸 인계(보낸 대화가 이 항목의 대화인 것) */
  const sent = (sender: LinkItem) =>
    sender.mentions.filter((id) => {
      const handoff = handoffs.get(id)
      return !!handoff && !!sender.chatId && handoff.from === sender.chatId
    })

  // 받은 항목마다 이어진 전달 항목
  const senders = new Map<string, LinkItem[]>()
  for (const sender of items) {
    for (const id of sent(sender)) {
      for (const child of resolve(id, sender)) {
        const list = senders.get(child.uid) ?? []
        if (!list.includes(sender)) senders.set(child.uid, [...list, sender])
      }
    }
  }
  const up = new Map<string, string>()
  for (const [child, list] of senders) {
    const before = list.filter((sender) => sender.createdAt <= byId.get(child)!.createdAt).sort(earlier)
    if (before.length) up.set(child, before[0].uid)
  }
  const rootOf = (id: string): string | null => {
    const seen = new Set<string>()
    let at = id
    while (up.has(at)) {
      if (seen.has(at)) return null
      seen.add(at)
      at = up.get(at)!
    }
    return at
  }
  const depth = (id: string) => {
    let count = 0
    for (let at = id; up.has(at) && count <= up.size; at = up.get(at)!) count++
    return count
  }
  const groups = new Map<string, string[]>()
  const rootOfMember = new Map<string, string>()
  for (const child of [...up.keys()].sort((a, b) => depth(a) - depth(b) || earlier(byId.get(a)!, byId.get(b)!))) {
    const root = rootOf(child)
    if (!root || root === child) continue
    groups.set(root, [...(groups.get(root) ?? []), child])
    rootOfMember.set(child, root)
  }
  const reps = new Set(up.values())
  const extras = new Map<string, { id: string; folded: boolean }[]>()
  for (const [child, list] of senders) {
    const root = rootOfMember.get(child)
    const rep = up.get(child)
    if (!root || !rep) continue
    const repChat = byId.get(rep)!.chatId
    for (const sender of list) {
      if (sender.uid === rep || sender.chatId !== repChat || sender.uid === root || rootOfMember.get(sender.uid) === root) continue
      const already = extras.get(root) ?? []
      if (already.some((extra) => extra.id === sender.uid)) continue
      const all = sent(sender).map((id) => resolve(id, sender))
      const folded =
        !reps.has(sender.uid) &&
        !up.has(sender.uid) &&
        !sender.dispatched &&
        all.length > 0 &&
        all.every((found) => found.length > 0 && found.every((item) => rootOfMember.get(item.uid) === root))
      extras.set(root, [...already, { id: sender.uid, folded }])
    }
  }
  return { groups, extras }
}

/** 실행 항목들의 예상 종료를 하나로. 가장 늦은 것을 쓴다 */
export function combineEta(etas: Eta[]): Eta {
  const ranges = etas.flatMap((eta) => (eta.kind === 'range' ? [eta] : []))
  if (ranges.length) return { kind: 'range', low: Math.max(...ranges.map((eta) => eta.low)), high: Math.max(...ranges.map((eta) => eta.high)) }
  const overdue = etas.flatMap((eta) => (eta.kind === 'overdue' ? [eta] : []))
  if (overdue.length) return { kind: 'overdue', at: Math.max(...overdue.map((eta) => eta.at)) }
  if (etas.length && etas.every((eta) => eta.kind === 'finishing')) return { kind: 'finishing' }
  return { kind: 'unknown' }
}

const sum = (values: (number | null)[]) => {
  const known = values.filter((value): value is number => value !== null)
  return known.length ? known.reduce((a, b) => a + b, 0) : null
}

/**
 * 대표 카드. 항목 상태는 바꾸지 않고 화면에 보일 값만 계산한다.
 * 진행률·단계·예상 종료·일한 시간은 묶인 실행 항목의 것으로만 센다(대표 항목 자신의 「전달」 단계는 뺀다).
 * @param rep 대표 항목. 닫혔으면 끝난 시각으로 계산한 것 @param closed 대표 항목이 닫혔는지
 */
export function representCard(rep: OpenTask, closed: boolean, members: Member[], extras: Extra[] = [], extraOpen: OpenTask[] = []): OpenTask {
  // 접은 추가 전달(extraOpen)은 상태에만 넣고, 단계·예상 종료는 실행 항목으로만 센다
  const open = members.filter((member) => member.closedAt === null).map((member) => member.task)
  const asked = [...open, ...extraOpen]
  const pool = closed ? asked : [rep, ...asked]
  const has = (status: OpenTask['status']) => pool.some((task) => task.status === status)
  const waiting = pool.find((task) => task.status === 'waiting')
  let status: OpenTask['status']
  let waitsOn: string | null = null
  if (!closed && rep.status === 'needs_you') status = 'needs_you'
  else if (has('in_progress')) status = 'in_progress'
  else if (asked.some((task) => task.status === 'needs_you')) {
    status = 'waiting'
    waitsOn = tr`내 답(「내 답을 기다리는 일」에 있음)`
  } else if (waiting) {
    status = 'waiting'
    waitsOn = waiting.waitsOn
  } else status = 'planned'
  const after = [...new Set([...rep.after, ...members.flatMap((member) => member.task.after)])]
  const inside = new Set([rep.id, ...members.map((member) => member.task.id)])
  const asking = status === 'needs_you'
  return {
    ...rep,
    status,
    steps: members.flatMap((member) => member.task.steps),
    eta: combineEta(open.map((task) => task.eta)),
    lateMinutes: open.reduce<number | null>((late, task) => (task.lateMinutes === null ? late : Math.max(late ?? 0, task.lateMinutes)), null),
    minutes: sum(members.map((member) => member.task.minutes)),
    waitsOn: status === 'waiting' ? (waitsOn ?? (closed ? null : rep.waitsOn)) : null,
    question: asking ? rep.question : null,
    askedAt: asking ? rep.askedAt : null,
    answeredAt: asking ? rep.answeredAt : null,
    answerAt: asking ? rep.answerAt : null,
    askKey: asking ? rep.askKey : null,
    ai: {
      computer: rep.ai.computer,
      runners: pool.flatMap((task) => task.ai.runners),
      unread: pool.some((task) => task.ai.unread)
    },
    after: after.filter((id) => !inside.has(id)),
    members,
    extras,
    ownStatus: closed ? null : rep.status,
    closed
  }
}

/**
 * 읽은 보드에 묶음을 입힌다. 묶인 실행 항목은 남은 작업과 끝낸 작업에서 빼고 대표 카드의 members로 옮긴다.
 * 답을 기다리는 실행 항목은 지금 자리(「내 답을 기다리는 일」)에도 따로 두고 rep에 대표 카드를 적는다.
 * 대표와 실행 항목이 모두 끝났으면 끝낸 작업에 대표 하나만, 끝난 시각은 마지막으로 닫힌 시각이다.
 * @param closedTasks 끝낸 항목을 끝난 시각으로 계산한 카드 자료(대표 카드와 끝난 실행 항목에 씀)
 */
export function applyGroups(
  { groups, extras }: Plan,
  open: Map<string, OpenTask>,
  done: Map<string, DoneTask>,
  closedTasks: Map<string, OpenTask>
): { open: OpenTask[]; done: DoneTask[] } {
  const outOpen = new Map(open)
  const outDone = new Map(done)
  for (const [repId, ids] of groups) {
    const repDone = done.get(repId)
    const repTask = open.get(repId) ?? closedTasks.get(repId)
    if (!repTask) continue
    const members: Member[] = ids.flatMap((id): Member[] => {
      const live = open.get(id)
      if (live) return [{ task: live, closedAt: null }]
      const ended = done.get(id)
      const last = closedTasks.get(id)
      return ended && last ? [{ task: last, closedAt: ended.closedAt }] : []
    })
    if (!members.length) continue
    for (const { task } of members) {
      outOpen.delete(task.id)
      outDone.delete(task.id)
    }
    // 추가 전달: 대표 카드에 「추가 전달」 줄로 적는다. 접은 것은 따로 카드·완료 이력에 두지 않는다
    const lines: Extra[] = []
    const extraOpen: OpenTask[] = []
    for (const { id, folded } of extras.get(repId) ?? []) {
      const task = open.get(id) ?? closedTasks.get(id)
      if (!task) continue
      const closedAt = open.has(id) ? null : (done.get(id)?.closedAt ?? null)
      lines.push({ id, number: task.number, title: task.title, bot: task.labels.bot, status: closedAt === null ? task.status : 'done', closedAt, folded })
      if (!folded) continue
      outOpen.delete(id)
      outDone.delete(id)
      if (closedAt === null) extraOpen.push(task)
    }
    const stillOpen = members.some((member) => member.closedAt === null) || extraOpen.length > 0
    if (!stillOpen && repDone) {
      // 모두 끝남: 끝낸 작업에 대표 하나만 둔다
      const minutes = sum(members.map((member) => member.task.minutes))
      const folded = lines.filter((line) => line.folded).map((line) => line.closedAt ?? 0)
      const closedAt = Math.max(repDone.closedAt, ...members.map((member) => member.closedAt ?? 0), ...folded)
      outDone.set(repId, { ...repDone, closedAt, minutes, memberCount: members.length })
      continue
    }
    outDone.delete(repId)
    const card = representCard(repTask, !!repDone, members, lines, extraOpen)
    outOpen.set(repId, card)
    const rep = { id: repId, number: card.number, title: card.title, bot: card.labels.bot }
    // 답을 기다리는 실행 항목과 접은 추가 전달은 「내 답을 기다리는 일」에도 따로 나온다
    for (const task of [...members.flatMap((member) => (member.closedAt === null ? [member.task] : [])), ...extraOpen]) {
      if (task.status === 'needs_you') outOpen.set(task.id, { ...task, rep })
    }
  }
  // 「선행:」이 묶인 실행 항목을 가리키면 그 대표 카드를 가리키게 한다.
  const repOf = new Map<string, string>()
  for (const [repId, ids] of groups) {
    if (!outOpen.has(repId) && !outDone.has(repId)) continue
    for (const id of ids) repOf.set(id, repId)
    for (const { id, folded } of extras.get(repId) ?? []) if (folded) repOf.set(id, repId)
  }
  const list = [...outOpen.values()].map((task) => {
    const after = [...new Set(task.after.map((id) => repOf.get(id) ?? id))].filter((id) => id !== task.id && id !== task.rep?.id)
    return after.length === task.after.length && after.every((id, at) => id === task.after[at]) ? task : { ...task, after }
  })
  return { open: list, done: [...outDone.values()] }
}

type Inbox = { messages?: { id?: unknown; type?: unknown; from?: unknown; to?: unknown }[] }

/**
 * 이 컴퓨터의 메시지 기록에서 인계 메시지를 읽는다. 메시지는 바뀌지 않으므로 한 번 찾은 것은 다시 묻지 않고,
 * 찾지 못한 id가 새로 생겼을 때만 기록을 다시 읽는다. 본문은 남기지 않는다.
 * 다른 컴퓨터의 기록은 읽지 않는다(다른 컴퓨터로 간 인계는 근거가 확인되지 않아 따로 둔다)
 */
export function createHandoffReader(runOrca: RunOrca) {
  const known = new Map<string, Handoff | null>()
  /** 기록이 한 번에 받을 수 있는 크기를 넘으면 최근 것만 읽는다 */
  const readInbox = async (signal?: AbortSignal): Promise<Inbox> => {
    for (const limit of ['100000', '10000']) {
      try {
        return (await runOrca(['orchestration', 'inbox', '--limit', limit], signal)) as Inbox
      } catch (error) {
        if (!(error instanceof Error && error.message.includes('maxBuffer'))) throw error
      }
    }
    return (await runOrca(['orchestration', 'inbox', '--limit', '1000'], signal)) as Inbox
  }
  let missed = ''
  return async function readHandoffs(ids: string[], signal?: AbortSignal): Promise<Map<string, Handoff>> {
    const unknown = ids.filter((id) => !known.has(id)).sort()
    const key = unknown.join(' ')
    if (unknown.length && key !== missed) {
      const inbox = await readInbox(signal)
      for (const message of inbox.messages ?? []) {
        if (typeof message.id !== 'string') continue
        known.set(
          message.id,
          message.type === 'handoff' ? { from: chatOfHandle(message.from), to: chatOfHandle(message.to) } : null
        )
      }
      missed = unknown.filter((id) => !known.has(id)).join(' ')
    }
    const out = new Map<string, Handoff>()
    for (const id of ids) {
      const found = known.get(id)
      if (found) out.set(id, found)
    }
    return out
  }
}
