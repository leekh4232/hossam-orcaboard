// 패널과 탭이 물을 때만 자료를 읽는다. 화면을 닫으면 읽기도 멈춘다.
// 예외는 작업 현황에서 연 카드의 답을 기다리는 comeback뿐이고, 그 봇 화면을 떠나면 멈춘다.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { createAvatarReader } from './avatars'
import { createBoardReader, openAsking, type Asking, type Known } from './board'
import { copyText, findAssets, openUrl, runOrca } from './cli'
import { createComeback } from './comeback'
import { buildDetail, createWorkerReader, type DispatchLink } from './detail'
import { createFinder } from './find'
import { createCloseWatch, currentPlace, findPluginKey, goTo, openTab, type Place } from './tab'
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
  const commenting: Asking = new Map()
  const readBoard = createBoardReader(runOrca, asking, known, commenting)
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

  // 플러그인은 항목을 쓰지 않는다(CLI는 봇 자신의 대화에서만 항목에 씀). 덧글은 주인이 쓴 글을 복사해
  // 항목 카드나 대화를 열어 주고, 완료는 카드만 열어 준다. 붙여 넣고 누르는 것은 주인이 Orca 화면에서 한다.
  // 답을 기다리는 일이 아니므로 돌아오기는 지켜보지 않는다.
  const MISSING = '지금 남은 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.'
  orca.panels.handle('comment.copy', async ({ id, text }) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('덧글이 비어 있습니다.')
    if (text.length > 20_000) throw new Error('덧글이 너무 깁니다. 2만 자 안으로 줄여 주세요.')
    await copyText(text)
    // 다른 컴퓨터의 작업은 여기서 열 수 없어 복사만 한다.
    if (typeof id !== 'string' || !commenting.has(id)) return { opened: false }
    comeback.stop()
    await openAsking(runOrca, openUrl, commenting, id, MISSING)
    return { opened: true }
  })
  orca.panels.handle('card.open', async ({ id }) => {
    const target = typeof id === 'string' ? commenting.get(id) : undefined
    if (!target || !('item' in target)) throw new Error(MISSING)
    comeback.stop()
    await openAsking(runOrca, openUrl, commenting, id, MISSING)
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

  // 탭을 닫으면 빈 화면만 남으므로 보던 곳으로 돌아간다. 돌아가지 못해도 알릴 화면이 없어 기록만 남긴다.
  const closeWatch = createCloseWatch({
    run: runOrca,
    tabFolder: TAB_FOLDER,
    back: async () => {
      if (!cameFrom) return
      orca.log('타임라인 탭이 닫혀 보던 화면으로 돌아감')
      await goTo(cameFrom, runOrca, openUrl)
    },
    stayAwake: () => orca.storage.get('view')
  })

  orca.panels.handle('task.open', async ({ id }) => {
    await finder.check(id)
    comeback.stop()
    const place = await currentPlace(runOrca, TAB_FOLDER).catch(() => null)
    if (place !== 'tab') cameFrom = place
    await mkdir(TAB_FOLDER, { recursive: true })
    await writeFile(TAB_FILE, `${id}\n`)
    await openTab(runOrca, TAB_FILE)
    orca.panels.post('task.changed', { id })
    closeWatch.watch().catch((error) => orca.log(`탭을 닫은 뒤 보던 화면으로 돌아가지 못함: ${error}`))
    return null
  })
  orca.panels.handle('task.canReturn', () => cameFrom !== null)
  // 타임라인 탭의 「이전 화면으로」 단추와 Esc가 부른다.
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
