import { assert, test } from 'orca/testing'
import type { WorkerRun } from './detail'
import { countSpending, rateOf, type Files } from './spending'

const START = Date.UTC(2026, 11, 14, 11)
const run = (id: string, more: Partial<WorkerRun> = {}): WorkerRun => ({
  id, title: `일 ${id}`, model: 'claude-opus-5-5', agent: 'claude', sessionId: 's1', here: true, workspace: null, terminal: null, shared: false,
  startedAt: START, endedAt: null, outcome: 'running', report: null, ...more
})
const order = (dispatch: string, session = 's1') => ({
  type: 'user',
  message: {
    content: [{ type: 'text', text: `Your Orca session ID is: orca_session_id:${session}\n--dispatch-id ${dispatch} 비밀 본문` }]
  }
})
const answer = (id: string, tokens: number[], more: Record<string, unknown> = {}, usage: Record<string, unknown> = {}) => ({
  type: 'assistant',
  message: {
    id,
    model: 'claude-opus-5-5',
    content: [],
    usage: {
      input_tokens: tokens[0],
      cache_creation: { ephemeral_5m_input_tokens: tokens[1], ephemeral_1h_input_tokens: tokens[2] },
      cache_read_input_tokens: tokens[3],
      output_tokens: tokens[4],
      speed: 'standard',
      inference_geo: 'global',
      ...usage
    },
    ...more
  }
})
const lines = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'

/** 경로와 내용으로 만든 가짜 폴더 */
function fakeFiles(tree: Record<string, string>, old: string[] = []): Files & { opened: string[] } {
  const opened: string[] = []
  return {
    opened,
    async list(dir) {
      const names = new Map<string, boolean>()
      for (const path of Object.keys(tree)) {
        if (!path.startsWith(`${dir}/`)) continue
        const [name, ...rest] = path.slice(dir.length + 1).split('/')
        names.set(name, rest.length > 0)
      }
      return [...names].map(([name, folder]) => ({ name, folder }))
    },
    async modified(path) {
      return old.includes(path) ? START - 1 : START + 1
    },
    async read(path) {
      opened.push(path)
      if (!(path in tree)) throw new Error('없음')
      return tree[path]
    }
  }
}
const opus = (usage: Awaited<ReturnType<typeof countSpending>>) => usage.models[0]

test('지시 줄의 세션 id와 dispatch id로 잇고, 이어서 맡긴 일은 지시마다 나눈다', async () => {
  const files = fakeFiles({
    'root/p/a.jsonl': lines(
      answer('m0', [9, 9, 9, 9, 9]), // 첫 지시 전
      order('ctx_1'),
      answer('m1', [1, 0, 100, 1000, 10]),
      answer('m1', [1, 0, 100, 1000, 10]), // 같은 응답의 둘째 줄
      order('ctx_2'),
      answer('m2', [5, 0, 0, 0, 50])
    )
  })
  const one = await countSpending([run('ctx_1')], ['root'], files)
  assert.deepEqual(opus(one).tokens, { input: 1, write5m: 0, write1h: 100, read: 1000, output: 10 })
  const both = await countSpending([run('ctx_1'), run('ctx_2')], ['root'], files)
  assert.deepEqual(opus(both).tokens, { input: 6, write5m: 0, write1h: 100, read: 1000, output: 60 })
  assert.deepEqual([both.workers, both.missing], [2, []])
  assert.ok(!JSON.stringify(both).includes('비밀'))
})

test('지시문을 인용만 한 대화와 오래된 파일은 쓰지 않는다', async () => {
  const quoted = { type: 'user', message: { content: [{ type: 'tool_result', content: order('ctx_1').message.content[0].text }] } }
  const files = fakeFiles(
    {
      'root/p/bot.jsonl': lines(quoted, answer('m1', [1, 1, 1, 1, 1])),
      'root/p/other.jsonl': lines(order('ctx_1', 's9'), answer('m2', [1, 1, 1, 1, 1])),
      'root/p/old.jsonl': lines(order('ctx_1'), answer('m3', [1, 1, 1, 1, 1]))
    },
    ['root/p/old.jsonl']
  )
  const usage = await countSpending([run('ctx_1')], ['root'], files)
  assert.deepEqual(usage.models, [])
  assert.deepEqual(usage.missing, [{ title: '일 ctx_1', reason: '대화 기록을 찾지 못함' }])
  assert.ok(!files.opened.includes('root/p/old.jsonl'))
})

test('다시 이어 쓴 대화 파일에 같은 응답이 있어도 한 번만 센다', async () => {
  const body = lines(order('ctx_1'), answer('m1', [1, 0, 0, 0, 10]))
  const files = fakeFiles({ 'root/p/a.jsonl': body, 'root/p/b.jsonl': body + lines(answer('m2', [1, 0, 0, 0, 10])) })
  assert.equal(opus(await countSpending([run('ctx_1')], ['root'], files)).tokens.output, 20)
})

test('하위 에이전트는 부른 자리로 나누고, 모르면 덜 셌다고 알린다', async () => {
  const call = (id: string) => ({ content: [{ type: 'tool_use', id }] })
  const tree = {
    'root/p/a.jsonl': lines(
      order('ctx_1'),
      answer('m1', [0, 0, 0, 0, 1], call('t1')),
      order('ctx_2'),
      answer('m2', [0, 0, 0, 0, 2], call('t2')),
      { type: 'user', toolUseResult: { runId: 'wf_9' }, message: { content: [] } }
    ),
    'root/p/a/subagents/agent-x.jsonl': lines(answer('m3', [0, 0, 0, 0, 10], call('t3'))),
    'root/p/a/subagents/agent-x.meta.json': JSON.stringify({ toolUseId: 't1' }),
    // x가 다시 부른 에이전트
    'root/p/a/subagents/agent-a.jsonl': lines(answer('m4', [0, 0, 0, 0, 100])),
    'root/p/a/subagents/agent-a.meta.json': JSON.stringify({ toolUseId: 't3' }),
    'root/p/a/subagents/workflows/wf_9/agent-y.jsonl': lines(answer('m5', [0, 0, 0, 0, 1000])),
    'root/p/a/subagents/workflows/wf_9/agent-y.meta.json': '{}'
  }
  const first = await countSpending([run('ctx_1')], ['root'], fakeFiles(tree))
  assert.deepEqual([opus(first).tokens.output, first.partial], [111, 0])
  const second = await countSpending([run('ctx_2')], ['root'], fakeFiles(tree))
  assert.deepEqual([opus(second).tokens.output, second.partial], [1002, 0])

  const lost = { ...tree, 'root/p/a/subagents/agent-x.meta.json': '{}' }
  const part = await countSpending([run('ctx_1')], ['root'], fakeFiles(lost))
  assert.deepEqual([opus(part).tokens.output, part.partial], [1, 1])
})

test('다른 컴퓨터와 다른 에이전트의 워커는 0이 아니라 알 수 없음이다', async () => {
  const usage = await countSpending(
    [run('ctx_1', { here: false }), run('ctx_2', { agent: 'codex' }), run('ctx_3', { startedAt: null, shared: true })],
    ['root'],
    fakeFiles({})
  )
  assert.deepEqual(
    usage.missing.map(({ reason }) => reason),
    ['다른 컴퓨터의 워커', '요금을 계산하지 않는 AI의 워커', '워커 기록을 읽지 못함']
  )
  assert.deepEqual([usage.workers, usage.shared, usage.models], [3, 1, []])
})

test('공식 요금표로 계산하고, Claude Code가 남긴 비용과 맞는다', async () => {
  // 실제 대화의 cost-state 기록: 이 토큰에 1.0926598달러
  const files = fakeFiles({ 'root/p/a.jsonl': lines(order('ctx_1'), answer('m1', [555, 0, 88838, 901979, 9967])) })
  const { cost } = opus(await countSpending([run('ctx_1')], ['root'], files))
  assert.ok(cost)
  const total = Object.values(cost).reduce((sum, part) => sum + part, 0)
  assert.equal(total.toFixed(7), '1.0926598')
})

test('빠른 모드, 미국 전용, 긴 입력의 요금을 구분하고 모르는 모델은 null이다', () => {
  const usage = { speed: 'standard', inference_geo: 'global' }
  const rates = (model: string, more = {}, prompt = 0) => rateOf(model, { ...usage, ...more }, prompt)
  assert.deepEqual(rates('claude-opus-5-5'), { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 })
  assert.equal(rates('claude-opus-5-5', { speed: 'fast' })?.output, 40)
  assert.equal(rates('claude-opus-5-5', { speed: 'fast' })?.read, 0.4)
  assert.equal(rates('claude-sonnet-5-5', { speed: 'fast' }), null)
  assert.equal(rates('claude-opus-5-5', { inference_geo: 'us' })?.output, 22)
  assert.equal(rates('claude-haiku-5-5', {}, 100_000)?.input, 0.1)
  assert.equal(rates('claude-haiku-5-5', {}, 100_001)?.input, 0.5)
  assert.equal(rates('claude-haiku-4-5-20251001')?.input, 1)
  assert.equal(rates('claude-새모델'), null)
})

test('요금을 모르는 모델은 토큰만 세고, 실제 호출이 아닌 줄은 뺀다', async () => {
  const files = fakeFiles({
    'root/p/a.jsonl': lines(
      order('ctx_1'),
      answer('m1', [1, 0, 0, 0, 5], { model: 'claude-next' }),
      answer('m2', [0, 0, 0, 0, 0], { model: '<synthetic>' })
    )
  })
  const { models } = await countSpending([run('ctx_1')], ['root'], files)
  assert.deepEqual(models.map(({ name, tokens, cost }) => [name, tokens.output, cost]), [['claude-next', 5, null]])
})

test('읽을 수 없는 폴더와 깨진 meta가 있어도 나머지를 세고, 덜 셌을 수 있다고 알린다', async () => {
  const files = fakeFiles({
    'root/bad/x.jsonl': '',
    'root/p/a.jsonl': lines(order('ctx_1'), answer('m1', [0, 0, 0, 0, 10])),
    'root/p/a/subagents/agent-1.jsonl': lines(answer('m2', [0, 0, 0, 0, 5])),
    'root/p/a/subagents/agent-1.meta.json': '{"toolU'
  })
  const { list } = files
  files.list = async (dir) => {
    if (dir === 'root/bad') throw new Error('EACCES')
    return list(dir)
  }
  const usage = await countSpending([run('ctx_1')], ['root'], files)
  assert.equal(opus(usage).tokens.output, 15)
  assert.equal(usage.unread, 1)
})

test('2026-12-26 공식 요금표에서 확인한 Opus 5.6과 Sonnet 5.6의 단가', () => {
  assert.deepEqual(rateOf('claude-opus-5-6', {}, 0), { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 })
  assert.deepEqual(rateOf('claude-opus-5-6', { speed: 'fast' }, 0), { input: 8, write5m: 10, write1h: 16, read: 0.4, output: 40 })
  assert.deepEqual(rateOf('claude-sonnet-5-6', {}, 0), { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 })
})
