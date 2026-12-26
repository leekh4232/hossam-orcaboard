// 봇의 캐릭터 그림. 그림은 Orca의 저작물이라 저장소에 넣지 않고, 설치된 Orca 안의 파일을 실행 중에 읽는다.
// Orca가 바뀌어 찾지 못하면 null이고, 화면은 이름 첫 글자를 대신 보인다.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Avatar } from './protocol'

export type Files = {
  list: (dir: string) => Promise<string[]>
  read: (path: string) => Promise<Uint8Array>
  /** 사진이 바뀌었는지 수정 시각·크기로 먼저 본다(0.9.2). 없으면 그때마다 읽는다 */
  stat?: (path: string) => Promise<{ mtimeMs: number; size: number }>
}
export const DISK: Files = { list: (dir) => readdir(dir), read: (path) => readFile(path), stat: (path) => stat(path) }

const PNG = [0x89, 0x50, 0x4e, 0x47]

/** 국기(지역 표시 글자 두 개)와 키캡(1️⃣)은 Extended_Pictographic이 아니어서 따로 본다 */
export const isEmoji = (value: string) => value.length <= 16 && /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3/u.test(value)

function dataUrl(type: string, bytes: Uint8Array): Avatar {
  return { image: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` }
}

/** Orca는 어두운 바탕색에서 캐릭터가 묻히지 않게 밝은 테두리를 켠다. 같은 식으로 잰다 */
function isDark(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(color.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18
}

/** 캐릭터 그림(mascot:<이름>)을 이 컴퓨터의 Orca 그림으로 그린다. 원격 봇 그림에도 쓴다(0.9.1) */
export async function drawMascot(files: Pick<Files, 'list' | 'read'>, assetsDir: string, mascot: string, color: string): Promise<Avatar | null> {
  // 파일 이름은 「N1-<빌드마다 다른 값>.svg」다.
  const names = await files.list(assetsDir)
  const name = names.find((file) => file.startsWith(`${mascot}-`) && file.endsWith('.svg'))
  if (!name) return null
  let svg = new TextDecoder().decode(await files.read(join(assetsDir, name)))
  if (!svg.startsWith('<svg')) return null
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    svg = svg.replace(/var\(--avatar-bg,[^)]*\)/g, color)
    if (isDark(color)) svg = svg.replace(/var\(--avatar-rim,[^)]*\)/g, '1')
  }
  return dataUrl('image/svg+xml', new TextEncoder().encode(svg))
}

/** @param assetsDir 설치된 Orca의 그림 폴더. 찾지 못했으면 null */
export function createAvatarReader(botsDir: string, assetsDir: string | null, files = DISK) {
  const cache = new Map<string, Avatar>()

  // 폴더 이름은 봇 이름이나 id와 다르므로 bot.json의 id로 찾는다. 그 밖의 값은 꺼내지 않는다.
  async function find(id: string) {
    for (const folder of await files.list(botsDir)) {
      try {
        const path = join(botsDir, folder, 'bot.json')
        const bot = JSON.parse(new TextDecoder().decode(await files.read(path)))
        if (bot.id === id) {
          const { avatar, avatarColor } = bot as { avatar: unknown; avatarColor: unknown }
          return { folder, avatar: String(avatar ?? ''), color: String(avatarColor ?? '') }
        }
      } catch {}
    }
    return null
  }

  async function draw(folder: string, avatar: string, color: string): Promise<Avatar | null> {
    const mascot = /^mascot:([A-Z][0-9]+)$/.exec(avatar)?.[1]
    if (mascot && assetsDir) return drawMascot(files, assetsDir, mascot, color)
    if (avatar.startsWith('upload:')) {
      const image = await files.read(join(botsDir, folder, 'avatar.png'))
      return PNG.every((byte, at) => image[at] === byte) ? dataUrl('image/png', image) : null
    }
    return isEmoji(avatar) ? { emoji: avatar } : null
  }

  return async function readAvatar(id: unknown): Promise<Avatar | null> {
    if (typeof id !== 'string') return null
    try {
      const bot = await find(id)
      if (!bot) return null
      // 올린 사진은 값이 같아도 파일이 바뀔 수 있어 수정 시각·크기도 본다(0.9.2)
      const photo = bot.avatar.startsWith('upload:') && files.stat ? await files.stat(join(botsDir, bot.folder, 'avatar.png')).catch(() => null) : null
      const key = JSON.stringify([bot, photo?.mtimeMs, photo?.size])
      const avatar = cache.get(key) ?? (await draw(bot.folder, bot.avatar, bot.color))
      if (avatar) cache.set(key, avatar)
      return avatar
    } catch {
      return null
    }
  }
}
