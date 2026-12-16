// orca CLI는 이 파일에서만 부른다. 허용 목록에 없는 명령은 실행하지 않는다.
// 파일·워크트리·저장소·자동화를 지우는 명령(worktree rm, repo delete, automations remove, gh …)은 목록에 없다.
// 봇 도구 빼기(bot tools rm)는 봇 상세에서 주인이 고른 도구에만 연다(0.8.0, 아래 TOOL_WRITES).
import { execFile } from 'node:child_process'
import { findCli } from '../cli'

/** 읽기만 하는 명령 */
export const READ_COMMANDS = [
  'bot list',
  'automations list',
  'automations show',
  'repo list',
  'worktree list',
  'worktree ps',
  'orchestration worker-list',
  'account list',
  'project setups',
  'plugin list',
  // 처음 부를 때 AI 쪽에 임시 세션을 열 수 있어 결과를 저장해 두고 「새로 받기」를 누를 때만 다시 부름
  'agent models',
  // 0.3.0 백업: Orca 버전, MCP 서버·봇 도구 이름과 주소, 구글 연결 계정 이름
  'status',
  'mcp list',
  'bot tools',
  'google status'
] as const

/** 읽기 명령인데 뒤에 하위 명령이 붙으면 쓰기가 되는 것(bot tools add|rm|connect) */
const READ_ONLY_EXACT = new Set(['bot tools', 'google status', 'mcp list', 'status'])

/** 기록을 남기고 되돌릴 수 있는 쓰기 명령 */
export const WRITE_COMMANDS = ['repo hide', 'repo unhide', 'plugin open'] as const

export type Purpose = 'avatar' | 'unregister' | 'reregister' | 'register' | 'bot' | 'automation' | 'restore' | 'memory-undo' | 'memory' | 'cleanup' | 'open-bot' | 'look-around' | 'tools' | 'sync'

/**
 * 정해진 적용 경로에서만 여는 쓰기 명령과, 그 경로에서 받는 인자.
 * 인자 목록에 없는 --옵션이 섞이면 막는다(예: automations edit --disabled·--prompt)
 */
export const GUARDED_COMMANDS: Record<string, { purposes: Purpose[]; flags: string[] }> = {
  'project setup-delete': { purposes: ['unregister'], flags: ['--setup', '--force'] },
  'repo add': { purposes: ['register', 'reregister'], flags: ['--path', '--kind'] },
  'bot set': { purposes: ['bot'], flags: ['--bot', '--model', '--effort'] },
  'automations edit': { purposes: ['automation'], flags: ['--agent', '--model', '--effort'] },
  // 0.3.0 복원: 봇 자동화를 꺼진 상태로만 만듦(--disabled 필수)
  'automations create': {
    purposes: ['restore'],
    flags: ['--bot', '--name', '--trigger', '--timezone', '--prompt', '--agent', '--model', '--effort', '--runs-in', '--results-to', '--disabled']
  },
  // 0.3.0 복원 되돌리기: MEMORY.md에 더한 줄은 Orca 명령으로만 뺌(다른 방법으로 지운 줄은 Orca가 되살림)
  // 0.8.0 봇 상세에서 주인이 고른 MEMORY.md 줄 지우기도 같은 명령
  'bot memory': { purposes: ['memory-undo', 'memory'], flags: ['--bot', '--fact'] },
  // 0.9.0 동기화의 Google Drive(Orca 연결) 저장 위치. 읽기·폴더 만들기·올리기만(지우기·옮기기·공유는 열지 않음)
  'drive list': { purposes: ['sync'], flags: ['--limit', '--page'] },
  'drive read': { purposes: ['sync'], flags: ['--download', '--out'] },
  'drive mkdir': { purposes: ['sync'], flags: ['--in'] },
  'drive upload': { purposes: ['sync'], flags: ['--folder'] },
  // 0.8.0 봇 상세의 둘러보기 바꾸기
  'bot look-around': { purposes: ['look-around'], flags: ['--bot', '--on', '--off', '--every', '--weekdays-only', '--every-day', '--focus'] },
  // 0.3.0 워커 정리: 끝난 워커 터미널 해제와 워크스페이스 상태 바꾸기(파일은 그대로)
  'orchestration worker-release': { purposes: ['cleanup'], flags: ['--dispatch'] },
  'worktree set': { purposes: ['cleanup'], flags: ['--worktree', '--workspace-status'] },
  // 0.5.0 「Orca에서 열기」(옛 「상세 설정」): 봇 대화 목록을 읽고 Home 대화 탭을 앞에 띄움(Orca에 봇 설정만 여는 주소가 없어 봇 화면을 엶)
  'bot chats': { purposes: ['open-bot'], flags: ['--bot', '--focus'] },
  // 0.9.1 원격 봇 그림: 이 플러그인 자신의 기록만 읽음(다른 플러그인 key는 막음, 아래 ownPluginKey)
  'plugin logs': { purposes: ['avatar'], flags: ['--environment'] }
}

/** 0.9.1 `plugin logs`로 읽어도 되는 key(실행 중인 자기 설치의 것). 정하기 전이면 막는다 */
let ownPluginKey: string | null = null
export function allowOwnLogs(key: string | null): void {
  ownPluginKey = key
}

const PURPOSE_LABEL: Record<string, string> = {
  'project setup-delete': '등록 해제',
  'repo add': '새 폴더 등록·등록 해제 되돌리기',
  'bot set': '봇 모델·강도 적용',
  'automations edit': '자동화 AI 적용',
  'automations create': '백업 복원(꺼진 자동화 만들기)',
  'bot memory': '복원 되돌리기나 봇 상세의 MEMORY.md 줄 지우기',
  'bot look-around': '봇 상세의 둘러보기 바꾸기',
  'orchestration worker-release': '워커 정리',
  'worktree set': '워커 정리',
  'bot chats': '봇 화면 열기',
  'plugin logs': '원격 봇 그림 읽기',
  'drive list': '동기화(Google Drive)',
  'drive read': '동기화(Google Drive)',
  'drive mkdir': '동기화(Google Drive)',
  'drive upload': '동기화(Google Drive)'
}

/** 봇 상세의 도구 더하기·빼기(bot tools add|rm). 읽기 명령 bot tools 뒤에 붙는 하위 명령이라 따로 본다 */
const TOOL_WRITES = new Set(['add', 'rm'])

/** 값으로도 받지 않는 인자. 허용된 명령에 섞여 들어와도 막는다 */
const FORBIDDEN_ARGS = new Set(['--delete-branch', '--discard-changes'])

export type RunContext = { purpose?: Purpose; verified?: boolean }
export type Exec = (args: string[]) => Promise<unknown>
export type Run = (args: string[], context?: RunContext) => Promise<unknown>

/** 막아야 하면 까닭, 실행해도 되면 null */
export function refusal(args: readonly string[], context: RunContext = {}): string | null {
  const command = args.slice(0, 2).join(' ')
  const bad = args.find((arg) => FORBIDDEN_ARGS.has(arg))
  if (bad) return `허용하지 않는 인자입니다: ${bad}`
  if (command === 'bot tools' && args[2] !== undefined && TOOL_WRITES.has(args[2])) {
    if (context.purpose !== 'tools') return `봇 상세의 도구 더하기·빼기에서만 부를 수 있습니다: orca bot tools ${args[2]}`
    const flag = args.slice(3).find((arg) => arg.startsWith('--') && !['--bot', '--name'].includes(arg))
    return flag ? `이 동작에서 받지 않는 인자입니다: ${flag}` : null
  }
  const guarded = GUARDED_COMMANDS[command]
  if (guarded) {
    if (!context.purpose || !guarded.purposes.includes(context.purpose)) {
      return `${PURPOSE_LABEL[command]} 동작에서만 부를 수 있습니다: orca ${command}`
    }
    const flag = args.slice(2).find((arg) => arg.startsWith('--') && !guarded.flags.includes(arg))
    if (flag) return `이 동작에서 받지 않는 인자입니다: ${flag}`
    if (command === 'automations create' && (!args.includes('--disabled') || !args.includes('--bot'))) {
      return '복원은 봇 자동화를 꺼진 상태(--disabled)로만 만듭니다.'
    }
    if (command === 'bot chats' && args[2] !== undefined && args[2] !== 'open' && !args[2].startsWith('--')) return '허용 목록에 없는 명령입니다: orca bot chats ' + args[2]
    if (command === 'plugin logs' && (ownPluginKey === null || args[2] !== ownPluginKey)) return '이 플러그인 자신의 기록만 읽을 수 있습니다: orca plugin logs ' + (args[2] ?? '')
    if (command === 'plugin logs' && !(args.length === 3 || (args.length === 5 && args[3] === '--environment'))) return '원격 봇 그림 읽기는 --environment 하나만 받습니다.'
    if (command === 'bot memory' && args[2] !== 'forget') return '허용 목록에 없는 명령입니다: orca bot memory ' + (args[2] ?? '')
    if (command === 'bot look-around' && args[2] !== 'set') return '허용 목록에 없는 명령입니다: orca bot look-around ' + (args[2] ?? '')
    if (command === 'project setup-delete' && context.verified !== true) {
      return '0단계 검증 통과 표시가 없어 등록 해제를 할 수 없습니다.'
    }
    return null
  }
  if ((READ_COMMANDS as readonly string[]).includes(command)) {
    if (READ_ONLY_EXACT.has(command) && args[2] !== undefined && !args[2].startsWith('--')) {
      return `허용 목록에 없는 명령입니다: orca ${command} ${args[2]}`
    }
    return null
  }
  if ((WRITE_COMMANDS as readonly string[]).includes(command)) return null
  return `허용 목록에 없는 명령입니다: orca ${command}`
}

export function createRun(exec: Exec): Run {
  return async (args, context) => {
    const why = refusal(args, context)
    if (why) throw new Error(why)
    return exec(args)
  }
}

const execOrca: Exec = (args) => {
  const cli = findCli()
  const [file, prefix] = cli ? [process.execPath, [cli]] : ['orca', []]
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...prefix, ...args, '--json'],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 30_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        // 실패해도 stdout에 까닭이 JSON으로 온다.
        let answer: { ok?: boolean; result?: unknown; error?: { message?: string } } | null = null
        try {
          answer = JSON.parse(stdout)
        } catch {}
        if (answer?.ok) resolve(answer.result)
        else reject(new Error(answer?.error?.message ?? (stderr.trim() || error?.message || 'orca')))
      }
    )
  })
}

export const runOrca: Run = createRun(execOrca)
