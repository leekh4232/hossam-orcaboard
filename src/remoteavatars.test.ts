import { assert, test } from 'orca/testing'
import { slashed } from './office/testdata'
import { encodePng } from './pngsmall'
import { cardsOf, createPublisher, createRemoteAvatars, drawCard, lineOf, localCards, MAX_IMAGE, parseLine, REMOTE_OK_MS, REMOTE_RETRY_MS, TAG, type Card } from './remoteavatars'

const SVG = '<svg><rect fill="var(--avatar-bg,#b3dbf4)"/><g opacity="var(--avatar-rim,0)"/></svg>'
const text = (value: string) => new TextEncoder().encode(value)
const PNG_B64 = Buffer.from(encodePng({ width: 2, height: 2, pixels: new Uint8Array(16).fill(200) })).toString('base64')
const WEBP_B64 = Buffer.from(text('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ')).toString('base64')

function fakeFiles(files: Record<string, Uint8Array>) {
  return slashed({
    list: async (dir: string) => [
      ...new Set(Object.keys(files).flatMap((path) => (path.startsWith(`${dir}/`) ? path.slice(dir.length + 1).split('/')[0] : [])))
    ],
    read: async (path: string) => {
      if (!files[path]) throw new Error('없음')
      return files[path]
    }
  })
}
const assets = fakeFiles({ '/app/F1-abc.svg': text(SVG), '/app/L2-x.svg': text(SVG) })
const svgOf = (avatar: unknown) => Buffer.from(String((avatar as { image?: string } | null)?.image ?? '').split('base64,')[1] ?? '', 'base64').toString()

test('기록 한 줄에는 id·그림 값·바탕색만 담고, 검사를 통과한 값만 꺼낸다', () => {
  const card: Card = { id: 'bot-1', avatar: 'mascot:F1', color: '#f4c4cf' }
  const line = lineOf(card)
  assert.equal(line, `${TAG}{"id":"bot-1","avatar":"mascot:F1","color":"#f4c4cf"}`)
  assert.deepEqual(parseLine(line), card)
  assert.deepEqual(parseLine(lineOf({ id: 'b', avatar: '🦊', color: '' })), { id: 'b', avatar: '🦊', color: '' })
  assert.deepEqual(parseLine(lineOf({ id: 'b', avatar: 'upload', color: '', image: PNG_B64 })), { id: 'b', avatar: 'upload', color: '', image: PNG_B64 })
  const raw = (value: Record<string, unknown>) => TAG + JSON.stringify({ id: 'b', avatar: 'mascot:F1', color: '', ...value })
  for (const bad of [
    raw({ color: '"/><script>' }),
    raw({ color: '#FFF' }),
    raw({ avatar: 'mascot:../../x' }),
    raw({ avatar: '<img src=x onerror=alert(1)>🦊' }),
    raw({ avatar: 'new-kind:1' }),
    raw({ id: '../a' }),
    raw({ id: 7 }),
    raw({ image: PNG_B64 }),
    raw({ avatar: 'upload' }),
    raw({ avatar: 'upload', image: 'not base64!' }),
    raw({ avatar: 'upload', image: 'A'.repeat(MAX_IMAGE + 4) }),
    `${TAG}{`,
    `${TAG}[]`,
    'orcaboard-avatar/2 {}',
    '구간 표시 바꾸기 건너뜀',
    `${TAG}${'x'.repeat(9000)}`
  ]) {
    assert.equal(parseLine(bad), null, bad.slice(0, 60))
  }
  assert.equal(parseLine(null), null)
})

test('원격 캐릭터는 이 컴퓨터의 Orca 그림으로, 사진은 PNG·WebP 머리글이 맞을 때만 그린다', async () => {
  const mascot = await drawCard({ id: 'a', avatar: 'mascot:F1', color: '#1f2126' }, '/app', assets)
  assert.equal(svgOf(mascot), '<svg><rect fill="#1f2126"/><g opacity="1"/></svg>')
  assert.equal(await drawCard({ id: 'a', avatar: 'mascot:F1', color: '' }, null, assets), null)
  assert.equal(await drawCard({ id: 'a', avatar: 'mascot:Z9', color: '' }, '/app', assets), null)
  assert.deepEqual(await drawCard({ id: 'a', avatar: '🦊', color: '' }, '/app', assets), { emoji: '🦊' })
  assert.deepEqual(await drawCard({ id: 'a', avatar: 'upload', color: '', image: PNG_B64 }, null), { image: `data:image/png;base64,${PNG_B64}` })
  assert.deepEqual(await drawCard({ id: 'a', avatar: 'upload', color: '', image: WEBP_B64 }, null), { image: `data:image/webp;base64,${WEBP_B64}` })
  const gif = Buffer.from(text('GIF89a<svg onload=alert(1)>')).toString('base64')
  assert.equal(await drawCard({ id: 'a', avatar: 'upload', color: '', image: gif }, null), null)
  assert.equal(await drawCard({ id: 'a', avatar: '', color: '' }, '/app', assets), null)
})

test('기록이 여러 번 남았으면 봇마다 마지막 맞는 값을 쓴다', () => {
  const cards = cardsOf([
    { line: lineOf({ id: 'a', avatar: 'mascot:F1', color: '' }) },
    { line: '다른 기록' },
    { line: lineOf({ id: 'b', avatar: '🦊', color: '' }) },
    { line: lineOf({ id: 'a', avatar: 'mascot:L2', color: '#f4c4cf' }) },
    { line: `${TAG}{"id":"a","avatar":"mascot:../x","color":""}` },
    null,
    { line: 3 }
  ])
  assert.deepEqual(cards.get('a'), { id: 'a', avatar: 'mascot:L2', color: '#f4c4cf' })
  assert.deepEqual(cards.get('b'), { id: 'b', avatar: '🦊', color: '' })
  assert.equal(cardsOf('x').size, 0)
})

function remoteSetup(lines: () => Promise<unknown>) {
  let now = 1_000_000
  const calls: string[] = []
  const read = createRemoteAvatars({
    bots: async () => [
      { id: 'local-1', server: null },
      { id: 'remote-1', server: { name: 'studio', on: 'studio-id' } },
      { id: 'remote-2', server: { name: 'studio', on: 'studio-id' } }
    ],
    logs: async (environment) => {
      calls.push(environment)
      return lines()
    },
    assetsDir: '/app',
    files: assets,
    now: () => now
  })
  return { read, calls, later: (ms: number) => (now += ms) }
}

test('원격 봇은 그 컴퓨터의 기록에서 id로 찾고, 서버마다 한 번만 읽는다', async () => {
  const { read, calls } = remoteSetup(async () => ({
    lines: [
      { line: lineOf({ id: 'remote-1', avatar: 'mascot:F1', color: '#f4c4cf' }) },
      { line: lineOf({ id: 'remote-2', avatar: '🐯', color: '' }) },
      // 이 컴퓨터 봇과 id가 다르면(이름이 같아도) 섞이지 않는다
      { line: lineOf({ id: 'local-1', avatar: '🦊', color: '' }) }
    ]
  }))
  assert.equal(svgOf(await read('remote-1')), SVG.replace('var(--avatar-bg,#b3dbf4)', '#f4c4cf'))
  assert.deepEqual(await read('remote-2'), { emoji: '🐯' })
  // 이 컴퓨터 봇(server 없음)은 원격에서 찾지 않는다
  assert.equal(await read('local-1'), null)
  assert.equal(await read('없는-봇'), null)
  assert.equal(await read({ id: 'x' }), null)
  assert.deepEqual(calls, ['studio-id'])
})

test('원격이 꺼졌거나 0.9.0 이하이면 첫 글자로 두고 간격을 두고 다시 읽는다', async () => {
  let state: 'off' | 'old' | 'new' = 'off'
  const { read, calls, later } = remoteSetup(async () => {
    if (state === 'off') throw new Error('연결 안 됨')
    if (state === 'old') return { lines: [{ line: '대시보드 탭이 닫혀 서버를 끔' }] }
    return { lines: [{ line: lineOf({ id: 'remote-2', avatar: '🐯', color: '' }) }] }
  })
  assert.equal(await read('remote-2'), null)
  assert.equal(await read('remote-2'), null)
  assert.equal(calls.length, 1)
  later(REMOTE_RETRY_MS + 1)
  state = 'old'
  assert.equal(await read('remote-2'), null)
  assert.equal(calls.length, 2)
  later(REMOTE_RETRY_MS + 1)
  state = 'new'
  assert.deepEqual(await read('remote-2'), { emoji: '🐯' })
  assert.equal(calls.length, 3)
})

test('남기는 쪽은 봇 id마다 자기 기록의 마지막 줄과 다를 때만 남긴다', async () => {
  let cards: Card[] = [
    { id: 'a', avatar: 'mascot:F1', color: '' },
    { id: 'b', avatar: '🦊', color: '' }
  ]
  const logged: string[] = []
  let kept: string[] | null = []
  let reads = 0
  const publisher = createPublisher({
    cards: async () => cards,
    ownLines: async () => {
      reads++
      if (kept === null) throw new Error('읽지 못함')
      return kept
    },
    log: (line) => logged.push(line)
  })
  assert.equal(await publisher.publish(true), 2)
  kept = [...logged, '다른 기록']
  // 바뀐 것이 없으면 쌓지 않는다. 짧은 확인(full=false)은 자기 기록을 읽지 않는다
  assert.equal(await publisher.publish(false), 0)
  assert.equal(await publisher.publish(true), 0)
  assert.equal(reads, 2)
  // 캐릭터 → 올린 사진: 다음 짧은 확인에서 바로 남긴다
  const photoA: Card = { id: 'a', avatar: 'upload', color: '', image: PNG_B64 }
  cards = [photoA, cards[1]]
  assert.equal(await publisher.publish(false), 1)
  assert.equal(logged.at(-1), lineOf(photoA))
  // 사진 → 다른 사진
  const photoB: Card = { id: 'a', avatar: 'upload', color: '', image: WEBP_B64 }
  cards = [photoB, cards[1]]
  assert.equal(await publisher.publish(false), 1)
  assert.equal(logged.at(-1), lineOf(photoB))
  // A → B → A로 되돌리면 기록 어딘가에 A가 있어도 마지막 줄(B)과 다르므로 다시 남긴다
  cards = [photoA, cards[1]]
  assert.equal(await publisher.publish(false), 1)
  assert.equal(logged.at(-1), lineOf(photoA))
  kept = [...logged]
  assert.equal(await publisher.publish(true), 0)
  // 그림을 없앰
  cards = [{ id: 'a', avatar: '', color: '' }, cards[1]]
  assert.equal(await publisher.publish(false), 1)
  assert.equal(parseLine(logged.at(-1))?.avatar, '')
  // 기록이 밀려났거나 Orca가 다시 켜져 비었으면 10분 확인(full)에서 다시 남긴다
  kept = [lineOf(cards[1])]
  assert.equal(await publisher.publish(false), 0)
  assert.equal(await publisher.publish(true), 1)
  assert.equal(logged.at(-1), lineOf(cards[0]))
  // 자기 기록을 읽지 못하면 이번 실행에서 남긴 줄을 믿고 다시 남기지 않는다
  kept = null
  assert.equal(await publisher.publish(true), 0)
})

test('읽는 쪽은 캐시 시간이 지나면 새 값을 가져오고, 잠깐 읽지 못하면 보이던 그림을 둔다', async () => {
  let lines: unknown = { lines: [{ line: lineOf({ id: 'remote-2', avatar: 'mascot:F1', color: '' }) }] }
  let fail = false
  const { read, calls, later } = remoteSetup(async () => {
    if (fail) throw new Error('잠깐 끊김')
    return lines
  })
  assert.ok(svgOf(await read('remote-2')).startsWith('<svg'))
  // 원격에서 캐릭터 → 사진. 캐시 시간 안에는 원격 명령을 다시 실행하지 않는다
  lines = { lines: [{ line: lineOf({ id: 'remote-2', avatar: 'mascot:F1', color: '' }) }, { line: lineOf({ id: 'remote-2', avatar: 'upload', color: '', image: PNG_B64 }) }] }
  later(REMOTE_OK_MS - 1)
  assert.ok(svgOf(await read('remote-2')).startsWith('<svg'))
  assert.equal(calls.length, 1)
  later(2)
  assert.deepEqual(await read('remote-2'), { image: `data:image/png;base64,${PNG_B64}` })
  assert.equal(calls.length, 2)
  // 잠깐 읽지 못함: 보이던 사진을 그대로 둔다
  fail = true
  later(REMOTE_OK_MS + 1)
  assert.deepEqual(await read('remote-2'), { image: `data:image/png;base64,${PNG_B64}` })
  assert.equal(calls.length, 3)
  // 다시 읽히고 그림을 없앴으면 첫 글자(null)
  fail = false
  lines = { lines: [{ line: lineOf({ id: 'remote-2', avatar: '', color: '' }) }] }
  later(REMOTE_RETRY_MS + 1)
  assert.equal(await read('remote-2'), null)
  assert.equal(calls.length, 4)
  // 같은 서버의 봇 둘을 물어도 캐시 시간에 한 번만 읽는다
  later(REMOTE_OK_MS + 1)
  await Promise.all([read('remote-1'), read('remote-2'), read('remote-2')])
  assert.equal(calls.length, 5)
})

function photo(side: number) {
  // 사진처럼 이웃 칸이 조금씩 다른 그림
  const pixels = new Uint8Array(side * side * 4)
  let seed = 7
  for (let i = 0; i < side * side; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const n = seed % 40
    pixels.set([(i % side) / 2 + n, Math.floor(i / side) / 2 + n, 128 + n, 255], i * 4)
  }
  return encodePng({ width: side, height: side, pixels })
}

test('이 컴퓨터 봇의 값을 읽어 줄로 만들고, 사진은 줄여 담으며 이름·경로는 담지 않는다', async () => {
  const bot = (value: Record<string, unknown>) => text(JSON.stringify({ name: '비밀 이름', agent: 'claude', specialty: '하는 일', ...value }))
  const files = fakeFiles({
    '/bots/one/bot.json': bot({ id: 'a', avatar: 'mascot:F1', avatarColor: '#F4C4CF' }),
    '/bots/two/bot.json': bot({ id: 'b', avatar: 'upload:9' }),
    '/bots/two/avatar.png': photo(512),
    '/bots/three/bot.json': bot({ id: 'c', avatar: 'upload:1' }),
    '/bots/three/avatar.png': text('GIF89a'),
    '/bots/four/bot.json': bot({ id: 'd', avatar: '"><script>' }),
    '/bots/five/bot.json': text('{'),
    '/bots/six/bot.json': bot({ id: '../x', avatar: '🦊' })
  })
  const cards = await localCards('/bots', files)
  const byId = new Map(cards.map((c) => [c.id, c]))
  assert.deepEqual([...byId.keys()].sort(), ['a', 'b', 'c', 'd'])
  assert.deepEqual(byId.get('a'), { id: 'a', avatar: 'mascot:F1', color: '#f4c4cf' })
  const b = byId.get('b')!
  assert.equal(b.avatar, 'upload')
  assert.ok(b.image && b.image.length <= MAX_IMAGE, String(b.image?.length))
  assert.ok((await drawCard(parseLine(lineOf(b))!, null)) !== null)
  // 줄이지 못한 사진, 받지 않는 값은 그림 없이(받는 쪽은 첫 글자)
  assert.deepEqual(byId.get('c'), { id: 'c', avatar: '', color: '' })
  assert.deepEqual(byId.get('d'), { id: 'd', avatar: '', color: '' })
  for (const card of cards) {
    const line = lineOf(card)
    assert.ok(line.length <= 8000)
    assert.ok(!line.includes('비밀 이름') && !line.includes('하는 일') && !line.includes('/bots'))
  }
})

test('짧은 확인은 사진의 수정 시각·크기가 그대로면 avatar.png를 다시 읽지 않는다', async () => {
  const bot = (value: Record<string, unknown>) => text(JSON.stringify({ name: '이름', ...value }))
  const store: Record<string, Uint8Array> = {
    '/bots/one/bot.json': bot({ id: 'a', avatar: 'upload:1' }),
    '/bots/one/avatar.png': photo(64)
  }
  let mtime = 1
  const reads: string[] = []
  const base = fakeFiles(store)
  const files = slashed({
    list: base.list,
    read: async (path: string) => {
      reads.push(path)
      return base.read(path)
    },
    stat: async (path: string) => {
      if (!store[path]) throw new Error('없음')
      return { mtimeMs: mtime, size: store[path].length }
    }
  })
  const shrunk = new Map<string, string | null>()
  const first = (await localCards('/bots', files, shrunk))[0]
  assert.equal(first.avatar, 'upload')
  const photoReads = () => reads.filter((p) => p.endsWith('avatar.png')).length
  assert.equal(photoReads(), 1)
  await localCards('/bots', files, shrunk)
  assert.equal(photoReads(), 1)
  // 같은 값(upload:1)으로 사진만 바꿈: 수정 시각이 달라 다시 읽고 새 사진을 담는다
  store['/bots/one/avatar.png'] = photo(80)
  mtime = 2
  const second = (await localCards('/bots', files, shrunk))[0]
  assert.equal(photoReads(), 2)
  assert.notEqual(second.image, first.image)
  assert.equal(shrunk.size, 1)
  // 사진 파일이 없어지면 그림 없이(받는 쪽은 첫 글자)
  delete store['/bots/one/avatar.png']
  assert.deepEqual((await localCards('/bots', files, shrunk))[0], { id: 'a', avatar: '', color: '' })
})
