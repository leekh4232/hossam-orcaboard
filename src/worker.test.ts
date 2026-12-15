import { readFile } from 'node:fs/promises'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import activate from './worker'

// 0.4.2에서 task.return 핸들러가 함께 지워져 Esc가 no panel handler 오류를 냈다.
test('패널과 타임라인 탭이 부르는 요청을 worker가 모두 받는다', async () => {
  const handled = new Set<string>()
  const orca = {
    panels: { handle: (name: string) => void handled.add(name), post: () => undefined },
    commands: { register: () => undefined },
    storage: { get: async () => null },
    log: () => undefined
  }
  activate(orca as unknown as OrcaWorkerApi)
  for (const file of ['../panel/panel.js', '../timeline/timeline.js']) {
    const code = await readFile(decodeURIComponent(new URL(file, import.meta.url).pathname), 'utf8')
    const asked = [...code.matchAll(/plugin\.request\('([\w.]+)'/g)].map((match) => match[1])
    assert.ok(asked.length > 0, file)
    for (const name of asked) assert.ok(handled.has(name), `${file}: ${name}`)
  }
})
