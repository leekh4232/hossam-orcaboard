// 「불편한 점 보내기」: 패널의 입력창에서 쓴 글을 이 저장소의 GitHub 이슈로 등록한다. 로그인과 등록은 github.ts가 한다.
// 사이드바 탭을 바꾸면 패널이 닫히므로 보내기는 worker가 맡고, 다시 연 패널은 지금 상태를 받아 이어서 보인다.
// 패널에는 토큰과 device_code를 보내지 않는다
import type { Busy } from './busy'
import { createIssue, createJob, FeedbackError, ISSUES_PAGE, REVOKE_PAGE, type Account, type DeviceCode, type Issue, type Job, type Post } from './github'
import { tr } from '../panel/i18n.js'

export const DRAFT_KEY = 'feedbackDraft'
/** Orca는 한동안 요청이 없는 worker를 멈춘다. 로그인을 기다리는 동안 이 간격으로 저장소를 읽어 켜 둔다 */
const AWAKE_MS = 60_000

/** uncertain은 앞서 보냈지만 등록됐는지 모르는 글 */
export type Draft = { title: string; body: string; uncertain: boolean }

export type FeedbackResult =
  | { kind: 'sent'; issue: Issue }
  | { kind: 'failed' | 'unknown'; message: string }
  /** removed가 false면 자격 증명 저장소에서 지우지 못함 */
  | { kind: 'signedOut'; removed: boolean }

export type FeedbackState = {
  phase: 'idle' | 'checking' | 'login' | 'posting'
  /** 로그인하는 동안 보일 코드. opened가 false면 브라우저를 열지 못함 */
  code: (DeviceCode & { opened: boolean }) | null
  /** 아직 확인하지 않았으면 null */
  signedIn: boolean | null
  /** false면 앱을 끄면 로그아웃된다 */
  saved: boolean
  draft: Draft
  result: FeedbackResult | null
  /** 이슈에 함께 보내는 정보 한 줄 */
  about: string
  /** 플러그인이 도는 컴퓨터 이름. 브라우저는 이 컴퓨터에서 열린다 */
  computer: string
}

export type FeedbackPage = 'issue' | 'issues' | 'revoke' | 'login'

export type FeedbackDeps = {
  account: Account
  send: Post
  storage: { get(key: string): Promise<unknown>; set(key: string, value: Draft): Promise<unknown>; delete(key: string): Promise<unknown> }
  about: () => Promise<string>
  computer: () => Promise<string>
  openUrl: (url: string) => Promise<void>
  copy: (text: string) => Promise<void>
  busy: Pick<Busy, 'run'>
  /** 상태가 바뀔 때마다 패널에 알린다 */
  changed: (state: FeedbackState) => void
  newJob?: () => Job
}

const EMPTY: Draft = { title: '', body: '', uncertain: false }

function readDraft(value: unknown): Draft {
  const { title, body, uncertain } = (value ?? {}) as Partial<Draft>
  return { title: typeof title === 'string' ? title : '', body: typeof body === 'string' ? body : '', uncertain: uncertain === true }
}

/** 이슈 본문. about 말고는 아무것도 붙이지 않는다 */
export const issueBody = (body: string, about: string) => `${body.trim()}\n\n---\n\n${about}`.trimStart()

export function createFeedback(deps: FeedbackDeps) {
  const { account, storage } = deps
  const state: FeedbackState = { phase: 'idle', code: null, signedIn: null, saved: true, draft: EMPTY, result: null, about: '', computer: '' }
  let job: Job | null = null
  let ready: Promise<void> | null = null

  const show = () => ({ ...state })
  function change(more: Partial<FeedbackState>) {
    Object.assign(state, more)
    deps.changed(show())
  }

  const prepare = () =>
    (ready ??= (async () => {
      const [draft, about, computer] = await Promise.all([storage.get(DRAFT_KEY).catch(() => null), deps.about(), deps.computer()])
      Object.assign(state, { draft: readDraft(draft), about, computer })
    })())

  /** 저장하지 못해도 글은 메모리와 입력 칸에 남아 있으므로 막지 않는다 */
  async function keepDraft(draft: Draft) {
    state.draft = draft
    const blank = !draft.title.trim() && !draft.body.trim()
    await (blank ? storage.delete(DRAFT_KEY) : storage.set(DRAFT_KEY, draft)).catch(() => undefined)
  }

  // 자격 증명 저장소는 사용자에게 접근 허용을 물으며 오래 걸릴 수 있어 화면을 기다리게 하지 않는다
  const checkAccount = () => void account.signedIn().then((signedIn) => change({ signedIn, saved: account.saved() }))

  async function openLogin(mine: Job, code: DeviceCode) {
    const opened = await deps.openUrl(code.url).then(
      () => true,
      () => false
    )
    if (job === mine && state.code) change({ code: { ...code, opened } })
  }

  /** 로그인이 필요하면 이어서 하고 이슈를 등록한다 */
  async function register(mine: Job, draft: Draft): Promise<Issue> {
    const onCode = (code: DeviceCode) => {
      change({ phase: 'login', code: { ...code, opened: true } })
      void openLogin(mine, code)
    }
    let token = await account.token()
    let signedInNow = false
    for (;;) {
      if (token === null) {
        token = await account.signIn(mine, onCode)
        signedInNow = true
      }
      mine.startPost()
      change({ phase: 'posting', code: null })
      // 응답을 받기 전에 꺼져도 다음에 「이미 등록됐을 수 있음」을 알 수 있게 먼저 적어 둔다
      await keepDraft({ ...draft, uncertain: true })
      try {
        return await createIssue(deps.send, token, draft.title.trim(), issueBody(draft.body, state.about))
      } catch (error) {
        if (!(error instanceof FeedbackError) || error.kind === 'unknown') throw error
        // 등록되지 않은 것이 확실하므로 보내기 전 표시로 되돌린다. 앞선 전송의 uncertain은 draft에 그대로 있다
        await keepDraft(draft)
        if (error.kind !== 'unauthorized' || signedInNow) throw error
        await account.expire()
        token = null
        mine.stopPost()
        change({ phase: 'checking' })
      }
    }
  }

  /** 예상하지 못한 오류의 글에는 토큰이 섞일 수 있어 보이지 않는다 */
  function failure(error: unknown, posting: boolean): FeedbackResult {
    if (error instanceof FeedbackError) return { kind: error.kind === 'unknown' ? 'unknown' : 'failed', message: error.message }
    return posting
      ? { kind: 'unknown', message: tr`보내는 중에 예상하지 못한 오류가 났습니다.` }
      : { kind: 'failed', message: tr`예상하지 못한 오류로 보내지 못했습니다.` }
  }

  async function run(mine: Job, draft: Draft) {
    const waker = setInterval(() => void storage.get(DRAFT_KEY).catch(() => undefined), AWAKE_MS)
    let result: FeedbackResult
    try {
      result = { kind: 'sent', issue: await register(mine, draft) }
      await keepDraft(EMPTY)
    } catch (error) {
      result = failure(error, mine.posting())
    } finally {
      clearInterval(waker)
    }
    // 취소한 뒤에 늦게 끝난 것은 화면에 보이지 않는다
    if (job !== mine) return
    job = null
    change({ phase: 'idle', code: null, result })
    checkAccount()
  }

  /** 진행 중인 보내기를 취소한다. 이미 보내기 시작했으면 false */
  function stop(): boolean {
    if (job && !job.cancel()) return false
    job = null
    return true
  }

  return {
    /** 지금 상태. 저장소와 로그인은 읽지 않는다(패널이 켜질 때 부름) */
    read: show,
    /** 입력창을 엶: 쓰던 글과 로그인 상태를 읽는다 */
    async open() {
      await prepare()
      checkAccount()
      return show()
    },
    async draft(title: string, body: string) {
      await prepare()
      if (!job) await keepDraft({ ...state.draft, title, body })
      return null
    },
    /** 보내기를 시작하고 바로 답한다. 진행과 결과는 changed로 알린다 */
    async send(title: string, body: string, again: boolean) {
      await prepare()
      if (job) return null
      if (!title.trim()) throw new Error(tr`제목을 적어 주세요.`)
      if (state.draft.uncertain && !again) throw new Error(tr`앞서 보낸 글이 이미 등록됐을 수 있습니다. 이슈 목록을 먼저 확인해 주세요.`)
      const mine = (job = (deps.newJob ?? createJob)())
      const draft = { ...state.draft, title, body }
      change({ phase: 'checking', result: null, draft })
      void keepDraft(draft)
        // 플러그인 업데이트가 worker를 다시 켜면 결과를 잃으므로 끝날 때까지 미루게 한다
        .then(() => deps.busy.run(() => run(mine, draft)))
        .catch((error: Error) => {
          // 업데이트를 설치하는 중이라 시작하지 못함
          if (job !== mine) return
          job = null
          change({ phase: 'idle', result: { kind: 'failed', message: error.message } })
        })
      return null
    },
    cancel() {
      if (job && stop()) change({ phase: 'idle', code: null, result: { kind: 'failed', message: tr`취소했습니다.` } })
      return show()
    },
    /** 입력창을 닫음: 로그인 중이면 취소하고 지난 결과를 지운다. 보내는 중이면 그대로 둔다 */
    close() {
      if (stop()) Object.assign(state, { phase: 'idle', code: null, result: null })
      return show()
    },
    /** 「등록됐으니 글 지우기」 */
    async clear() {
      if (!job) {
        await keepDraft(EMPTY)
        change({ result: null })
      }
      return show()
    },
    async signOut() {
      if (job) return show()
      const removed = await account.signOut().then(
        () => true,
        () => false
      )
      change({ signedIn: false, saved: true, result: { kind: 'signedOut', removed } })
      return show()
    },
    /** 정해 둔 페이지만 연다. 패널이 주소를 보내지 않는다 */
    async visit(page: FeedbackPage) {
      const sent = state.result?.kind === 'sent' ? state.result.issue.url : ISSUES_PAGE
      const url = { issue: sent, issues: ISSUES_PAGE, revoke: REVOKE_PAGE, login: state.code?.url }[page]
      if (!url) return null
      await deps.openUrl(url).catch(() => {
        throw new Error(tr`브라우저를 열지 못했습니다. 이 주소를 직접 열어 주세요: ${url}`)
      })
      return null
    },
    async copy() {
      if (state.code) await deps.copy(state.code.userCode)
      return null
    }
  }
}
