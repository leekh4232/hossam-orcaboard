import { createServer } from 'node:http'
import { assert, test } from 'orca/testing'
import { accountText, statusParts, whereText } from '../panel/feedback-text.js'
import { createBusy } from './busy'
import type { SecretStore } from './credential'
import { createFeedback, DRAFT_KEY, type Draft, type FeedbackState } from './feedback'
import { createAccount, createJob, NotConnected, post, type Answer, type Post } from './github'

// 실제 GitHub과 자격 증명 저장소, 브라우저에는 닿지 않는다. 가짜 서버가 정해 둔 차례대로 답한다.
const NOW = 1_800_000_000_000
const ISSUES = 'https://api.github.com/repos/leekh4232/hossam-orcaboard/issues'
const ABOUT = 'Hossam OrcaBoard 1.0 · OS 1'
const CODE = { device_code: 'DEV-SECRET', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }
const TOKEN = { access_token: 'ghu_new', expires_in: 28800, refresh_token: 'ghr_new', refresh_token_expires_in: 15897600 }
const CREATED = { number: 12, html_url: 'https://github.com/leekh4232/hossam-orcaboard/issues/12' }
const SECRETS = /DEV-SECRET|gh[ur]_/

type Reply = Error | { status?: number; body?: unknown; headers?: Record<string, string> }
const ok = (body: unknown): Reply => ({ body })
const created: Reply = { status: 201, body: CREATED }
const stored = (accessLeft = 3600_000) =>
  JSON.stringify({ access: 'ghu_old', accessUntil: NOW + accessLeft, refresh: 'ghr_old', refreshUntil: NOW + 86_400_000 })

function setup({ token = null, broken = false, draft }: { token?: string | null; broken?: boolean; draft?: Draft } = {}) {
  const replies: Reply[] = []
  const calls: { url: string; body: string; headers: Record<string, string> }[] = []
  const waits: number[] = []
  const states: FeedbackState[] = []
  const opened: string[] = []
  const saved = new Map<string, unknown>(draft ? [[DRAFT_KEY, draft]] : [])
  const vault = { value: token }
  const use = async <T>(work: () => T) => {
    if (broken) throw new Error('잠김')
    return work()
  }
  const store: SecretStore = {
    load: () => use(() => vault.value),
    save: (value) => use(() => void (vault.value = value)),
    delete: () => use(() => void (vault.value = null))
  }
  const send: Post = async (url, body, headers): Promise<Answer> => {
    calls.push({ url, body, headers })
    const reply = replies.shift()
    if (!reply) throw new Error('정해 둔 답이 없음')
    if (reply instanceof Error) throw reply
    return { status: reply.status ?? 200, header: (name) => reply.headers?.[name] ?? null, text: JSON.stringify(reply.body ?? {}) }
  }
  // 켜질 때마다 불리는 것을 갈아 끼워 로그인을 기다리는 동안의 일을 시험한다
  const hooks = { onWait: () => undefined as void }
  const account = createAccount(store, send, () => NOW)
  const feedback = createFeedback({
    account,
    send,
    storage: { get: async (key) => saved.get(key) ?? null, set: async (key, value) => saved.set(key, value), delete: async (key) => saved.delete(key) },
    about: async () => ABOUT,
    computer: async () => '내 맥',
    openUrl: async (url) => void opened.push(url),
    copy: async () => undefined,
    busy: createBusy(),
    changed: (state) => void states.push(state),
    newJob: () =>
      createJob(async (ms) => {
        waits.push(ms / 1000)
        hooks.onWait()
      })
  })
  /** 보내고 끝날 때까지 기다린다 */
  async function finish(title = '제목', body = '내용', again = false) {
    const from = states.length
    await feedback.send(title, body, again)
    for (let i = 0; i < 200; i++) {
      const end = states.slice(from).find(({ phase, result }) => phase === 'idle' && result)
      if (end) return end.result
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    throw new Error('보내기가 끝나지 않음')
  }
  const kept = () => (saved.get(DRAFT_KEY) as Draft | undefined) ?? null
  return { replies, calls, waits, states, opened, vault, hooks, account, feedback, finish, kept }
}

test('처음 보내면 로그인한 뒤 이어서 등록하고, 토큰과 device_code는 화면에 보내지 않는다', async () => {
  const s = setup()
  s.replies.push(ok(CODE), ok({ error: 'authorization_pending' }), ok({ error: 'slow_down', interval: 10 }), ok(TOKEN), created)
  assert.deepEqual(await s.finish(), { kind: 'sent', issue: { number: 12, url: CREATED.html_url } })
  assert.deepEqual(s.waits, [5, 5, 10])
  assert.deepEqual(s.opened, [CODE.verification_uri])
  assert.ok(s.states.some(({ phase, code }) => phase === 'login' && code?.userCode === 'ABCD-1234'))
  assert.ok(!SECRETS.test(JSON.stringify(s.states)))
  const last = s.calls[s.calls.length - 1]
  assert.equal(last.url, ISSUES)
  assert.equal(last.headers.Authorization, 'Bearer ghu_new')
  assert.deepEqual(JSON.parse(last.body), { title: '제목', body: `내용\n\n---\n\n${ABOUT}` })
  assert.equal(JSON.parse(s.vault.value ?? '').refresh, 'ghr_new')
  assert.equal(s.kept(), null)
})

test('로그인 실패는 까닭을 알리고 쓴 글을 남긴다', async () => {
  const cases: [Reply[], RegExp][] = [
    [[ok(CODE), ok({ error: 'expired_token' })], /시간이 지났습니다/],
    [[ok(CODE), ok({ error: 'access_denied' })], /취소했습니다/],
    [[ok(CODE), ok({ error: 'incorrect_device_code' })], /incorrect_device_code/],
    [[{ status: 400, body: { error: 'device_flow_disabled' } }], /로그인이 꺼져 있습니다/],
    [[ok({ error: 'incorrect_client_credentials' })], /설정이 맞지 않습니다/],
    [[ok({ ...CODE, verification_uri: 'https://example.com/' })], /로그인에 실패했습니다/],
    [[{ status: 503 }], /조금 뒤에/]
  ]
  for (const [replies, why] of cases) {
    const s = setup()
    s.replies.push(...replies)
    const result = await s.finish()
    assert.ok(result?.kind === 'failed')
    assert.match(result.message, why)
    assert.ok(!SECRETS.test(result.message))
    assert.deepEqual(s.kept(), { title: '제목', body: '내용', uncertain: false })
    assert.equal(s.vault.value, null)
  }
})

test('로그인을 기다리다 잠깐 끊기면 간격을 늘려 계속한다', async () => {
  const s = setup()
  s.replies.push(ok(CODE), new Error('끊김'), { status: 502 }, ok(TOKEN), created)
  assert.equal((await s.finish())?.kind, 'sent')
  assert.deepEqual(s.waits, [5, 10, 15])
})

test('로그인 중에 취소하면 더 묻지 않고 아무것도 두지 않는다', async () => {
  const s = setup()
  s.replies.push(ok(CODE), ok(TOKEN))
  s.hooks.onWait = () => void s.feedback.cancel()
  const result = await s.finish()
  assert.ok(result?.kind === 'failed')
  assert.match(result.message, /취소했습니다/)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(s.calls.length, 1)
  assert.equal(s.vault.value, null)
  assert.equal(s.kept()?.title, '제목')
})

test('보내기 시작한 뒤에는 취소할 수 없고, 취소한 뒤에는 보내지 않는다', () => {
  const sending = createJob()
  sending.startPost()
  assert.equal(sending.cancel(), false)
  const cancelled = createJob()
  assert.equal(cancelled.cancel(), true)
  assert.throws(() => cancelled.startPost(), /취소했습니다/)
})

test('만료가 가까우면 한 번만 갱신하고 새 토큰 둘을 바로 바꿔 둔다', async () => {
  const s = setup({ token: stored(60_000) })
  s.replies.push(ok(TOKEN))
  assert.deepEqual(await Promise.all([s.account.token(), s.account.token()]), ['ghu_new', 'ghu_new'])
  assert.equal(s.calls.length, 1)
  const sent = new URLSearchParams(s.calls[0].body)
  assert.equal(sent.get('grant_type'), 'refresh_token')
  assert.equal(sent.get('refresh_token'), 'ghr_old')
  assert.equal(sent.get('client_secret'), null)
  assert.equal(JSON.parse(s.vault.value ?? '').access, 'ghu_new')
})

test('갱신할 때 연결이 끊기면 로그인을 두고, 거절당하면 버리고 다시 로그인하게 한다', async () => {
  const s = setup({ token: stored(60_000) })
  s.replies.push(new Error('끊김'), ok({ error: 'bad_refresh_token' }))
  await assert.rejects(s.account.token(), /연결하지 못했습니다/)
  assert.ok(s.vault.value)
  assert.equal(await s.account.token(), null)
  assert.equal(s.vault.value, null)
})

test('자격 증명 저장소를 쓸 수 없으면 켜 둔 동안만 기억한다', async () => {
  const s = setup({ broken: true })
  s.replies.push(ok(CODE), ok(TOKEN), created, created)
  assert.equal((await s.finish())?.kind, 'sent')
  assert.equal(s.account.saved(), false)
  assert.equal((await s.finish())?.kind, 'sent')
  assert.equal(s.calls.length, 4)
})

test('401이면 다시 로그인해 한 번만 더 보낸다', async () => {
  const s = setup({ token: stored() })
  const refused = { status: 401, body: { message: 'Bad credentials' } }
  s.replies.push(refused, ok(CODE), ok(TOKEN), refused)
  assert.equal((await s.finish())?.kind, 'failed')
  assert.equal(s.replies.length, 0)
  assert.equal(s.kept()?.uncertain, false)
})

test('등록되지 않은 것이 확실한 실패는 까닭을 알리고 다시 보낼 수 있다', async () => {
  const cases: [Reply, RegExp][] = [
    [{ status: 403, body: { message: 'Resource not accessible by integration' } }, /Resource not accessible/],
    [{ status: 403, headers: { 'retry-after': '60' } }, /조금 뒤에/],
    [{ status: 403, headers: { 'x-ratelimit-remaining': '0' } }, /조금 뒤에/],
    [{ status: 429 }, /조금 뒤에/],
    [{ status: 404, body: { message: 'Not Found' } }, /HTTP 404/],
    [{ status: 410 }, /이슈를 받지 않습니다/],
    [{ status: 422, body: { message: 'Validation Failed' } }, /Validation Failed/],
    [{ status: 307 }, /HTTP 307/],
    [new NotConnected(), /연결하지 못해/]
  ]
  for (const [reply, why] of cases) {
    const s = setup({ token: stored() })
    s.replies.push(reply)
    const result = await s.finish()
    assert.ok(result?.kind === 'failed')
    assert.match(result.message, why)
    assert.ok(!SECRETS.test(result.message))
    assert.deepEqual(s.kept(), { title: '제목', body: '내용', uncertain: false })
  }
})

test('결과를 모르면 표시해 두고, 고르기 전에는 다시 보내지 않는다', async () => {
  for (const reply of [new Error('응답 없음 ghu_old'), { status: 502 }, { status: 201 }]) {
    const s = setup({ token: stored() })
    s.replies.push(reply)
    const result = await s.finish()
    assert.ok(result?.kind === 'unknown')
    assert.ok(!SECRETS.test(result.message))
    assert.equal(s.calls.length, 1)
    assert.deepEqual(s.kept(), { title: '제목', body: '내용', uncertain: true })
    await assert.rejects(s.feedback.send('제목', '내용', false), /이미 등록됐을 수 있습니다/)
    assert.equal(s.calls.length, 1)
  }
})

test('앞선 전송의 「결과를 모름」은 뒤의 확실한 실패로 지우지 않고, 글을 지우면 풀린다', async () => {
  const s = setup({ token: stored(), draft: { title: '제목', body: '내용', uncertain: true } })
  assert.equal((await s.feedback.open()).draft.uncertain, true)
  s.replies.push({ status: 403 })
  assert.equal((await s.finish('제목', '내용', true))?.kind, 'failed')
  assert.equal(s.kept()?.uncertain, true)
  await s.feedback.clear()
  assert.equal(s.kept(), null)
})

test('쓰던 글은 저장하고 다시 열면 되살린다. 로그아웃하면 토큰만 지운다', async () => {
  const s = setup({ token: stored() })
  await s.feedback.draft('쓰던 제목', '쓰던 내용')
  assert.deepEqual((await s.feedback.open()).draft, { title: '쓰던 제목', body: '쓰던 내용', uncertain: false })
  const { result, signedIn } = await s.feedback.signOut()
  assert.deepEqual([result, signedIn, s.vault.value], [{ kind: 'signedOut', removed: true }, false, null])
  assert.equal(s.kept()?.title, '쓰던 제목')
})

test('화면의 글은 상태에 맞고, 브라우저가 열리는 컴퓨터를 적는다', () => {
  const base: FeedbackState = { phase: 'idle', code: null, signedIn: false, saved: true, draft: { title: '', body: '', uncertain: false }, result: null, about: ABOUT, computer: '내 맥' }
  const text = (more: Partial<FeedbackState>) =>
    statusParts({ ...base, ...more })
      .map((part) => (typeof part === 'string' ? part : part.text))
      .join('')
  assert.equal(text({}), '')
  assert.equal(text({ result: { kind: 'sent', issue: { number: 12, url: CREATED.html_url } } }), '보냈습니다. 이슈 #12 보기')
  assert.equal(text({ result: { kind: 'failed', message: '까닭.' } }), '까닭. 쓴 글은 그대로 있습니다.')
  assert.match(text({ draft: { title: 'ㄱ', body: '', uncertain: true } }), /이미 등록됐을 수 있습니다/)
  assert.equal(accountText({ ...base, signedIn: true, saved: false }), 'GitHub 로그인됨 (앱을 끄면 로그아웃)')
  assert.match(whereText({ ...base, code: { userCode: 'A', url: CODE.verification_uri, opened: true } }), /「내 맥」의 브라우저/)
})

test('요청은 리디렉션을 따라가지 않고, 연결 전 실패와 응답 없음을 가린다', async () => {
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(req.url ?? '')
    if (req.url === '/moved') {
      res.writeHead(307, { Location: '/other' })
      res.end()
    } else server.closeAllConnections()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const base = `http://127.0.0.1:${typeof address === 'object' ? address?.port : ''}`
  assert.equal((await post(`${base}/moved`, '{}', {})).status, 307)
  const lost = await post(`${base}/lost`, '{}', {}).catch((error) => error)
  assert.ok(lost instanceof Error && !(lost instanceof NotConnected))
  assert.deepEqual(asked, ['/moved', '/lost'])
  await new Promise<void>((resolve) => server.close(() => resolve()))
  const refused = await post(base, '{}', {}).catch((error) => error)
  assert.ok(refused instanceof NotConnected)
})
