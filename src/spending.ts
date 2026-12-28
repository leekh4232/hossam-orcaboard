// Claude Code 대화 기록에서 워커가 쓴 토큰을 세고 API 요금으로 환산한다.
// 기록에서 꺼내는 것은 사용량 숫자, 모델 이름, 연결에 필요한 id뿐이다. 대화 본문은 남기거나 보내지 않는다.
import type { WorkerRun } from './detail'
import type { ModelUsage, Tokens, Spending } from './protocol'
import { tr } from '../panel/i18n.js'

export type Files = {
  list(dir: string): Promise<{ name: string; folder: boolean }[]>
  /** 마지막으로 바뀐 시각 */
  modified(path: string): Promise<number>
  read(path: string): Promise<string>
}

/** 출처: https://platform.claude.com/docs/en/about-claude/pricing (Model pricing, Fast mode pricing) */
export const PRICED_ON = '2026-12-26'

// 100만 토큰당 달러: 입력, 5분 캐시 쓰기, 1시간 캐시 쓰기, 캐시 읽기, 출력
type Price = [input: number, write5m: number, write1h: number, read: number, output: number]
const OPUS_4: Price = [5, 6.25, 10, 0.5, 25]
const SONNET_4: Price = [3, 3.75, 6, 0.3, 15]
const PRICES: Record<string, Price> = {
  'claude-fable-5-2': [8, 10, 16, 0.2, 40],
  'claude-fable-5-1': [10, 12.5, 20, 0.25, 50],
  'claude-fable-5': [10, 12.5, 20, 1, 50],
  'claude-opus-5-6': [4, 5, 8, 0.2, 20],
  'claude-opus-5-5': [4, 5, 8, 0.2, 20],
  'claude-opus-5': [5, 6.25, 10, 0.5, 25],
  'claude-opus-4-8': OPUS_4,
  'claude-opus-4-7': OPUS_4,
  'claude-opus-4-6': OPUS_4,
  'claude-opus-4-5': OPUS_4,
  'claude-sonnet-5-6': [2, 2.5, 4, 0.1, 10],
  'claude-sonnet-5-5': [2, 2.5, 4, 0.1, 10],
  'claude-sonnet-5': [2, 2.5, 4, 0.2, 10],
  'claude-sonnet-4-6': SONNET_4,
  'claude-sonnet-4-5': SONNET_4,
  'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
  'claude-haiku-4-5': [1, 1.25, 2, 0.1, 5]
}
// Haiku 5.5는 캐시를 포함한 입력이 10만 토큰을 넘는 요청에 이 요금을 받는다.
const LONG_HAIKU: Price = [0.5, 0.625, 1, 0.05, 2.5]
const LONG = 100_000
// 빠른 모드는 입력과 출력이 두 배이고 캐시 배수도 그 위에 곱한다.
const FAST = new Set(['claude-fable-5-2', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5'])
// 미국에서만 처리하게 한 요청은 1.1배. 4.6 이후 모델에만 있는 설정이다.
const US_ONLY = 1.1

type RawUsage = {
  input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  cache_read_input_tokens?: number
  output_tokens?: number
  speed?: string
  inference_geo?: string
}

const modelName = (model: string) => model.replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')

/** 100만 토큰당 달러. 확인한 요금표에 없으면 null */
export function rateOf(
  model: string,
  { speed, inference_geo }: Pick<RawUsage, 'speed' | 'inference_geo'>,
  prompt: number
): Tokens | null {
  const name = modelName(model)
  const price = name === 'claude-haiku-5-5' && prompt > LONG ? LONG_HAIKU : PRICES[name]
  const fast = speed === 'fast'
  if (!price || (fast && !FAST.has(name))) return null
  const times = (fast ? 2 : 1) * (inference_geo === 'us' ? US_ONLY : 1)
  const [input, write5m, write1h, read, output] = price.map((dollars) => dollars * times)
  return { input, write5m, write1h, read, output }
}

const KINDS = ['input', 'write5m', 'write1h', 'read', 'output'] as const
const nothing = (): Tokens => ({ input: 0, write5m: 0, write1h: 0, read: 0, output: 0 })

type Line = {
  type?: string
  toolUseResult?: { runId?: string } | string
  message?: {
    id?: string
    model?: string
    content?: string | { type?: string; text?: string; id?: string }[]
    usage?: RawUsage
  }
}
type Call = { id: string; model: string; usage: RawUsage; run: string | null }

const ORDER = '--dispatch-id ctx_'

/**
 * 대화 기록 하나에서 응답마다 어느 지시 아래에 있었는지 찾는다.
 * 지시는 Orca가 사용자 글로 넣은 것만 인정한다. 도구 출력에 인용된 지시문은 블록 종류가 달라 걸러진다.
 */
function readSession(body: string, first: string | null = null) {
  const calls = new Map<string, Call>()
  const sessions = new Map<string, string>()
  /** 도구 호출이나 워크플로 id마다 그것을 부른 지시 */
  const callers = new Map<string, string | null>()
  let run = first
  for (const raw of body.split('\n')) {
    if (!raw.includes('"assistant"') && !raw.includes(ORDER) && !raw.includes('"runId"')) continue
    let line: Line
    try {
      line = JSON.parse(raw)
    } catch {
      continue // 쓰는 중인 마지막 줄
    }
    const { type, message, toolUseResult } = line
    const content = message?.content
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])
    if (type === 'user') {
      for (const block of blocks) {
        if (block.type !== 'text' || !block.text) continue
        const session = /Your Orca session ID is: orca_session_id:([\w-]+)/.exec(block.text)?.[1]
        const dispatch = /--dispatch-id (ctx_\w+)/.exec(block.text)?.[1]
        if (!session || !dispatch) continue
        run = dispatch
        sessions.set(dispatch, session)
      }
      if (typeof toolUseResult === 'object' && toolUseResult?.runId) {
        callers.set(toolUseResult.runId, run)
      }
    } else if (type === 'assistant' && message?.usage && message.id) {
      for (const block of blocks) if (block.type === 'tool_use' && block.id) callers.set(block.id, run)
      // 응답 하나가 여러 줄로 나뉘고 줄마다 같은 사용량이 적힌다.
      const { id, model = '', usage } = message
      if (model !== '<synthetic>') calls.set(id, { id, model, usage, run })
    }
  }
  return { calls: [...calls.values()], sessions, callers }
}

/** 하위 에이전트를 부른 도구 호출의 id. 깨졌거나 쓰는 중이면 모름('') */
function callerIn(meta: string): string {
  try {
    return (JSON.parse(meta) as { toolUseId?: string } | null)?.toolUseId ?? ''
  } catch {
    return ''
  }
}

async function subagentFiles(dir: string, files: Files): Promise<string[]> {
  const entries = await files.list(dir).catch(() => [])
  const found = await Promise.all(
    entries.map(({ name, folder }) => {
      if (folder) return subagentFiles(`${dir}/${name}`, files)
      return /^agent-.+\.jsonl$/.test(name) ? [`${dir}/${name}`] : []
    })
  )
  return found.flat()
}

/** roots는 Claude Code의 projects 폴더들(계정마다 설정 폴더가 다를 수 있음). 같은 폴더를 두 번 넣지 않는다 */
export async function countSpending(
  workers: WorkerRun[],
  roots: string[],
  files: Files,
  signal?: AbortSignal
): Promise<Spending> {
  const missing: Spending['missing'] = []
  const wanted = new Map<string, WorkerRun>()
  for (const worker of workers) {
    const reason = !worker.here
      ? tr`다른 컴퓨터의 워커`
      : worker.startedAt === null
        ? tr`워커 기록을 읽지 못함`
        : worker.agent !== 'claude'
          ? tr`요금을 계산하지 않는 AI의 워커`
          : null
    if (reason) missing.push({ title: worker.title, reason })
    else wanted.set(worker.id, worker)
  }

  const since = Math.min(...[...wanted.values()].map(({ startedAt }) => startedAt ?? 0))
  const matched = new Set<string>()
  const partial = new Set<string>()
  /** 읽지 못한 폴더와 파일. 그 안에 이 일이 있었는지는 알 수 없다 */
  let unread = 0
  // 이어 쓴 대화는 앞 내용을 새 파일에 복사하기도 하므로 응답 id로 한 번만 센다.
  const counted = new Map<string, Call>()
  const isWanted = (run: string | null): run is string => run !== null && wanted.has(run)

  async function readFile(path: string) {
    const body = await files.read(path).catch(() => null)
    if (body === null) return void unread++
    if (![...wanted.keys()].some((id) => body.includes(`--dispatch-id ${id}`))) return
    const { calls, sessions, callers } = readSession(body)
    const mine = [...sessions].filter(([id, session]) => {
      const expected = wanted.get(id)?.sessionId
      return wanted.has(id) && (!expected || expected === session)
    })
    if (!mine.length) return
    const here = new Set(mine.map(([id]) => id))
    for (const id of here) matched.add(id)
    const add = (call: Call) => {
      if (isWanted(call.run) && here.has(call.run)) counted.set(call.id, call)
    }
    calls.forEach(add)

    // 하위 에이전트는 부른 도구 호출이나 워크플로의 id로 어느 지시의 것인지 찾는다.
    let rest = await subagentFiles(`${path.slice(0, -'.jsonl'.length)}/subagents`, files)
    for (let before = -1; rest.length && rest.length !== before; ) {
      before = rest.length
      const unknown: string[] = []
      for (const file of rest) {
        signal?.throwIfAborted()
        const flow = /\/workflows\/([^/]+)\//.exec(file)?.[1]
        const meta = flow ? '{}' : await files.read(file.replace(/\.jsonl$/, '.meta.json')).catch(() => '{}')
        const caller = flow ?? callerIn(meta)
        // 지시가 하나뿐인 대화라면 따질 것이 없다.
        const run = callers.get(caller) ?? (sessions.size === 1 ? [...sessions.keys()][0] : null)
        if (run === null && !callers.has(caller)) {
          unknown.push(file)
          continue
        }
        const text = await files.read(file).catch(() => null)
        if (text === null) {
          for (const id of here) partial.add(id)
          continue
        }
        const inner = readSession(text, run)
        inner.callers.forEach((value, key) => callers.set(key, value))
        inner.calls.forEach(add)
      }
      rest = unknown
    }
    if (rest.length) for (const id of here) partial.add(id)
  }

  for (const root of wanted.size ? roots : []) {
    for (const { name, folder } of await files.list(root).catch(() => [])) {
      if (!folder) continue
      const entries = await files.list(`${root}/${name}`).catch(() => null)
      if (!entries) unread++
      for (const entry of entries ?? []) {
        if (entry.folder || !entry.name.endsWith('.jsonl')) continue
        signal?.throwIfAborted()
        const path = `${root}/${name}/${entry.name}`
        // 첫 워커가 시작하기 전에 마지막으로 바뀐 파일에는 이 일이 있을 수 없다.
        if ((await files.modified(path).catch(() => 0)) >= since) await readFile(path)
      }
    }
  }
  for (const [id, { title }] of wanted) {
    if (!matched.has(id)) missing.push({ title, reason: tr`대화 기록을 찾지 못함` })
  }

  const models = new Map<string, ModelUsage>()
  for (const { model, usage } of counted.values()) {
    const tokens: Tokens = {
      input: usage.input_tokens ?? 0,
      write5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
      write1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      read: usage.cache_read_input_tokens ?? 0,
      output: usage.output_tokens ?? 0
    }
    const prompt = tokens.input + tokens.write5m + tokens.write1h + tokens.read
    const rate = rateOf(model, usage, prompt)
    const name = modelName(model)
    const sum = models.get(name) ?? { name, tokens: nothing(), cost: nothing() }
    for (const kind of KINDS) {
      sum.tokens[kind] += tokens[kind]
      if (rate && sum.cost) sum.cost[kind] += (tokens[kind] * rate[kind]) / 1e6
    }
    if (!rate) sum.cost = null
    models.set(name, sum)
  }
  return {
    workers: workers.length,
    missing,
    partial: partial.size,
    unread,
    shared: workers.filter(({ shared }) => shared).length,
    models: [...models.values()].sort((a, b) => b.tokens.output - a.tokens.output),
    pricedOn: PRICED_ON
  }
}
