// 패널과 탭이 물을 때만 자료를 읽는다. 화면을 닫으면 읽기도 멈춘다.
// 예외는 작업 현황에서 연 카드의 답을 기다리는 comeback뿐이고, 그 봇 화면을 떠나면 멈춘다.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { createAvatarReader } from './avatars'
import { createBoardReader, openAsking, type Asking, type Known } from './board'
import { findAssets, openUrl, runOrca } from './cli'
import { createComeback } from './comeback'
import { buildDetail, createWorkerReader, type DispatchLink } from './detail'
import { currentPlace, findPluginKey, goTo, type Place } from './tab'
import { createUsageReader } from './usage'
import { countSpending, type Files } from './spending'

// 저장소와 봇의 홈에 섞이지 않는 플러그인 전용 폴더. 파일에는 보고 있는 작업의 id만 적는다.
const TAB_FOLDER = join(homedir(), '.orca', 'hossam-work-board')
const TAB_FILE = join(TAB_FOLDER, 'current.hossam-work-timeline')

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

// 자동으로 다시 읽는 간격(30초)보다 조금 짧게 둔다.
const STALE = 25_000

export default function activate(orca: OrcaWorkerApi): void {
  const asking: Asking = new Map()
  const known: Known = { tasks: new Map(), owners: new Map() }
  const readBoard = createBoardReader(runOrca, asking, known)
  let cameFrom: Place | null = null

  const openBoard = async () => {
    await runOrca(['plugin', 'open', await findPluginKey(runOrca), '--panel', 'board'])
  }
  const comeback = createComeback({
    run: runOrca,
    tabFolder: TAB_FOLDER,
    openBoard,
    stayAwake: () => orca.storage.get('view')
  })

  orca.panels.handle('board.read', (_input, { panel, signal }) => {
    comeback.boardSeen(panel.id)
    return readBoard(Date.now(), signal)
  })

  // 느리거나 실패해도 작업 목록을 막지 않도록 따로 읽는다.
  const readUsage = createUsageReader(runOrca)
  orca.panels.handle('usage.read', (_input, { signal }) => readUsage(signal))

  const readAvatar = createAvatarReader(join(homedir(), '.orca', 'bots'), findAssets())
  orca.panels.handle('avatar.read', ({ id }) => readAvatar(id))

  // 카드나 대화로 옮겨 가며 패널이 닫힐 수 있으므로, 패널이 닫히면 멈추는 signal을 넘기지 않는다.
  orca.panels.handle('asking.open', async ({ id }, { panel }) => {
    comeback.stop()
    const since = Date.now()
    const target = asking.get(id)
    await openAsking(runOrca, openUrl, asking, id)
    // 답을 기다리는 일은 패널의 요청과 따로 돈다. 돌아오지 못해도 알릴 화면이 없어 기록만 남긴다.
    if (target) {
      comeback.watch(target, panel.id, since).catch((error) => orca.log(`작업 현황으로 돌아오지 못함: ${error}`))
    }
    return null
  })

  const readWorkers = createWorkerReader(runOrca)
  /** 사이드바가 닫혀 있으면 현황이 낡고, Orca가 다시 켜진 뒤에는 현황이 없다. 그때는 여기서 읽는다 */
  async function find(id: string, signal: AbortSignal) {
    const readAt = known.tasks.get(id)?.readAt ?? 0
    if (Date.now() - readAt > STALE) await readBoard(Date.now(), signal)
    const found = known.tasks.get(id)
    if (!found) throw new Error('작업을 찾지 못했습니다. 취소했거나, 지난주에 끝났거나, 연결이 끊긴 컴퓨터의 작업일 수 있습니다.')
    const { item, on } = found
    // 항목 목록에는 이어서 맡긴 일이 나오지 않아 항목을 한 번 더 읽는다.
    const args = ['bot', 'item', 'show', String(item.number), ...on]
    const shown = (await runOrca(args, signal)) as { item: { links: DispatchLink[] } }
    const workers = await readWorkers(id, shown.item.links, known.owners, on, !on.length, signal)
    return { ...found, ...workers }
  }
  orca.panels.handle('task.read', async ({ id }, { signal }) => {
    const { task, item, events, readAt, runs, unread } = await find(id, signal)
    const open = item.question?.eventId ?? null
    const closedAt = item.status === 'done' ? (item.closedAt ?? item.updatedAt) : null
    const detail = buildDetail(task, open, events, runs, closedAt ?? readAt, closedAt)
    return { ...detail, workersUnread: unread }
  })
  orca.panels.handle('task.usage', async ({ id }, { signal }) => {
    const { runs } = await find(id, signal)
    return countSpending(runs, PROJECTS, FILES, signal)
  })

  orca.panels.handle('task.open', async ({ id }) => {
    if (!known.tasks.has(id)) throw new Error('남은 작업에 없습니다. 새로고침한 뒤 다시 눌러 주세요.')
    comeback.stop()
    const place = await currentPlace(runOrca, TAB_FOLDER).catch(() => null)
    if (place !== 'tab') cameFrom = place
    await mkdir(TAB_FOLDER, { recursive: true })
    await writeFile(TAB_FILE, `${id}\n`)
    await runOrca(['plugin', 'open', await findPluginKey(runOrca), '--editor', TAB_FILE])
    orca.panels.post('task.changed', { id })
    return null
  })
  orca.panels.handle('task.canReturn', () => cameFrom !== null)
  orca.panels.handle('task.return', async () => {
    if (!cameFrom) throw new Error('돌아갈 화면을 모릅니다')
    await goTo(cameFrom, runOrca, openUrl)
    return null
  })

  orca.commands.register('open', () => {
    comeback.stop()
    return openBoard()
  })
}
