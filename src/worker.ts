// 패널과 대시보드가 물을 때만 자료를 읽는다. 화면을 닫으면 읽기도 멈춘다.
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { createAvatarReader } from './avatars'
import { createBoardReader, openChat, openWorker, type Known, type Opening, type Talking } from './board'
import { findAssets, runOrca } from './cli'
import { buildDetail, createWorkerReader, type DispatchLink } from './detail'
import { createFinder } from './find'
import { startDashboard, type Api, type Dashboard } from './server'
import { findPluginKey, openBrowserTab, showBrowserTab, type BrowserTab } from './tab'
import { createUsageReader } from './usage'
import { countSpending, type Files } from './spending'
import { activateOffice } from './office/worker'
import { afterImport, importOfficeData } from './office/import'

// 대시보드 서버가 내보낼 파일이 있는 플러그인 폴더(src의 위)
const ROOT = fileURLToPath(new URL('..', import.meta.url))

const FILES: Files = {
  list: async (dir) =>
    (await readdir(dir, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      folder: entry.isDirectory()
    })),
  modified: async (path) => (await stat(path)).mtimeMs,
  read: (path) => readFile(path, 'utf8')
}
const PROJECTS = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')

export default function activate(orca: OrcaWorkerApi): void {
  activateAll(orca, (api) => {
    // 사무실 관리(옛 Hossam Office Manager)의 조직·프로젝트·워커·백업·복원 탭. HOM이 저장한 설정과 기록을 처음 한 번 가져온 뒤 읽고 쓴다.
    const imported = importOfficeData(api).catch((error) => api.log(`사무실 관리 자료를 가져오지 못함: ${error}`))
    activateOffice(afterImport(api, imported))
  })
}

/** office는 사무실 관리 탭의 워커. 시험에서는 타이머와 실제 파일 쓰기가 없게 다른 것을 넘긴다 */
export function activateAll(orca: OrcaWorkerApi, office: (orca: OrcaWorkerApi) => void): void {
  const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
  const talking: Talking = new Map()
  const opening: Opening = new Map()
  const readBoard = createBoardReader(runOrca, known, talking, opening)

  const openBoard = async () => {
    await runOrca(['plugin', 'open', await findPluginKey(runOrca), '--panel', 'board'])
  }

  orca.panels.handle('board.read', (_input, { signal }) => readBoard(Date.now(), signal))

  // 느리거나 실패해도 작업 목록을 막지 않도록 따로 읽는다.
  const readUsage = createUsageReader(runOrca)
  orca.panels.handle('usage.read', (_input, { signal }) => readUsage(signal))

  const readAvatar = createAvatarReader(join(homedir(), '.orca', 'bots'), findAssets())
  const avatarRead = ({ id }: { id: string }) => readAvatar(id)
  orca.panels.handle('avatar.read', avatarRead)

  // 플러그인은 항목을 쓰지 않는다(CLI는 봇 자신의 대화에서만 항목에 씀). 카드의 「채팅」 단추는 맡은 봇의 대화만 열어 준다.
  // 대화를 열면 봇의 홈 작업 공간으로 옮겨 가 오른쪽 사이드바가 다른 탭으로 바뀌므로 패널을 다시 연다.
  // 대화로 옮겨 가며 패널이 닫힐 수 있으므로, 패널이 닫히면 멈추는 signal을 넘기지 않는다.
  // 흐름 보기의 「채팅」 단추도 같은 함수를 부른다(0.8.6).
  async function chatOpen(id: unknown) {
    await openChat(runOrca, talking, id, '지금 남은 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.')
    await openBoard()
    return null
  }
  orca.panels.handle('chat.open', async ({ id }) => chatOpen(id))

  // 워커 줄을 누름. 플러그인 API(workspace:write)로 그 워커의 작업 공간이나 터미널을 띄운다.
  // 작업 공간이 바뀌면 오른쪽 사이드바도 그 작업 공간의 것으로 바뀌므로, 채팅처럼 패널을 다시 연다(0.8.2).
  orca.panels.handle('worker.open', async ({ id, worker }) => {
    await openWorker(orca.host as Parameters<typeof openWorker>[0], opening, id, worker)
    await openBoard()
    return null
  })

  const readWorkers = createWorkerReader(runOrca)
  const finder = createFinder(readBoard, known)
  async function find(id: string, signal: AbortSignal) {
    const found = await finder.find(id, signal)
    const { item, on } = found
    // 항목 목록에는 이어서 맡긴 일이 나오지 않아 항목을 한 번 더 읽는다.
    const args = ['bot', 'item', 'show', String(item.number), ...on]
    const shown = (await runOrca(args, signal)) as { item: { links: DispatchLink[] } }
    const workers = await readWorkers(id, shown.item.links, known.owners, on, !on.length, signal)
    return { ...found, ...workers }
  }
  async function taskRead({ id }: { id: string }, signal: AbortSignal) {
    const { task, item, events, readAt, runs, unread } = await find(id, signal)
    const open = item.question?.eventId ?? null
    const closedAt = item.status === 'done' ? (item.closedAt ?? item.updatedAt) : null
    const detail = buildDetail(task, open, events, runs, closedAt ?? readAt, closedAt)
    return { ...detail, workersUnread: unread }
  }
  async function taskUsage({ id }: { id: string }, signal: AbortSignal) {
    const { runs } = await find(id, signal)
    return countSpending(runs, PROJECTS, FILES, signal)
  }
  orca.panels.handle('task.read', (input, { signal }) => taskRead(input, signal))
  orca.panels.handle('task.usage', (input, { signal }) => taskUsage(input, signal))

  // 대시보드 페이지가 서버에 묻는 것. 페이지가 보낸 값은 패널 요청과 같게 id만 꺼내 쓴다.
  const idOf = (input: unknown) => ({ id: String((input as { id?: unknown } | null)?.id ?? '') })
  const api: Api = {
    'avatar.read': async (input) => avatarRead(idOf(input)),
    'task.read': (input, signal) => taskRead(idOf(input), signal),
    'task.usage': (input, signal) => taskUsage(idOf(input), signal),
    // 흐름 보기가 읽는다. 패널과 같은 자료다
    'board.read': (_input, signal) => readBoard(Date.now(), signal),
    // 흐름 보기 상세의 「채팅」 단추. 패널의 chat.open과 같다. 대화로 옮겨 가며 멈추지 않게 signal을 넘기지 않는다
    'chat.open': (input) => chatOpen(idOf(input).id)
  }

  // 대시보드는 Orca 내장 브라우저 탭에 연다. 서버는 탭이 닫히면(연결이 모두 끊기고 10초 뒤) 스스로 꺼진다.
  // 흐름 보기(flow)도 같은 서버로 따로 탭을 연다. 두 탭이 모두 닫히면 서버가 꺼진다.
  let dashboard: { server: Dashboard; tab: BrowserTab | null; flow: BrowserTab | null } | null = null
  async function startServer() {
    const server = await startDashboard({ root: ROOT, api, awake: () => orca.storage.get('view'), log: orca.log })
    const entry = { server, tab: null as BrowserTab | null, flow: null as BrowserTab | null }
    void server.closed.then(() => {
      if (dashboard === entry) dashboard = null
      orca.log('대시보드 탭이 닫혀 서버를 끔')
    })
    return entry
  }

  // worker는 카드의 워커 줄에서 고른 워커. 대시보드가 그 막대를 강조한다
  orca.panels.handle('task.open', async ({ id, worker }) => {
    await finder.check(id)
    const focus = typeof worker === 'string' ? worker : undefined
    const live = dashboard
    if (live?.tab && live.server.clients() > 0) {
      // 이미 열린 탭이 지금 보는 작업 공간에 있으면 그 탭을 앞으로 보이고 작업만 바꾼다.
      if (await showBrowserTab(runOrca, live.tab).catch(() => false)) {
        live.server.show(id, focus)
        await openBoard()
        return null
      }
      // 다른 작업 공간에 남은 옛 탭은 닫고 지금 보는 곳에 새로 연다.
      await runOrca(['tab', 'close', '--page', live.tab.page]).catch(() => undefined)
    }
    const current = dashboard ?? (dashboard = await startServer())
    current.tab = await openBrowserTab(runOrca, current.server.url(id, focus))
    // 탭을 열며 사이드바가 다른 화면으로 넘어가도 작업 현황에 머물게 한다(0.8.2)
    await openBoard()
    return null
  })
  // 「남은 작업」 옆 「흐름 보기」. 여는 방식은 대시보드와 같다: 지금 보는 작업 공간에 열린 탭이 있으면 앞으로 보이고 다시 읽게 한다.
  orca.panels.handle('flow.open', async () => {
    const live = dashboard
    if (live?.flow && live.server.clients() > 0) {
      if (await showBrowserTab(runOrca, live.flow).catch(() => false)) {
        live.server.reread()
        await openBoard()
        return null
      }
      await runOrca(['tab', 'close', '--page', live.flow.page]).catch(() => undefined)
    }
    const current = dashboard ?? (dashboard = await startServer())
    current.flow = await openBrowserTab(runOrca, current.server.flowUrl())
    await openBoard()
    return null
  })
  // 「작업 현황 열기」는 열린 패널이 사무실 탭에 있어도 작업 현황 탭을 보인다.
  orca.commands.register('open', async () => {
    await orca.storage.set('tab', 'board')
    orca.panels.post('panel.tab', { tab: 'board' })
    return openBoard()
  })

  office(orca)
}

export { deactivate } from './office/worker'
