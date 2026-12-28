// 항목 설명의 「단계」(영어로는 Steps) 목록과 이벤트 기록에서 진행률과 예상 종료를 계산한다.
import type { Eta, StepState } from './protocol'

/** key는 같은 이름의 단계가 둘 이상일 때도 서로 다르다 */
export type Step = { key: string; name: string; state: StepState; estimate: number | null }

export type ItemEvent = {
  id: string
  kind: string
  at: number
  data: Record<string, unknown>
  actor?: { kind: string }
}

const MINUTE = 60_000

/** 카드에 보일 첫 줄. Markdown 링크는 글자만 남기고, #은 제목 표시일 때만 지운다(주소의 #readme나 #48은 둔다) */
export function firstLine(text: string): string {
  return (text.split('\n').find((line) => line.trim()) ?? '')
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')
    .replace(/^\s*#+\s*/, '')
    .replace(/[*`]/g, '')
    .trim()
}

function parseMinutes(text: string): number | null {
  const found = /^(?:약\s*|about\s+|~\s*)?(?:(\d+(?:\.\d+)?)\s*(?:시간|hours?|hrs?|h))?\s*(?:(\d+)\s*(?:분|minutes?|mins?|m))?$/i.exec(text.trim())
  if (!found || (!found[1] && !found[2])) return null
  return Number(found[1] ?? 0) * 60 + Number(found[2] ?? 0)
}

export function parseSteps(description: string | null): Step[] {
  const steps: Step[] = []
  let inside = false
  for (const line of (description ?? '').split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) {
      inside = /^##\s+(?:단계|steps)\s*$/i.test(line)
      continue
    }
    const item = inside && /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(line)
    if (!item) continue
    let name = item[2]
    let estimate: number | null = null
    let now = false
    const note = /^(.*?)\s*\(([^()]*)\)$/.exec(name)
    if (note) {
      const parts = note[2].split(',').map((part) => part.trim())
      estimate = parts.map(parseMinutes).find((minutes) => minutes !== null) ?? null
      now = parts.some((part) => /^(?:진행 중|in progress)$/i.test(part))
      // 「(윈도우)」처럼 이름에 딸린 괄호는 남긴다.
      if (estimate !== null || now) name = note[1]
    }
    const same = steps.filter((step) => step.name === name).length
    steps.push({ key: `${name}#${same}`, name, estimate, state: item[1] !== ' ' ? 'done' : now ? 'now' : 'left' })
  }
  return steps
}

/** from~to 가운데 항목이 주어진 상태였던 시간(분) */
export function minutesIn(
  events: ItemEvent[],
  statuses: readonly string[],
  from: number,
  to: number
): number {
  let status = ''
  let since = from
  let total = 0
  const close = (at: number) => {
    const end = Math.min(at, to)
    if (statuses.includes(status) && end > since) total += end - since
    since = Math.max(since, end)
  }
  for (const event of events) {
    const next =
      event.kind === 'made' ? event.data.status : event.kind === 'status' ? event.data.to : null
    if (typeof next !== 'string') continue
    close(event.at)
    status = next
  }
  close(to)
  return total / MINUTE
}

// 주인의 답을 기다린 시간은 일한 시간이 아니므로 넣지 않는다.
export const WORKING = ['in_progress', 'waiting'] as const

/** 이 기록에서 새로 적힌 항목 설명. 설명이 바뀌지 않은 기록이면 null */
function writtenIn({ kind, data }: ItemEvent): string | null {
  const fields = data.fields as { description?: { to?: unknown } } | undefined
  const text = kind === 'made' ? data.description : kind === 'edited' ? fields?.description?.to : null
  return typeof text === 'string' ? text : null
}

/** 한 단계가 「진행 중」으로 적혀 있던 구간. 멈췄다 다시 한 단계는 구간이 여럿이다 */
export type Span = {
  /** 단계의 key */
  key: string
  name: string
  estimate: number | null
  from: number
  /** 지금도 진행 중이면 null */
  to: number | null
  /** changed는 끝나지 않은 채 미뤄지거나 이름이 바뀌거나 목록에서 빠짐 */
  end: 'now' | 'done' | 'changed'
}

export function stepSpans(events: ItemEvent[]): Span[] {
  const spans: Span[] = []
  const running = new Map<string, Span>()
  for (const event of events) {
    const text = writtenIn(event)
    if (text === null) continue
    const steps = new Map(parseSteps(text).map((step) => [step.key, step]))
    for (const [key, span] of running) {
      const step = steps.get(key)
      if (step?.state === 'now') {
        span.estimate = step.estimate
        continue
      }
      span.to = event.at
      span.end = step?.state === 'done' ? 'done' : 'changed'
      running.delete(key)
    }
    for (const [key, { name, estimate, state }] of steps) {
      if (state !== 'now' || running.has(key)) continue
      const span: Span = { key, name, estimate, from: event.at, to: null, end: 'now' }
      spans.push(span)
      running.set(key, span)
    }
  }
  return spans
}

/** 마지막으로 적힌 항목 설명의 단계 */
export function lastSteps(events: ItemEvent[]): Step[] {
  return parseSteps(events.reduce<string | null>((last, event) => writtenIn(event) ?? last, null))
}

/** doneAt은 끝난 것으로 바뀐 시각. endedAt은 시작 기록도 있을 때만 있다 */
type StepTimes = { startedAt: number | null; endedAt: number | null; doneAt: number | null }

/** 설명이 바뀐 기록을 차례로 읽어 단계마다 시작하고 끝난 시각을 찾는다. 기록에 없으면 null */
export function stepTimes(events: ItemEvent[]): Map<string, StepTimes> {
  const times = new Map<string, StepTimes>()
  // 처음부터 끝난 채로 적힌 단계는 언제 끝났는지 알 수 없다.
  const bornDone = new Set<string>()
  for (const event of events) {
    const text = writtenIn(event)
    if (text === null) continue
    for (const { key, state } of parseSteps(text)) {
      const seen = times.get(key)
      if (!seen) {
        times.set(key, { startedAt: state === 'now' ? event.at : null, endedAt: null, doneAt: null })
        if (state === 'done') bornDone.add(key)
      } else if (state === 'now') {
        seen.startedAt ??= event.at
        seen.endedAt = seen.doneAt = null
        bornDone.delete(key)
      } else if (state === 'done') {
        if (seen.startedAt !== null) seen.endedAt ??= event.at
        if (!bornDone.has(key)) seen.doneAt ??= event.at
      } else {
        seen.startedAt = seen.endedAt = seen.doneAt = null
        bornDone.delete(key)
      }
    }
  }
  return times
}

// 기록을 몰아서 한 단계 하나가 예상 시각을 크게 흔들지 않게 보정 폭을 제한한다.
const RATIO_MIN = 0.5
const RATIO_MAX = 2
const SPREAD = 0.2

export function estimate(
  steps: Step[],
  events: ItemEvent[],
  now: number
): { eta: Eta; lateMinutes: number | null } {
  const times = stepTimes(events)
  let actual = 0
  let planned = 0
  for (const step of steps) {
    const time = times.get(step.key)
    if (step.state !== 'done' || !step.estimate || !time?.startedAt || !time.endedAt) continue
    actual += minutesIn(events, WORKING, time.startedAt, time.endedAt)
    planned += step.estimate
  }
  const ratio = planned ? Math.min(RATIO_MAX, Math.max(RATIO_MIN, actual / planned)) : 1

  let late = 0
  let longestNow = 0
  let rest = 0
  let unknown = steps.length === 0
  for (const step of steps) {
    if (step.state === 'done') continue
    if (step.estimate === null) {
      unknown = true
      continue
    }
    if (step.state === 'left') {
      rest += step.estimate * ratio
      continue
    }
    const startedAt = times.get(step.key)?.startedAt ?? now
    const spent = minutesIn(events, WORKING, startedAt, now)
    late = Math.max(late, spent - step.estimate)
    // 보정한 시간을 넘겨도 처음 예상 시간까지는 늦은 것이 아니다.
    const target = step.estimate * ratio > spent ? step.estimate * ratio : step.estimate
    longestNow = Math.max(longestNow, target - spent)
  }

  const lateMinutes = late >= 1 ? Math.floor(late) : null
  const remaining = longestNow + rest
  const eta: Eta = unknown
    ? { kind: 'unknown' }
    : steps.every((step) => step.state === 'done')
      ? { kind: 'finishing' }
      : remaining > 0
        ? { kind: 'range', low: remaining * (1 - SPREAD), high: remaining * (1 + SPREAD) }
        : { kind: 'overdue', at: now - late * MINUTE }
  return { eta, lateMinutes }
}
