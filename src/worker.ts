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
import { createFinder } from './find'
import { createCloseWatch, currentPlace, findPluginKey, goTo, type Place } from './tab'
import { createUsageReader } from './usage'
import { countSpending, type Files } from './spending'

// 저장소와 봇의 홈에 섞이지 않는 플러그인 전용 폴더. 파일에는 보고 있는 작업의 id만 적는다.
const TAB_FOLDER = join(homedir(), '.orca', 'hossam-orcaboard')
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

export default function activate(orca: OrcaWorkerApi): void {
  const asking: Asking = new Map()
  const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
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
    // 일하는 대화는 처음부터 기다리지 않으므로 지켜보면 바로 돌아와 버린다.
    if (target && !('working' in target && target.working)) {
      comeback.watch(target, panel.id, since).catch((error) => orca.log(`작업 현황으로 돌아오지 못함: ${error}`))
    }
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
    await finder.check(id)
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
  // 탭을 닫으면 빈 탭 폴더 작업 공간이 남으므로 보던 곳으로 돌아간다. 돌아가지 못해도 알릴 화면이 없어 기록만 남긴다.
  const watchClose = createCloseWatch({
    run: runOrca,
    tabFolder: TAB_FOLDER,
    back: async () => {
      if (cameFrom) await goTo(cameFrom, runOrca, openUrl)
    }
  })
  orca.panels.handle('task.hold', (_input, { signal }) =>
    watchClose(signal).catch((error) => {
      orca.log(`탭을 닫은 뒤 보던 화면으로 돌아가지 못함: ${error}`)
      return null
    })
  )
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
