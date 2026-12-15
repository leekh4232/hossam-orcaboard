// 봇 프로필 그림. 패널(HTML)이 img로 보일 수 있게 data URL로 넘긴다. Orcaboard의 avatar.read와 같은 규칙
// - upload:<id> → 봇 홈의 avatar.png(PNG 머리글이 맞을 때만)
// - mascot:<글자><숫자> → 설치된 Orca 안의 SVG(Orca 저작물이라 저장소에 넣지 않고 실행 중에 읽음). 바탕색을 bot.json의 avatarColor로
// - 이모지 → 글자 그대로
// 찾지 못하거나 읽지 못하면 null이고, 화면은 이름 첫 글자를 보인다. 파일은 읽기만 한다.
import { join } from 'node:path'
import { toText, type Fs } from './backupfs'
import type { Avatar } from './protocol'

const PNG = [0x89, 0x50, 0x4e, 0x47]

const dataUrl = (type: string, bytes: Uint8Array): Avatar => ({ image: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` })

/** Orca는 어두운 바탕에서 캐릭터가 묻히지 않게 밝은 테두리를 켠다. 같은 식으로 잰다 */
function isDark(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = Number.parseInt(color.slice(at, at + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18
}

/** @param home 봇 홈 폴더(bot.json이 있는 곳) @param assetsDir Orca 그림 폴더. 찾지 못했으면 null */
export async function readAvatar(fs: Fs, home: string, assetsDir: string | null): Promise<Avatar | null> {
  try {
    const raw = await fs.read(join(home, 'bot.json'))
    if (!raw) return null
    const bot = JSON.parse(toText(raw)) as { avatar?: unknown; avatarColor?: unknown }
    const avatar = typeof bot.avatar === 'string' ? bot.avatar : ''
    const color = typeof bot.avatarColor === 'string' ? bot.avatarColor : ''
    const mascot = /^mascot:([A-Z][0-9]+)$/.exec(avatar)?.[1]
    if (mascot) {
      if (!assetsDir) return null
      // 파일 이름은 「G1-<빌드마다 다른 값>.svg」
      const name = (await fs.list(assetsDir)).map((e) => e.name).find((n) => n.startsWith(`${mascot}-`) && n.endsWith('.svg'))
      const data = name ? await fs.read(join(assetsDir, name)) : null
      if (!data) return null
      let svg = toText(data)
      if (!svg.startsWith('<svg')) return null
      if (/^#[0-9a-f]{6}$/i.test(color)) {
        svg = svg.replace(/var\(--avatar-bg,[^)]*\)/g, color)
        if (isDark(color)) svg = svg.replace(/var\(--avatar-rim,[^)]*\)/g, '1')
      }
      return dataUrl('image/svg+xml', new TextEncoder().encode(svg))
    }
    if (avatar.startsWith('upload:')) {
      const image = await fs.read(join(home, 'avatar.png'))
      return image && PNG.every((byte, at) => image[at] === byte) ? dataUrl('image/png', image) : null
    }
    return avatar.length <= 16 && /\p{Extended_Pictographic}/u.test(avatar) ? { emoji: avatar } : null
  } catch {
    return null
  }
}
