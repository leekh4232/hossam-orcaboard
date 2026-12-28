// orca CLI가 돌려준 자료를 office.json 모양으로 모은다. 순수 함수만 둔다.
// 비밀값(토큰·env·headers·로그인 정보)은 읽어도 옮기지 않는다.
import { cleanCommand, cleanText, cleanUrl, stripCredentials } from './secrets'
import {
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
import { tr } from '../../panel/i18n.js'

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
  /** 봇 id → bots/ 아래 폴더 이름과 담은 파일 */
  botFiles: Map<string, { folder: string; files: string[] }>
  automations: RawFullAutomation[]
  workspaces: RawWorkspace[]
  repos: RawRepo[]
  /** 저장소 경로 → git 원격 주소(자격 정보 뺀 것) */
  remotes: Map<string, string | null>
  plugins: RawPlugin[]
  mcp: RawMcp[]
  /** 봇 id → 그 봇의 도구 */
  botTools: Map<string, RawMcp[]>
  google: RawGoogle | null
  /** 자동화 프롬프트의 비밀값을 빼지 않음(이 컴퓨터에만 두는 복구 지점). 도구의 값은 되돌리는 데 쓰지 않아 늘 뺌 */
  raw?: boolean
}

/** 비교 화면에서도 쓰는, 비밀값을 뺀 도구의 주소와 명령 */
export function cleanTool<T extends Pick<BackupTool, 'url' | 'command'>>(tool: T): { tool: T; removed: number } {
  const url = tool.url === null ? null : cleanUrl(tool.url)
  const command = tool.command === null ? null : cleanCommand(tool.command)
  return { tool: { ...tool, url: url?.text ?? null, command: command?.text ?? null }, removed: (url?.removed ?? 0) + (command?.removed ?? 0) }
}

const isUrl = (text: string) => /^https?:\/\//i.test(text)

/** 도구 목록의 한 줄(주소나 실행 파일과 인자)에서 비밀값을 뺀 글 */
export const cleanDetail = (detail: string) => (isUrl(detail) ? cleanUrl(detail) : cleanCommand(detail)).text

function toolOf(bot: string | null, raw: RawMcp): { tool: BackupTool; removed: number } {
  const url = raw.url ?? (raw.detail && isUrl(raw.detail) ? raw.detail : null)
  const line = raw.command ?? (raw.detail && !url ? raw.detail : null)
  // 인자는 빈칸이 든 값도 하나로 보아야 해서 명령과 잇기 전에 거름
  const command = line === null ? null : cleanCommand(line, raw.args)
  const { tool, removed } = cleanTool({ bot, name: raw.name ?? tr`이름 없음`, url, command: null, transport: raw.transport ?? (url ? 'http' : command ? 'stdio' : null) })
  return { tool: { ...tool, command: command?.text ?? null }, removed: removed + (command?.removed ?? 0) }
}

/** 뺀 곳의 이름. 복원이 같은 이름으로 찾아 알림 */
export const promptLabel = (automation: string, bot: string | null = null) => tr`자동화 「${automation}」${bot ? `(${bot})` : ''} 프롬프트`

/** removed는 뺀 곳의 이름 → 수 */
export function buildOffice(input: OfficeInput): { office: Office; removed: Record<string, number> } {
  const removed: Record<string, number> = {}
  const count = (label: string, n: number) => {
    if (n > 0) removed[label] = (removed[label] ?? 0) + n
  }
  const names = new Map(input.bots.map((b) => [b.id, b.name]))
  const workspacePath = new Map(input.workspaces.filter((w) => w.worktreeId && w.path).map((w) => [w.worktreeId!, w.path!]))

  const sameName = (name: string) => input.automations.filter((a) => a.name === name).length > 1
  const automations: BackupAutomation[] = input.automations.map((a) => {
    const setup = a.bot?.agentSetup ?? null
    const prompt = input.raw ? { text: a.prompt ?? '', removed: 0 } : cleanText(a.prompt ?? '')
    const bot = a.bot?.botId ? (names.get(a.bot.botId) ?? null) : null
    count(promptLabel(a.name, sameName(a.name) ? bot : null), prompt.removed)
    const ws = a.workspaceId ? workspacePath.get(a.workspaceId) : undefined
    return {
      name: a.name,
      bot,
      rrule: a.rrule ?? null,
      timezone: a.timezone ?? null,
      eventOnly: !a.rrule,
      prompt: prompt.text,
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

  const tools = [...input.mcp.map((m) => toolOf(null, m)), ...[...input.botTools].flatMap(([id, list]) => list.map((m) => toolOf(names.get(id) ?? id, m)))].map(({ tool, removed: n }) => {
    count(tr`도구 「${tool.bot ? `${tool.bot} · ` : ''}${tool.name}」`, n)
    return tool
  })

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
    // 둘 다 guides.json에서 온 글이라 뺀 수는 그 파일에서만 셈
    policy: input.policy.filter((note) => cleanText(note).removed === 0),
    guides: input.guides.map((g) => ({ ...g, text: cleanText(g.text).text })),
    bots: input.bots.map((b) => {
      const record = input.records?.bots[b.name] ?? null
      const files = input.botFiles.get(b.id)
      return { name: b.name, folder: files?.folder ?? '', agent: b.agent, model: record?.model ?? null, effort: record?.effort ?? null, files: files?.files ?? [] }
    }),
    automations,
    projects,
    plugins,
    tools,
    connectors
  }
  return { office, removed }
}
