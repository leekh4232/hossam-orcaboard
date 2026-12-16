// 다른 컴퓨터 봇의 프로필 그림(0.9.1).
// Orca CLI와 플러그인 API에는 원격 봇의 그림 값을 읽는 기능이 없다. 그래서 각 컴퓨터의 보드가 자기 봇의 그림 값을
// 플러그인 기록(orca.log) 한 줄로 남기고, 다른 컴퓨터의 보드가 `orca plugin logs <자기 key> --environment <서버>`로 읽는다.
// - 한 줄에는 봇 id, 그림 값(mascot:… · 이모지 · 올린 사진이면 upload), 바탕색, 줄인 사진만 담는다. 이름·경로·하는 일은 담지 않는다
// - Orca는 플러그인마다 최근 200줄을 메모리에만 두고(Orca를 다시 켜면 비움) 한 줄은 8192자까지 받는다.
//   그래서 켤 때와 10분마다 자기 기록을 읽어 보고, 봇 id마다 마지막 줄과 다를 때만 다시 남긴다(바뀐 것이 없으면 쌓지 않음)
// - 0.9.2 그 사이에는 20초마다 bot.json과 사진의 수정 시각·크기만 보고, 바뀐 봇을 바로 남긴다. 읽는 쪽은 45초 동안만 캐시한다
// - 원격에서 온 값은 믿지 않는다. 형식·길이·그림 머리글을 검사하고, 걸리면 그 봇은 이름 첫 글자로 보인다
import { join } from 'node:path'
import { DISK, drawMascot, type Files } from './avatars'
import type { Avatar } from './protocol'
import { smallPng } from './pngsmall'

export const TAG = 'orcaboard-avatar/1 '
/** Orca가 받는 한 줄 길이(8192자)보다 넉넉히 작게 */
export const MAX_LINE = 8000
/** 줄인 사진의 base64 길이 한도 */
export const MAX_IMAGE = 7400
const MAX_IMAGE_BYTES = 5600

export type Card = { id: string; avatar: string; color: string; image?: string }

const ID = /^[A-Za-z0-9_-]{1,64}$/
const MASCOT = /^mascot:([A-Z][0-9]{1,3})$/
const COLOR = /^#[0-9a-f]{6}$/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

const isEmoji = (value: string) => value.length <= 16 && /\p{Extended_Pictographic}/u.test(value) && !/[<>"'&\\\s]/.test(value)

function imageType(bytes: Uint8Array): 'image/png' | 'image/webp' | null {
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, at) => bytes[at] === b)) return 'image/png'
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))
  if (bytes.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return null
}

export function lineOf(card: Card): string {
  const value: Card = { id: card.id, avatar: card.avatar, color: card.color }
  if (card.image) value.image = card.image
  return TAG + JSON.stringify(value)
}

/** 기록 한 줄을 검사해 꺼낸다. 형식이 틀리면 null */
export function parseLine(line: unknown): Card | null {
  if (typeof line !== 'string' || !line.startsWith(TAG) || line.length > 8192) return null
  let value: unknown
  try {
    value = JSON.parse(line.slice(TAG.length))
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { id, avatar, color, image } = value as Record<string, unknown>
  if (typeof id !== 'string' || !ID.test(id)) return null
  if (typeof color !== 'string' || (color !== '' && !COLOR.test(color))) return null
  if (typeof avatar !== 'string') return null
  if (avatar === 'upload') {
    if (typeof image !== 'string' || image.length > MAX_IMAGE || !BASE64.test(image)) return null
    return { id, avatar, color, image }
  }
  if (image !== undefined) return null
  if (avatar === '' || MASCOT.test(avatar) || isEmoji(avatar)) return { id, avatar, color }
  return null
}

/** 검사를 통과한 값을 그림으로. 캐릭터는 이 컴퓨터의 Orca 그림으로 그린다 */
export async function drawCard(card: Card, assetsDir: string | null, files: Pick<Files, 'list' | 'read'> = DISK): Promise<Avatar | null> {
  try {
    const mascot = MASCOT.exec(card.avatar)?.[1]
    if (mascot) return assetsDir ? await drawMascot(files, assetsDir, mascot, card.color) : null
    if (card.avatar === 'upload' && card.image) {
      const bytes = Buffer.from(card.image, 'base64')
      if (bytes.length > MAX_IMAGE_BYTES) return null
      const type = imageType(bytes)
      return type ? { image: `data:${type};base64,${bytes.toString('base64')}` } : null
    }
    return card.avatar && isEmoji(card.avatar) ? { emoji: card.avatar } : null
  } catch {
    return null
  }
}

/** 기록 줄들에서 봇 id마다 마지막 값. 검사에 걸린 줄은 건너뛴다(앞의 맞는 값이 남음) */
export function cardsOf(lines: unknown): Map<string, Card> {
  const cards = new Map<string, Card>()
  if (!Array.isArray(lines)) return cards
  for (const entry of lines) {
    const card = parseLine((entry as { line?: unknown } | null)?.line)
    if (card) cards.set(card.id, card)
  }
  return cards
}

// ── 남기는 쪽 ─────────────────────────────────────────────

/** 이 컴퓨터 봇들의 그림 값. 사진은 줄여서 담고, 줄이지 못하면 값만(받는 쪽은 첫 글자)
 * @param shrunk 줄인 사진. 사진의 수정 시각·크기가 그대로면 avatar.png를 다시 읽지 않는다(0.9.2) */
export async function localCards(botsDir: string, files: Pick<Files, 'list' | 'read' | 'stat'> = DISK, shrunk = new Map<string, string | null>()): Promise<Card[]> {
  const cards: Card[] = []
  const used = new Set<string>()
  for (const folder of await files.list(botsDir).catch(() => [] as string[])) {
    try {
      const bot = JSON.parse(new TextDecoder().decode(await files.read(join(botsDir, folder, 'bot.json')))) as Record<string, unknown>
      if (typeof bot.id !== 'string' || !ID.test(bot.id)) continue
      const raw = typeof bot.avatar === 'string' ? bot.avatar : ''
      const color = typeof bot.avatarColor === 'string' && COLOR.test(bot.avatarColor.toLowerCase()) ? bot.avatarColor.toLowerCase() : ''
      if (raw.startsWith('upload:')) {
        const path = join(botsDir, folder, 'avatar.png')
        let file: Uint8Array | null | undefined
        let key: string
        if (files.stat) {
          const info = await files.stat(path).catch(() => null)
          key = `${bot.id}|${raw}|${info ? `${info.mtimeMs}|${info.size}` : '-'}`
          if (!info) file = null
        } else {
          file = await files.read(path).catch(() => null)
          key = `${bot.id}|${raw}|${file?.length ?? 0}`
        }
        if (!shrunk.has(key)) {
          if (file === undefined) file = await files.read(path).catch(() => null)
          shrunk.set(key, file ? smallPng(file, MAX_IMAGE) : null)
        }
        used.add(key)
        const image = shrunk.get(key)
        cards.push(image ? { id: bot.id, avatar: 'upload', color, image } : { id: bot.id, avatar: '', color })
        continue
      }
      const avatar = MASCOT.test(raw) || isEmoji(raw) ? raw : ''
      cards.push({ id: bot.id, avatar, color })
    } catch {}
  }
  for (const key of [...shrunk.keys()]) if (!used.has(key)) shrunk.delete(key)
  return cards
}

export type Publisher = { publish: (full: boolean) => Promise<number> }

/**
 * @param ownLines 자기 플러그인 기록의 줄들. 읽지 못하면 throw
 * @param log orca.log
 */
export function createPublisher(deps: { cards: () => Promise<Card[]>; ownLines: () => Promise<string[]>; log: (line: string) => void }): Publisher {
  /** 봇 id마다 자기 기록의 마지막 줄. 읽는 쪽도 봇 id마다 마지막 줄을 쓴다 */
  const last = new Map<string, string>()
  return {
    /**
     * 남긴 줄 수
     * @param full 자기 기록을 읽어 마지막 줄을 다시 맞춘다(켤 때와 10분마다). 기록이 밀려났거나 Orca가 다시 켜져 비었으면 다시 남기게 된다.
     *   false면 기록을 읽지 않고 이번 실행에서 아는 마지막 줄과만 견준다
     */
    async publish(full) {
      const cards = await deps.cards()
      if (full) {
        try {
          const own = await deps.ownLines()
          last.clear()
          for (const line of own) {
            const card = parseLine(line)
            if (card) last.set(card.id, line)
          }
        } catch {
          // 자기 기록을 읽지 못하면 이번 실행에서 남긴 줄을 그대로 믿는다
        }
      }
      let count = 0
      for (const card of cards) {
        const line = lineOf(card)
        if (line.length > MAX_LINE || last.get(card.id) === line) continue
        deps.log(line)
        last.set(card.id, line)
        count++
      }
      return count
    }
  }
}

// ── 읽는 쪽 ─────────────────────────────────────────────

type Run = (args: string[]) => Promise<unknown>
type BotRow = { id: string; server?: { name: string; on: string } | null }

/** 원격 기록을 다시 읽는 간격. 화면이 물을 때만 읽고, 서버마다 이 시간에 한 번을 넘지 않는다(0.9.2에 10분·3분에서 줄임) */
export const REMOTE_OK_MS = 45_000
export const REMOTE_RETRY_MS = 60_000
const BOTS_MS = 60_000

export function createRemoteAvatars(deps: {
  /** bot list(이 컴퓨터와 원격 봇, server 포함) */
  bots: () => Promise<BotRow[]>
  /** 그 서버의 자기 플러그인 기록 줄들({line}). 읽지 못하면 throw */
  logs: (environment: string) => Promise<unknown>
  assetsDir: string | null
  files?: Pick<Files, 'list' | 'read'>
  now: () => number
}) {
  let bots: { at: number; rows: Promise<Map<string, string | null>> } | null = null
  const servers = new Map<string, { at: number; ok: boolean; cards: Promise<Map<string, Card>> }>()
  /** 서버마다 마지막으로 읽어 낸 값. 잠깐 읽지 못하거나 줄이 밀려났을 때 보이던 그림을 지우지 않는다(0.9.2) */
  const kept = new Map<string, Map<string, Card>>()
  const drawn = new Map<string, Promise<Avatar | null>>()

  const serverOf = async (id: string) => {
    if (!bots || deps.now() - bots.at > BOTS_MS) {
      const rows = deps.bots().then((list) => new Map(list.map((b) => [b.id, b.server?.on ?? null] as const)))
      bots = { at: deps.now(), rows }
      rows.catch(() => {
        if (bots?.rows === rows) bots = null
      })
    }
    return (await bots.rows).get(id) ?? null
  }

  const cardsAt = (environment: string) => {
    const known = servers.get(environment)
    if (known && deps.now() - known.at < (known.ok ? REMOTE_OK_MS : REMOTE_RETRY_MS)) return known.cards
    const entry = { at: deps.now(), ok: true, cards: Promise.resolve(new Map<string, Card>()) }
    entry.cards = deps.logs(environment).then(
      (result) => {
        const found = cardsOf((result as { lines?: unknown } | null)?.lines)
        // 0.9.0 이하이거나 아직 남기지 않았으면 비어 있다. 곧 다시 읽는다
        if (found.size === 0) entry.ok = false
        const cards = new Map([...(kept.get(environment) ?? []), ...found])
        kept.set(environment, cards)
        return cards
      },
      () => {
        entry.ok = false
        return kept.get(environment) ?? new Map<string, Card>()
      }
    )
    servers.set(environment, entry)
    return entry.cards
  }

  /** 원격 봇이면 그 컴퓨터가 남긴 값으로 그린 그림. 이 컴퓨터 봇이거나 찾지 못하면 null */
  return async function readRemote(id: unknown): Promise<Avatar | null> {
    if (typeof id !== 'string' || !ID.test(id)) return null
    try {
      const environment = await serverOf(id)
      if (!environment) return null
      const card = (await cardsAt(environment)).get(id)
      if (!card) return null
      const key = lineOf(card)
      if (!drawn.has(key)) drawn.set(key, drawCard(card, deps.assetsDir, deps.files))
      return await drawn.get(key)!
    } catch {
      return null
    }
  }
}
