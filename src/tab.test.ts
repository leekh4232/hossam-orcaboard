import { assert, test } from 'orca/testing'
import { findPluginKey } from './tab'

test('실행 중인 폴더로 자기 이름을 찾는다. 꺼진 옛 설치본이 먼저 나와도 고르지 않는다', async () => {
  const plugins = [
    { pluginKey: 'leekh4232.hossam-orcaboard', source: { kind: 'github', contentHash: null } },
    { pluginKey: 'local.hossam-orcaboard', source: { kind: 'local-path', reference: '/src/board', contentHash: 'e191' } }
  ]
  const list = async () => ({ plugins })
  assert.equal(await findPluginKey(list, '/orca/plugins/local.hossam-orcaboard/e191/'), 'local.hossam-orcaboard')
  // 개발 모드는 원본 폴더에서 바로 돈다
  assert.equal(await findPluginKey(list, '/src/board/'), 'local.hossam-orcaboard')
  await assert.rejects(findPluginKey(list, '/somewhere/else/'))
})
