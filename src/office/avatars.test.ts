import { assert, test } from 'orca/testing'
import { readAvatar } from './avatars'
import { memoryFs, slash } from './testdata'

const HOME = '/home/me/.orca/bots/bot-1'
const ASSETS = '/App/assets'
const SVG = '<svg><rect fill="var(--avatar-bg,#b3dbf4)"/><g opacity="var(--avatar-rim,0)"/></svg>'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])

function fs(avatar: unknown, extra: Record<string, string> = {}, color?: string, png?: Uint8Array) {
  const base = memoryFs(new Map(Object.entries({ [`${HOME}/bot.json`]: JSON.stringify({ id: 'b2', avatar, avatarColor: color }), [`${ASSETS}/G1-abc123.svg`]: SVG, ...extra })))
  // 메모리 Fs는 글만 담아 그림 바이트는 따로 줌
  return { ...base, read: async (path: string) => (png && slash(path) === `${HOME}/avatar.png` ? png : base.read(path)) }
}
const svgOf = (a: unknown) => Buffer.from(String((a as { image: string }).image.split('base64,')[1]), 'base64').toString()

test('아바타: mascot은 Orca SVG에 바탕색을 칠해 data URL로', async () => {
  assert.equal(svgOf(await readAvatar(fs('mascot:G1'), HOME, ASSETS)), SVG)
  assert.equal(svgOf(await readAvatar(fs('mascot:G1', {}, '#f4c4cf'), HOME, ASSETS)), SVG.replace('var(--avatar-bg,#b3dbf4)', '#f4c4cf'))
  // 어두운 바탕이면 테두리를 켬
  assert.match(svgOf(await readAvatar(fs('mascot:G1', {}, '#101010'), HOME, ASSETS)), /opacity="1"/)
  assert.equal(await readAvatar(fs('mascot:G1'), HOME, null), null)
  assert.equal(await readAvatar(fs('mascot:Z9'), HOME, ASSETS), null)
})

test('아바타: upload는 PNG일 때만, 이모지는 글자로, 나머지는 null(첫 글자)', async () => {
  const png = await readAvatar(fs('upload:1', {}, undefined, PNG), HOME, ASSETS)
  assert.match((png as { image: string }).image, /^data:image\/png;base64,/)
  assert.equal(await readAvatar(fs('upload:1', { [`${HOME}/avatar.png`]: 'GIF89a' }), HOME, ASSETS), null)
  assert.equal(await readAvatar(fs('upload:1'), HOME, ASSETS), null)
  assert.deepEqual(await readAvatar(fs('🦊'), HOME, ASSETS), { emoji: '🦊' })
  for (const bad of [null, 7, 'mascot:../../x', 'new-kind:1']) assert.equal(await readAvatar(fs(bad), HOME, ASSETS), null)
  assert.equal(await readAvatar(memoryFs(new Map()), HOME, ASSETS), null)
})
