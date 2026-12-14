// 패널이 물을 때만 자료를 읽는다. 스스로 도는 타이머가 없으므로 패널을 닫으면 읽기도 멈춘다.
import type { OrcaWorkerApi } from 'orca/worker'
import { createBoardReader, openAsking, type Asking } from './board'
import { openUrl, runOrca } from './cli'

export default function activate(orca: OrcaWorkerApi): void {
  const asking: Asking = new Map()
  const readBoard = createBoardReader(runOrca, asking)
  orca.panels.handle('board.read', (_input, { signal }) => readBoard(Date.now(), signal))

  // 카드나 대화로 옮겨 가며 패널이 닫힐 수 있으므로, 패널이 닫히면 멈추는 signal을 넘기지 않는다.
  orca.panels.handle('asking.open', async ({ id }) => {
    await openAsking(runOrca, openUrl, asking, id)
    return null
  })

  orca.commands.register('open', async () => {
    // 플러그인 키 앞부분은 설치한 방법에 따라 다르다(폴더는 local, GitHub는 저장소 주인).
    const { plugins } = (await runOrca(['plugin', 'list'])) as { plugins: { pluginKey: string }[] }
    const key = plugins.find(({ pluginKey }) => pluginKey.endsWith('.hossam-work-board'))?.pluginKey
    if (!key) throw new Error('작업 현황 플러그인을 찾지 못했습니다')
    await runOrca(['plugin', 'open', key, '--panel', 'board'])
  })
}
