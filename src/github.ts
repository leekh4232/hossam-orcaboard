// 「불편한 점 보내기」의 GitHub 로그인(기기 로그인)과 이슈 등록.
// 여러 Hossam 앱이 같은 규격을 쓴다: https://github.com/leekh4232/hossam-repo-sync/blob/main/docs/feedback-spec.md
// 토큰과 device_code는 오류 문구·기록·화면에 넣지 않는다. 화면에 가는 글은 여기서 만든 것과 GitHub의 message뿐이다
import type { SecretStore } from './credential'
import { tr, words } from '../panel/i18n.js'

/** 모든 Hossam 앱이 함께 쓰는 GitHub App의 Client ID(공개해도 되는 값) */
const CLIENT_ID = 'Iv23li9tblDqvQfLGF2q'
const REPO = 'leekh4232/hossam-orcaboard'
export const ISSUES_PAGE = `https://github.com/${REPO}/issues`
export const REVOKE_PAGE = 'https://github.com/settings/apps/authorizations'
const ISSUES_URL = `https://api.github.com/repos/${REPO}/issues`
const DEVICE_URL = 'https://github.com/login/device/code'
const TOKEN_URL = 'https://github.com/login/oauth/access_token'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const TIMEOUT_MS = 30_000
/** 만료되기 5분 전부터 갱신한다 */
const REFRESH_EARLY_MS = 5 * 60_000

/**
 * failed: 등록되지 않은 것이 확실함. unknown: 보냈지만 등록됐는지 모름(자동으로 다시 보내면 안 됨).
 * unreachable: 로그인 서버가 잠시 답하지 못함. unauthorized: 토큰이 더는 통하지 않음(401)
 */
type Kind = 'failed' | 'unknown' | 'cancelled' | 'unreachable' | 'unauthorized'

/** message는 화면에 그대로 보인다 */
export class FeedbackError extends Error {
  kind: Kind
  constructor(kind: Kind, message: string) {
    super(message)
    this.kind = kind
  }
}

export type Issue = { number: number; url: string }
/** 사용자가 브라우저에 입력할 코드. device_code는 여기에 넣지 않는다 */
export type DeviceCode = { userCode: string; url: string }

// ── 통신 ─────────────────────────────────────────────────

export type Answer = { status: number; header: (name: string) => string | null; text: string }
/** 응답을 받지 못하면 던진다. 요청이 나가기 전에 실패한 것이 확실하면 NotConnected */
export type Post = (url: string, body: string, headers: Record<string, string>) => Promise<Answer>

export class NotConnected extends Error {}

/** 연결하기 전에 실패했다는 오류 이름(앞 둘은 Bun, 나머지는 Node). 여기에 없으면 보냈을 수도 있다고 본다 */
const BEFORE_CONNECT = ['ConnectionRefused', 'FailedToOpenSocket', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']

export const post: Post = async (url, body, headers) => {
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      body,
      headers: { 'User-Agent': 'hossam-orcaboard', ...headers },
      // 다른 주소로 넘어가면 토큰이 든 머리글까지 그 주소로 간다
      redirect: 'manual',
      // Bun은 다시 쓰던 연결이 끊기면 요청을 스스로 다시 보낼 수 있다. 이슈가 두 개 생기지 않게 늘 새 연결을 쓴다
      keepalive: false,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (error) {
    const { code, cause } = error as { code?: string; cause?: { code?: string } }
    if (BEFORE_CONNECT.includes(code ?? cause?.code ?? '')) throw new NotConnected()
    throw new Error(tr`응답 없음`)
  }
  // 본문을 읽지 못해도 상태 코드로 까닭을 안다
  return { status: response.status, header: (name) => response.headers.get(name), text: await response.text().catch(() => '') }
}

type Json = Record<string, unknown>

function parseJson(text: string): Json {
  try {
    const data = JSON.parse(text)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

/** 로그인 서버에 묻는다. GitHub은 실패도 {"error": …}로 답하므로 그대로 돌려준다 */
async function askLogin(send: Post, url: string, fields: Record<string, string>): Promise<Json> {
  let answer: Answer
  try {
    answer = await send(url, new URLSearchParams({ client_id: CLIENT_ID, ...fields }).toString(), {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    })
  } catch {
    throw new FeedbackError('unreachable', tr`GitHub에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 보내세요.`)
  }
  const { status } = answer
  if (status === 429 || status >= 500) throw new FeedbackError('unreachable', tr`GitHub 로그인이 잠시 되지 않습니다(HTTP ${status}). 조금 뒤에 다시 보내세요.`)
  const data = parseJson(answer.text)
  if (status !== 200 && !data.error) throw new FeedbackError('failed', tr`GitHub 로그인을 하지 못했습니다(HTTP ${status}).`)
  return data
}

const LOGIN_ERRORS: Record<string, string> = words({
  expired_token: '로그인 코드의 시간이 지났습니다. 다시 보내면 새 코드를 받습니다.',
  access_denied: 'GitHub에서 로그인을 취소했습니다. 다시 보내면 새 코드를 받습니다.',
  device_flow_disabled: '이 앱의 GitHub 로그인이 꺼져 있습니다. 앱을 만든 사람이 설정을 고쳐야 합니다.',
  incorrect_client_credentials: '이 앱의 GitHub 로그인 설정이 맞지 않습니다. 앱을 만든 사람이 고쳐야 합니다.'
})

function loginError(error: unknown): FeedbackError {
  const name = typeof error === 'string' ? error : ''
  return new FeedbackError('failed', LOGIN_ERRORS[name] ?? tr`GitHub 로그인에 실패했습니다${name && `(${name})`}.`)
}

// ── 보내기 한 번 ─────────────────────────────────────────

/** 보내기 한 번의 취소와 전송. 등록 요청을 보내기 시작하면 취소할 수 없고, 취소하면 보내기 시작할 수 없다 */
export type Job = {
  /** 취소했으면 true. 이미 보내기 시작했으면 false */
  cancel(): boolean
  /** 취소됐으면 던진다 */
  check(): void
  wait(ms: number): Promise<void>
  posting(): boolean
  startPost(): void
  /** 401로 거절돼 다시 로그인한다. 다시 취소할 수 있다 */
  stopPost(): void
}

export function createJob(pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))): Job {
  let cancelled = false
  let posting = false
  let stop: () => void = () => undefined
  const stopped = new Promise<void>((resolve) => (stop = resolve))
  const check = () => {
    if (cancelled) throw new FeedbackError('cancelled', tr`취소했습니다.`)
  }
  return {
    cancel() {
      if (posting) return false
      cancelled = true
      stop()
      return true
    },
    check,
    async wait(ms) {
      await Promise.race([pause(ms), stopped])
      check()
    },
    posting: () => posting,
    startPost() {
      check()
      posting = true
    },
    stopPost() {
      posting = false
    }
  }
}

// ── 로그인 ───────────────────────────────────────────────

/** 시각은 ms. until이 0이면 만료 없음 */
type Tokens = { access: string; accessUntil: number; refresh: string; refreshUntil: number }

function readTokens(data: Json, now: number): Tokens | null {
  if (typeof data.access_token !== 'string' || !data.access_token) return null
  const until = (seconds: unknown) => (Number(seconds) ? now + Number(seconds) * 1000 : 0)
  return {
    access: data.access_token,
    accessUntil: until(data.expires_in),
    refresh: typeof data.refresh_token === 'string' ? data.refresh_token : '',
    refreshUntil: until(data.refresh_token_expires_in)
  }
}

function readStored(text: string | null): Tokens | null {
  const { access, accessUntil, refresh, refreshUntil } = parseJson(text ?? '')
  if (typeof access !== 'string' || typeof refresh !== 'string') return null
  if (typeof accessUntil !== 'number' || typeof refreshUntil !== 'number') return null
  return { access, accessUntil, refresh, refreshUntil }
}

export type Account = {
  signedIn(): Promise<boolean>
  /** false면 저장소에 두지 못해 켜 둔 동안만 기억한다 */
  saved(): boolean
  /** 쓸 수 있는 토큰. 만료가 가까우면 갱신한다. 로그인해야 하면 null */
  token(): Promise<string | null>
  /** 기기 로그인. 코드를 onCode로 넘기고 사용자가 브라우저에서 마칠 때까지 기다린다 */
  signIn(job: Job, onCode: (code: DeviceCode) => void): Promise<string>
  /** 이 컴퓨터의 로그인 정보를 지운다. 저장소에서 지우지 못하면 던진다 */
  signOut(): Promise<void>
  /** 서버가 받지 않는 토큰을 버린다 */
  expire(): Promise<void>
}

export function createAccount(store: SecretStore, send: Post, now: () => number = Date.now): Account {
  let tokens: Tokens | null = null
  let saved = true
  let last: Promise<unknown> = Promise.resolve()

  /** 한 번에 하나만 한다. 갱신을 겹쳐 하면 한쪽의 새 토큰이 무효가 된다 */
  function alone<T>(work: () => Promise<T>): Promise<T> {
    const run = last.then(work)
    last = run.catch(() => undefined)
    return run
  }
  const alive = (until: number, early = 0) => !until || now() < until - early
  // 접근을 거부했거나 읽을 수 없는 값이면 다시 로그인한다
  const load = async () => (tokens ??= await store.load().then(readStored, () => null))

  /** 새 토큰으로 바로 바꿔 둔다. null이면 버린다 */
  async function keep(next: Tokens | null) {
    tokens = next
    saved = true
    if (next) {
      try {
        return await store.save(JSON.stringify(next))
      } catch {
        saved = false
      }
    }
    // 무효가 된 옛 토큰을 남기지 않는다
    await store.delete().catch(() => undefined)
  }

  return {
    signedIn: () => alone(async () => (await load()) !== null),
    saved: () => saved,
    token: () =>
      alone(async () => {
        const held = await load()
        if (!held) return null
        if (alive(held.accessUntil, REFRESH_EARLY_MS)) return held.access
        const fresh =
          held.refresh && alive(held.refreshUntil)
            ? readTokens(await askLogin(send, TOKEN_URL, { grant_type: 'refresh_token', refresh_token: held.refresh }), now())
            : null
        await keep(fresh)
        return fresh?.access ?? null
      }),
    async signIn(job, onCode) {
      const start = await askLogin(send, DEVICE_URL, {})
      job.check()
      const { device_code: deviceCode, user_code: userCode, verification_uri: url } = start
      if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof url !== 'string' || !url.startsWith('https://github.com/')) throw loginError(start.error)
      const deadline = now() + (Number(start.expires_in) || 900) * 1000
      let interval = Number(start.interval) || 5
      onCode({ userCode, url })
      for (;;) {
        await job.wait(interval * 1000)
        if (now() >= deadline) throw loginError('expired_token')
        let answer: Json
        try {
          answer = await askLogin(send, TOKEN_URL, { device_code: deviceCode, grant_type: DEVICE_GRANT })
        } catch (error) {
          if (!(error instanceof FeedbackError) || error.kind !== 'unreachable') throw error
          // 잠깐 끊긴 것일 수 있어 코드가 만료될 때까지 천천히 다시 묻는다
          interval += 5
          continue
        }
        // 취소한 뒤에 도착한 토큰은 두지 않는다
        job.check()
        const got = readTokens(answer, now())
        if (got) {
          await alone(() => keep(got))
          return got.access
        }
        if (answer.error === 'slow_down') interval = Math.max(interval + 5, Number(answer.interval) || 0)
        else if (answer.error !== 'authorization_pending') throw loginError(answer.error)
      }
    },
    signOut: () =>
      alone(async () => {
        tokens = null
        saved = true
        await store.delete()
      }),
    expire: () => alone(() => keep(null))
  }
}

// ── 이슈 등록 ────────────────────────────────────────────

const REASONS: Record<number, string> = words({
  403: '이 계정으로는 이슈를 등록할 수 없다고 GitHub이 답했습니다. 앱의 권한이나 저장소·계정의 제한 때문일 수 있습니다',
  404: '저장소를 찾지 못했거나, 이 로그인으로는 그 저장소에 이슈를 등록할 수 없습니다',
  410: '이 저장소는 지금 이슈를 받지 않습니다',
  422: 'GitHub이 제목이나 내용을 받지 않았습니다'
})

export async function createIssue(send: Post, token: string, title: string, body: string): Promise<Issue> {
  const unknown = new FeedbackError('unknown', tr`GitHub의 응답을 받지 못해 등록됐는지 알 수 없습니다.`)
  let answer: Answer
  try {
    answer = await send(ISSUES_URL, JSON.stringify({ title, body }), {
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2026-03-10',
      Authorization: `Bearer ${token}`
    })
  } catch (error) {
    if (error instanceof NotConnected) throw new FeedbackError('failed', tr`GitHub에 연결하지 못해 보내지 못했습니다. 인터넷 연결을 확인한 뒤 다시 보내세요.`)
    throw unknown
  }
  const { status, header } = answer
  const data = parseJson(answer.text)
  if (status < 300) {
    const { number, html_url: url } = data
    if (typeof number !== 'number' || typeof url !== 'string' || !url.startsWith('https://github.com/')) throw unknown
    return { number, url }
  }
  // 등록한 뒤에 응답만 실패했을 수 있다
  if (status >= 500) throw unknown
  if (status === 401) throw new FeedbackError('unauthorized', tr`GitHub이 로그인을 받지 않았습니다. 로그아웃한 뒤 다시 보내세요.`)
  const limited = status === 429 || (status === 403 && (header('retry-after') !== null || header('x-ratelimit-remaining') === '0'))
  const reason = limited ? tr`짧은 시간에 요청이 많아 GitHub이 잠시 막았습니다. 조금 뒤에 다시 보내세요` : (REASONS[status] ?? tr`GitHub이 요청을 받지 않았습니다`)
  const message = typeof data.message === 'string' ? data.message.slice(0, 300) : ''
  throw new FeedbackError('failed', `${reason}(HTTP ${status}).${message && tr` GitHub의 답: ${message}`}`)
}
