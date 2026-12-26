import type { OfficeProfile } from './profile'
// 시험과 check 시나리오가 함께 쓰는 가짜 Orca 응답. 실제 봇·프로젝트 이름은 넣지 않는다.
import type { Entry, Fs } from './backupfs'
import { createRun, type Run } from './cli'

export const NOW = Date.UTC(2026, 11, 15, 6, 0, 0)
const H = 3_600_000

export const CLI_ANSWERS: Record<string, unknown> = {
  'repo list': {
    repos: [
      { id: 'r-old', path: '/home/me/workspace/old-notes', displayName: 'old-notes', kind: 'git', addedAt: NOW - 200 * H },
      { id: 'r-busy', path: '/home/me/workspace/busy-app', displayName: 'busy-app', kind: 'git', addedAt: NOW - 200 * H },
      { id: 'r-hidden', path: '/home/me/workspace/archive', displayName: 'archive', kind: 'folder', addedAt: NOW - 300 * H, hiddenAt: NOW - 50 * H }
    ]
  },
  'worktree list': {
    worktrees: [
      { id: 'r-old::/home/me/workspace/old-notes', repoId: 'r-old', projectId: 'repo:r-old', path: '/home/me/workspace/old-notes', lastActivityAt: NOW - 40 * H, isMainWorktree: true, linkedItems: [] },
      { id: 'r-busy::/home/me/workspace/busy-app', repoId: 'r-busy', projectId: 'repo:r-busy', path: '/home/me/workspace/busy-app', lastActivityAt: NOW - 30 * H, isMainWorktree: true, linkedItems: [] }
    ]
  },
  'worktree ps': { worktrees: [{ worktreeId: 'r-busy::/home/me/orca/busy-app/w1', repoId: 'r-busy', status: 'working', liveTerminalCount: 1 }] },
  'orchestration worker-list': {
    workers: [
      { workspace: 'r-busy::/home/me/orca/busy-app/w1', liveness: 'live', host: 'local' },
      { workspace: 'r-old::/x', liveness: 'exited', host: 'local' }
    ]
  },
  'automations list': {
    automations: [
      { id: 'a1', name: '작업일지 검토', agentId: 'codex', enabled: true, projectId: '', workspaceId: 'folder:f1', bot: { botId: 'b1', runsIn: 'new', agentSetup: { agent: 'codex' } } }
    ]
  },
  'bot list': {
    bots: [
      { id: 'b1', name: '비서실장', agent: 'codex' },
      { id: 'b2', name: '개발팀장', agent: 'claude' }
    ]
  },
  'account list': {
    rateLimits: {
      claude: { session: { usedPercent: 34, resetsAt: NOW + 2 * H }, weekly: { usedPercent: 81, resetsAt: NOW + 30 * H } },
      codex: { session: { usedPercent: 84, resetsAt: NOW + H }, weekly: { usedPercent: 22, resetsAt: NOW + 90 * H } }
    }
  },
  'project setups': { setups: [{ id: 'r-old', repoId: 'r-old', hostId: 'local' }] },
  'agent models': {
    agent: 'claude',
    origin: 'probe',
    fetchedAt: NOW,
    models: [
      { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true, efforts: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: [{ value: 'low' }, { value: 'high' }] },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: [{ value: 'medium' }, { value: 'high' }] }
    ]
  },
  'bot memory': { forgot: true },
  'plugin list': { plugins: [{ pluginKey: 'local.hossam-office-manager' }] }
}

/** 허용 목록을 거치는 가짜 run. 부른 명령을 calls에 남긴다. 답이 함수면 인자를 넘겨 부른다. automations edit는 show 답을 바꿈 */
export function fakeOrca(answers: Record<string, unknown> = CLI_ANSWERS): { run: Run; calls: string[][] } {
  const calls: string[][] = []
  const autos = new Map<string, { [key: string]: unknown; bot?: { agentSetup?: unknown } }>(
    ((answers['automations list'] as { automations: { id: string }[] }).automations ?? []).map((a) => [a.id, structuredClone(a)])
  )
  const run = createRun(async (args) => {
    calls.push(args)
    const key = args.slice(0, 2).join(' ')
    if (key === 'repo add') return { repo: { id: args[3] === '/home/me/workspace/old-notes' ? 'r-old' : 'r-new' } }
    if (key === 'automations show') return { automation: autos.get(args[2]) }
    if (key === 'automations list') return { automations: [...autos.values()] }
    if (key === 'automations edit') {
      const auto = autos.get(args[2])!
      const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
      const agent = flag('--agent')
      // 실제 Orca와 같은 모양: launch.model, launch.options.effort. 같은 AI면 적지 않은 값이 남는다
      type Launch = { model?: string; options?: { effort?: string } }
      const setup = auto.bot?.agentSetup as { agent?: string; launch?: Launch } | undefined
      const launch: Launch = structuredClone((agent === setup?.agent && setup?.launch) || {})
      if (flag('--model')) launch.model = flag('--model')!
      if (flag('--effort')) launch.options = { effort: flag('--effort')! }
      auto.bot = { ...auto.bot, agentSetup: agent && agent !== 'bot' ? { agent, launch } : {} }
      auto.agentId = agent && agent !== 'bot' ? agent : 'codex'
      return { automation: auto }
    }
    const answer = answers[key]
    return (typeof answer === 'function' ? answer(args) : answer) ?? {}
  })
  return { run, calls }
}

/** 시험 자료는 / 경로로 적으므로, 윈도우에서 코드가 \\로 이은 경로를 맞춘다 */
export const slash = (path: string) => path.replace(/\\/g, '/')

/** 첫 인자가 경로인 가짜 파일 함수들을 slash를 거쳐 부르게 한다 */
export function slashed<T extends Record<string, any>>(fs: T): T {
  return Object.fromEntries(Object.entries(fs).map(([name, run]) => [name, (path: string, ...rest: unknown[]) => run(slash(path), ...rest)])) as T
}

// 패널 시험·check용 워커 답(워커를 거치지 않고 화면만 볼 때)
/** 글 파일만 담는 메모리 Fs. files 맵을 그대로 쓰므로 시험이 내용을 바로 보고 고칠 수 있음 */
export function memoryFs(files: Map<string, string>, dirs: Set<string> = new Set(), locked: string[] = [], executables: Set<string> = new Set()): Fs {
  const enc = new TextEncoder()
  const dec = new TextDecoder('utf-8', { fatal: true })
  // 글로 돌아오지 않는 내용(zip 등)은 따로 둠. files에는 글 파일만 보임
  const bins = new Map<string, Uint8Array>()
  const keys = () => [...files.keys(), ...bins.keys()]
  const has = (p: string) => files.has(p) || bins.has(p)
  const isDir = (p: string) => dirs.has(p) || [...keys(), ...dirs].some((k) => k.startsWith(p + '/'))
  const get = (p: string) => bins.get(p) ?? (files.has(p) ? enc.encode(files.get(p)!) : null)
  const put = (p: string, data: Uint8Array) => {
    let text: string | null = null
    try {
      text = dec.decode(data)
      const back = enc.encode(text)
      if (back.length !== data.length || back.some((b, i) => b !== data[i])) text = null
    } catch {}
    if (text === null) {
      files.delete(p)
      bins.set(p, data.slice())
    } else {
      bins.delete(p)
      files.set(p, text)
    }
  }
  return slashed({
    async list(dir) {
      const out = new Map<string, Entry>()
      for (const key of [...keys(), ...dirs]) {
        if (!key.startsWith(dir + '/')) continue
        const [name, ...rest] = key.slice(dir.length + 1).split('/')
        if (!out.has(name)) out.set(name, { name, kind: rest.length || dirs.has(key) ? 'dir' : 'file' })
      }
      return [...out.values()]
    },
    async read(path) {
      return get(path)
    },
    async write(path, data, executable) {
      put(path, data)
      if (executable) executables.add(path)
    },
    async executable(path) {
      return executables.has(path)
    },
    async mkdirNew(path) {
      if (has(path) || isDir(path)) throw new Error(`EEXIST ${path}`)
      dirs.add(path)
    },
    async lock(dir) {
      locked.push(dir)
    },
    async real(path) {
      return has(path) || isDir(path) ? path : null
    },
    async writeNew(path, data) {
      if (has(path) || isDir(path)) throw new Error(`EEXIST ${path}`)
      put(path, data)
    },
    async size(path) {
      return get(path)?.length ?? null
    },
    async readPart(path, start, length) {
      const data = get(path)
      if (!data) throw new Error(`ENOENT ${path}`)
      return data.slice(start, start + length)
    }
  })
}

/** 시험용 지침 문안과 조직 정책(guides.json 모양). 실제 사람의 지침이 아님 */
export const TEST_PROFILE: OfficeProfile = {
  sections: [
    { title: '보고', chief: ['전달을 마치면 주인에게 알림'], member: ['결과를 직접 보고함'] },
    { title: '워커', chief: [], member: ['새 워커는 Claude를 먼저 씀', '5시간 {warn5h}% 이상이거나 주간 {warnWeekly}% 이상이면 미룸'] }
  ],
  policy: { notes: ['자동화는 켜기 전에 주인이 확인함'] }
}
