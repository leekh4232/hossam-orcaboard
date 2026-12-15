// 패널과 탭이 물을 때만 자료를 읽는다. 화면을 닫으면 읽기도 멈춘다.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { createAvatarReader } from './avatars'
import { createBoardReader, openAnswer, openChat, type Answering, type Known, type Talking } from './board'
import { findAssets, openUrl, runOrca } from './cli'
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
  const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
  const talking: Talking = new Map()
  const answering: Answering = new Map()
  const readBoard = createBoardReader(runOrca, known, talking, answering)
  let cameFrom: Place | null = null

  const openBoard = async () => {
    await runOrca(['plugin', 'open', await findPluginKey(runOrca), '--panel', 'board'])
  }

  orca.panels.handle('board.read', (_input, { signal }) => readBoard(Date.now(), signal))

  // 느리거나 실패해도 작업 목록을 막지 않도록 따로 읽는다.
  const readUsage = createUsageReader(runOrca)
  orca.panels.handle('usage.read', (_input, { signal }) => readUsage(signal))

  const readAvatar = createAvatarReader(join(homedir(), '.orca', 'bots'), findAssets())
  orca.panels.handle('avatar.read', ({ id }) => readAvatar(id))

  // 플러그인은 항목을 쓰지 않는다(CLI는 봇 자신의 대화에서만 항목에 씀). 카드를 누르면 맡은 봇의 대화만 열어 준다.
  // 대화를 열면 봇의 홈 작업 공간으로 옮겨 가 오른쪽 사이드바가 다른 탭으로 바뀌므로, 대시보드처럼 패널을 다시 연다(tab.ts의 openTab).
  // 대화로 옮겨 가며 패널이 닫힐 수 있으므로, 패널이 닫히면 멈추는 signal을 넘기지 않는다.
  orca.panels.handle('chat.open', async ({ id }) => {
    await openChat(runOrca, talking, id, '지금 남은 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.')
    await openBoard()
    return null
  })
  // 「내 답을 기다리는 일」의 카드는 답할 곳을 연다. 항목이면 열린 질문에 답하는 항목 카드, 항목 없는 대화면 그 대화
  // 항목 카드는 오른쪽 사이드바에 열리므로 패널은 대화를 열었을 때만 다시 연다(openAnswer).
  orca.panels.handle('answer.open', async ({ id }) => {
    const missing = '지금 답을 기다리는 일이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.'
    await openAnswer(runOrca, openUrl, openBoard, talking, answering, id, missing)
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
    return openBoard()
  })
}
