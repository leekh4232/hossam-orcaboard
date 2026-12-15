// orca CLI가 돌려준 자료를 office.json 모양으로 모은다. 순수 함수만 둔다.
// 비밀값(토큰·env·headers·로그인 정보)은 읽어도 옮기지 않는다.
import {
  cleanText,
  stripCredentials,
  toHomePath,
  type BackupAutomation,
  type BackupConnector,
  type BackupPlugin,
  type BackupProject,
  type BackupSettings,
  type BackupTool,
  type Office,
  FORMAT_VERSION
} from './backup'
import type { BotRecords, RawBot } from './org'
import type { RawRepo } from './projects'

export type RawFullAutomation = {
  id: string
  name: string
  prompt?: string
  agentId?: string | null
  enabled?: boolean
  rrule?: string | null
  timezone?: string | null
  workspaceId?: string | null
  bot?: {
    botId?: string
    runsIn?: string
    resultsTo?: string
    agentSetup?: { agent?: string; launch?: { model?: string; options?: { effort?: string } } | null } | null
  } | null
}

export type RawPlugin = { pluginKey: string; name?: string; version?: string; bundled?: boolean; isDev?: boolean; source?: { kind?: string; reference?: string } }
/** mcp list는 transport·url·command를, bot tools는 detail(주소나 실행 파일)·remote를 줌 */
export type RawMcp = { name?: string; transport?: string; url?: string; command?: string; args?: string[]; detail?: string }
export type RawBotTools = { own?: RawMcp[] }
export type RawGoogle = { accounts?: { email?: string; status?: string }[] }
export type RawWorkspace = { worktreeId?: string; path?: string }

export type OfficeInput = {
  home: string
  settings: BackupSettings
  /** 조직 정책 설명(guides.json). 없으면 빈 목록 */
  policy: string[]
  guides: { id: string; title: string; text: string }[]
  bots: RawBot[]
  records: BotRecords | null
  /** 봇 이름 → bots/ 아래 폴더 이름과 담은 파일 */
  botFiles: Map<string, { folder: string; files: string[] }>
  automations: RawFullAutomation[]
  workspaces: RawWorkspace[]
  repos: RawRepo[]
  /** 저장소 경로 → git 원격 주소(자격 정보 뺀 것) */
  remotes: Map<string, string | null>
  plugins: RawPlugin[]
  mcp: RawMcp[]
  botTools: Map<string, RawMcp[]>
  google: RawGoogle | null
}

/** 프롬프트처럼 긴 글에도 비밀값 줄이 섞이면 뺌. 뺀 줄 수를 removed에 더함 */
function clean(text: string, removed: { n: number }): string {
  const c = cleanText(text)
  removed.n += c.removed
  return c.text
}

/** `env A=1 B=2 cmd`처럼 명령에 섞인 환경 변수는 이름만 남기고 값을 뺌(MCP env 값은 담지 않음) */
export function hideEnvValues(command: string): string {
  return command.replace(/(^|\s)([A-Za-z_][A-Za-z0-9_]*)=(?:"[^"]*"|'[^']*'|\S+)/g, '$1$2=<값 뺌>')
}

function tool(bot: string | null, raw: RawMcp): BackupTool {
  // 명령 인자에 토큰이 섞일 수 있어 인자는 비밀값 검사를 거친 것만 붙임
  const args = (raw.args ?? []).filter((a) => !cleanText(a).removed)
  const detail = raw.detail && !cleanText(raw.detail).removed ? raw.detail : undefined
  const url = raw.url ?? (detail && /^https?:\/\//i.test(detail) ? detail : undefined)
  const command = raw.command ?? (detail && !url ? detail : undefined)
  return {
    bot,
    name: raw.name ?? '이름 없음',
    url: url ? stripCredentials(url.split('?')[0]) : null,
    command: command ? hideEnvValues([command, ...args].join(' ')) : null,
    transport: raw.transport ?? (url ? 'http' : command ? 'stdio' : null)
  }
}

export function buildOffice(input: OfficeInput): { office: Office; removed: number } {
  const removed = { n: 0 }
  const names = new Map(input.bots.map((b) => [b.id, b.name]))
  const workspacePath = new Map(input.workspaces.filter((w) => w.worktreeId && w.path).map((w) => [w.worktreeId!, w.path!]))

  const automations: BackupAutomation[] = input.automations.map((a) => {
    const setup = a.bot?.agentSetup ?? null
    const ws = a.workspaceId ? workspacePath.get(a.workspaceId) : undefined
    return {
      name: a.name,
      bot: a.bot?.botId ? (names.get(a.bot.botId) ?? null) : null,
      rrule: a.rrule ?? null,
      timezone: a.timezone ?? null,
      eventOnly: !a.rrule,
      prompt: clean(a.prompt ?? '', removed),
      agent: setup?.agent ?? a.agentId ?? null,
      model: setup?.launch?.model ?? null,
      effort: setup?.launch?.options?.effort ?? null,
      runsIn: a.bot?.runsIn ?? null,
      resultsTo: a.bot?.resultsTo ?? null,
      enabled: a.enabled !== false,
      workspace: ws ? toHomePath(ws, input.home) : null
    }
  })

  const projects: BackupProject[] = input.repos.map((r) => ({
    name: r.displayName,
    home: toHomePath(r.path, input.home),
    // 홈 밖 저장소만 전체 경로를 남김(다른 컴퓨터에서는 손으로 맞춤)
    path: toHomePath(r.path, input.home) ? null : r.path,
    kind: r.kind === 'folder' ? 'folder' : 'git',
    hidden: Boolean(r.hiddenAt),
    remote: input.remotes.get(r.path) ?? null
  }))

  const plugins: BackupPlugin[] = input.plugins
    .filter((p) => !p.isDev)
    .map((p) => ({
      key: p.pluginKey,
      name: p.name ?? p.pluginKey,
      version: p.version ?? '',
      source: stripCredentials(p.source?.reference ?? ''),
      bundled: p.bundled === true || p.source?.kind === 'bundled'
    }))

  const tools: BackupTool[] = [
    ...input.mcp.map((m) => tool(null, m)),
    ...[...input.botTools].flatMap(([bot, list]) => list.map((m) => tool(bot, m)))
  ]

  const connectors: BackupConnector[] = input.google
    ? [
        {
          service: 'google',
          connected: (input.google.accounts ?? []).some((a) => a.status === 'connected'),
          accounts: (input.google.accounts ?? []).map((a) => a.email ?? '').filter(Boolean)
        }
      ]
    : []

  const office: Office = {
    formatVersion: FORMAT_VERSION,
    settings: {
      ...input.settings,
      protectedPaths: input.settings.protectedPaths.map((p) => toHomePath(p, input.home) ?? p)
    },
    policy: input.policy,
    guides: input.guides,
    bots: input.bots.map((b) => {
      const record = input.records?.bots[b.name] ?? null
      const files = input.botFiles.get(b.name)
      return { name: b.name, folder: files?.folder ?? '', agent: b.agent, model: record?.model ?? null, effort: record?.effort ?? null, files: files?.files ?? [] }
    }),
    automations,
    projects,
    plugins,
    tools,
    connectors
  }
  return { office, removed: removed.n }
}
