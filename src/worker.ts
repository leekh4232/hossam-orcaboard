// 패널과 탭이 물을 때만 자료를 읽는다. 스스로 도는 타이머가 없으므로 화면을 닫으면 읽기도 멈춘다.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { createBoardReader, openAsking, type Asking, type Known } from './board'
import { openUrl, runOrca } from './cli'
import { buildDetail, createWorkerReader, type DispatchLink } from './detail'
import { currentPlace, findPluginKey, goTo, type Place } from './tab'
import { countUsage, type Files } from './usage'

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

export default function activate(orca: OrcaWorkerApi): void {
  const asking: Asking = new Map()
  const known: Known = { tasks: new Map(), owners: new Map() }
  const readBoard = createBoardReader(runOrca, asking, known)
  let cameFrom: Place | null = null

  orca.panels.handle('board.read', (_input, { signal }) => readBoard(Date.now(), signal))

  // 카드나 대화로 옮겨 가며 패널이 닫힐 수 있으므로, 패널이 닫히면 멈추는 signal을 넘기지 않는다.
  orca.panels.handle('asking.open', async ({ id }) => {
    await openAsking(runOrca, openUrl, asking, id)
    return null
  })

  const readWorkers = createWorkerReader(runOrca)
  /** Orca가 다시 켜진 뒤에는 탭이 사이드바보다 먼저 물을 수 있다 */
  async function find(id: string, signal: AbortSignal) {
    if (!known.tasks.has(id)) await readBoard(Date.now(), signal)
    const found = known.tasks.get(id)
    if (!found) throw new Error('남은 작업에 없습니다. 끝났거나 지워진 작업일 수 있습니다.')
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
    return { ...buildDetail(task, open, events, runs, readAt), workersUnread: unread }
  })
  orca.panels.handle('task.usage', async ({ id }, { signal }) => {
    const { runs } = await find(id, signal)
    return countUsage(runs, PROJECTS, FILES, signal)
  })

  orca.panels.handle('task.open', async ({ id }) => {
    if (!known.tasks.has(id)) throw new Error('남은 작업에 없습니다. 새로고침한 뒤 다시 눌러 주세요.')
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

  orca.commands.register('open', async () => {
    await runOrca(['plugin', 'open', await findPluginKey(runOrca), '--panel', 'board'])
  })
}
