import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { activateAll } from './worker'

// 사무실 관리 탭의 워커는 타이머와 파일 쓰기가 있어 여기서는 켜지 않는다(src/office/worker.test.ts가 따로 시험).
const activate = (orca: OrcaWorkerApi) => activateAll(orca, () => undefined)

// 0.4.2에서 task.return 핸들러가 함께 지워져 Esc가 no panel handler 오류를 냈다.
// 0.7.0부터 대시보드는 브라우저 탭이라 orca.plugin.request 대신 서버에 request('…')로 묻는다.
test('패널과 대시보드가 부르는 요청을 worker가 모두 받는다', async () => {
  const handled = new Set<string>()
  const orca = {
    panels: { handle: (name: string) => void handled.add(name), post: () => undefined },
    commands: { register: () => undefined },
    storage: { get: async () => null },
    log: () => undefined
  }
  activate(orca as unknown as OrcaWorkerApi)
  for (const file of ['../panel/panel.js', '../panel/settings.js', '../panel/feedback.js', '../timeline/timeline.js']) {
    const code = await readFile(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
    const asked = [...code.matchAll(/(?:plugin\.request|\brequest)\('([\w.]+)'/g)].map((match) => match[1])
    assert.ok(asked.length > 0, file)
    // org.read는 여기서 켜지 않는 봇 관리 쪽 워커가 받는다
    for (const name of asked) assert.ok(name === 'org.read' || handled.has(name), `${file}: ${name}`)
  }
})

// 0.6.0에서 덧글·재개 요청·상태 보고 요청·완료와 항목 카드 열기를 지우고, 카드를 누르면 대화를 연다.
test('지운 요청은 받지도 부르지도 않고, 카드는 chat.open으로 대화를 연다', async () => {
  const handled = new Set<string>()
  const orca = {
    panels: { handle: (name: string) => void handled.add(name), post: () => undefined },
    commands: { register: () => undefined },
    storage: { get: async () => null },
    log: () => undefined
  }
  activate(orca as unknown as OrcaWorkerApi)
  const code = await readFile(fileURLToPath(new URL('../panel/panel.js', import.meta.url)), 'utf8')
  for (const name of ['comment.copy', 'card.open', 'asking.open']) {
    assert.ok(!handled.has(name), name)
    assert.ok(!code.includes(`'${name}'`), name)
  }
  assert.ok(handled.has('chat.open'))
  assert.match(code, /plugin\.request\('chat\.open'/)
})

// 0.8.2: 카드를 누르면 맡은 봇의 대화를 연다(옛 「채팅」 단추). 항목 카드는 오른쪽 사이드바를 덮으므로 쓰지 않고, 0.8.3에서 answer.open을 지웠다.
// 0.9.2: 다른 컴퓨터 봇의 답 대기 카드에만 answer.open을 다시 쓴다(원격 항목을 이 컴퓨터의 Orca에 엶). 이 컴퓨터 봇의 카드는 그대로 chat.open이다.
test('카드 누름은 chat.open으로 대화를 열고, answer.open은 다른 컴퓨터의 답 대기 카드에만 쓴다', async () => {
  const handled = new Set<string>()
  const orca = {
    panels: { handle: (name: string) => void handled.add(name), post: () => undefined },
    commands: { register: () => undefined },
    storage: { get: async () => null },
    log: () => undefined
  }
  activate(orca as unknown as OrcaWorkerApi)
  const code = await readFile(fileURLToPath(new URL('../panel/panel.js', import.meta.url)), 'utf8')
  assert.ok(handled.has('chat.open'))
  assert.ok(handled.has('answer.open'))
  assert.match(code, /action === 'answer'\) await limited\(orca\.plugin\.request\('answer\.open'/)
})

// 0.7.0에서 대시보드를 가운데 편집기 탭에서 브라우저 탭으로 옮기며 「이전 화면으로」와 그 요청을 지웠다.
test('편집기 탭에서 돌아가던 요청은 받지 않고, 대시보드는 Orca 객체 없이 서버에 묻는다', async () => {
  const handled = new Set<string>()
  const orca = {
    panels: { handle: (name: string) => void handled.add(name), post: () => undefined },
    commands: { register: () => undefined },
    storage: { get: async () => null },
    log: () => undefined
  }
  activate(orca as unknown as OrcaWorkerApi)
  for (const name of ['task.return', 'task.canReturn']) assert.ok(!handled.has(name), name)
  const code = await readFile(fileURLToPath(new URL('../timeline/timeline.js', import.meta.url)), 'utf8')
  assert.ok(!/\borca\./.test(code))
  const manifest = JSON.parse(
    await readFile(fileURLToPath(new URL('../orca-plugin.json', import.meta.url)), 'utf8')
  )
  assert.equal(manifest.contributes.customEditors, undefined)
  // 워커 기준의 기본값은 office/worker.ts의 기본값과 같은 0(제한 없음)이다(0.8.6)
  const limit = manifest.contributes.settings.find((s: { key: string }) => s.key === 'workerLimit')
  assert.deepEqual([limit.default, limit.minimum], [0, 0])
})
