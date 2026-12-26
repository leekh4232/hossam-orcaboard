import { assert, test } from 'orca/testing'
import { createAvatarReader } from './avatars'
import { slashed } from './office/testdata'
import type { Avatar } from './protocol'

const SVG = '<svg><rect fill="var(--avatar-bg,#b3dbf4)"/><g opacity="var(--avatar-rim,0)"/></svg>'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
const text = (value: string) => new TextEncoder().encode(value)
const bot = (value: Record<string, unknown>) => text(JSON.stringify({ agent: 'secret', ...value }))

function setup(more: Record<string, Uint8Array> = {}, assets: string | null = '/app') {
  const files: Record<string, Uint8Array> = {
    '/bots/bot/bot.json': bot({ id: 'a', name: '블로거', avatar: 'mascot:L2' }),
    '/bots/bot-2/bot.json': bot({ id: 'b', name: '개발실장', avatar: 'mascot:N1' }),
    '/app/L2-DQuN_y-1.svg': text(SVG),
    '/app/L2-cut-Cj9b.webp': text('x'),
    '/app/N1-CLSw.svg': text(SVG.replace('<rect', '<rect id="n1"')),
    ...more
  }
  const reads: string[] = []
  const read = createAvatarReader('/bots', assets, slashed({
    list: async (dir: string) => [
      ...new Set(
        Object.keys(files).flatMap((path) =>
          path.startsWith(`${dir}/`) ? path.slice(dir.length + 1).split('/')[0] : []
        )
      )
    ],
    read: async (path: string) => {
      reads.push(path)
      if (!files[path]) throw new Error('없음')
      return files[path]
    },
    stat: async (path: string) => {
      if (!files[path]) throw new Error('없음')
      return { mtimeMs: files[path].length, size: files[path].length }
    }
  }))
  return { read, reads, files }
}
const svgOf = (avatar: Avatar | null) =>
  atob(avatar && 'image' in avatar ? avatar.image.split('base64,')[1] : '')

test('봇 id로 맞춰 설치된 Orca의 캐릭터 그림을 읽는다', async () => {
  const { read } = setup()
  const first = await read('a')
  assert.ok(first && 'image' in first && first.image.startsWith('data:image/svg+xml;base64,'))
  assert.equal(svgOf(first), SVG)
  assert.ok(svgOf(await read('b')).includes('id="n1"'))
})

test('봇에 고른 바탕색을 넣고, 어두운 색이면 테두리를 켠다', async () => {
  const at = (avatarColor: unknown) =>
    setup({ '/bots/bot/bot.json': bot({ id: 'a', avatar: 'mascot:L2', avatarColor }) }).read('a')
  assert.equal(svgOf(await at('#f4c4cf')), SVG.replace('var(--avatar-bg,#b3dbf4)', '#f4c4cf'))
  assert.equal(svgOf(await at('#1f2126')), '<svg><rect fill="#1f2126"/><g opacity="1"/></svg>')
  assert.equal(svgOf(await at('"/><script>')), SVG)
})

test('직접 올린 이미지와 이모지를 쓰는 봇도 된다', async () => {
  const upload = { '/bots/bot/bot.json': bot({ id: 'a', avatar: 'upload:3' }) }
  const image = await setup({ ...upload, '/bots/bot/avatar.png': PNG }).read('a')
  assert.deepEqual(image, { image: 'data:image/png;base64,iVBORw0KGgoBAg==' })
  assert.equal(await setup({ ...upload, '/bots/bot/avatar.png': text('GIF') }).read('a'), null)
  const emoji = setup({ '/bots/bot/bot.json': bot({ id: 'a', avatar: '🦊' }) })
  assert.deepEqual(await emoji.read('a'), { emoji: '🦊' })
})

test('그림을 찾지 못하면 실패하지 않고 null이다', async () => {
  const json = (value: unknown) => ({ '/bots/bot/bot.json': bot({ id: 'a', avatar: value }) })
  assert.equal(await setup().read('없는 봇'), null)
  assert.equal(await setup().read({ id: 'a' }), null)
  assert.equal(await setup({}, null).read('a'), null)
  assert.equal(await setup({ '/app/L2-DQuN_y-1.svg': text('<html>') }).read('a'), null)
  for (const avatar of [null, 'mascot:Z9', 'mascot:../../x', 'new-kind:1', 7]) {
    assert.equal(await setup(json(avatar)).read('a'), null)
  }
  // 다른 봇의 파일이 깨져 있어도 나머지는 찾는다.
  assert.ok(await setup({ '/bots/bot/bot.json': text('{') }).read('b'))
})

test('그림은 한 번만 읽고, 바뀐 캐릭터는 새로 읽는다', async () => {
  const { read, reads, files } = setup()
  await read('a')
  await read('a')
  const pictures = () => reads.filter((path) => path.startsWith('/app/'))
  assert.equal(pictures().length, 1)
  files['/bots/bot/bot.json'] = bot({ id: 'a', avatar: 'mascot:N1' })
  assert.ok(svgOf(await read('a')).includes('id="n1"'))
  assert.equal(pictures().length, 2)
})

test('이 컴퓨터 봇의 사진을 같은 값으로 바꿔 올려도 새 사진을 읽는다(0.9.2)', async () => {
  const { read, files } = setup({ '/bots/bot/bot.json': bot({ id: 'a', avatar: 'upload:1' }), '/bots/bot/avatar.png': PNG })
  const first = await read('a')
  files['/bots/bot/avatar.png'] = new Uint8Array([...PNG, 3, 4])
  const second = await read('a')
  assert.ok(first && second && 'image' in first && 'image' in second)
  assert.notEqual(second.image, first.image)
  // 그림을 없애면 null(첫 글자)
  files['/bots/bot/bot.json'] = bot({ id: 'a', avatar: '' })
  assert.equal(await read('a'), null)
})

test('국기·키캡 이모지는 글자로, 대문자 HEX 바탕색은 칠해서 보인다', async () => {
  const files = Object.fromEntries(['🇰🇷', '1️⃣', '12', 'KR'].map((avatar, at) => [`/bots/e${at}/bot.json`, bot({ id: `e${at}`, avatar })]))
  const { read } = setup({ ...files, '/bots/c/bot.json': bot({ id: 'c', avatar: 'mascot:L2', avatarColor: '#F4C4CF' }) })
  assert.deepEqual([await read('e0'), await read('e1'), await read('e2'), await read('e3')], [{ emoji: '🇰🇷' }, { emoji: '1️⃣' }, null, null])
  assert.ok(svgOf(await read('c')).includes('#F4C4CF'))
})
