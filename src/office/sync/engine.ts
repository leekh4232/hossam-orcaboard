// 0.9.0 동기화 계산. 이 컴퓨터의 파일, 다른 컴퓨터들이 올린 내용, 컴퓨터마다 맞춘 때(base)를 받아
// 바꿀 파일·충돌·처음 맞추기 미리보기·멈춘 것(한 번에 많이 지움)·새 base를 돌려준다. 파일을 읽거나 쓰지 않는다.
//
// 규칙
// - 한쪽만 바뀜: 바뀐 쪽을 가져옴. 같으면 아무것도 하지 않음
// - MEMORY.md: 줄 단위로 합침. 양쪽에서 더한 줄은 모두 남기고, 맞춘 때 있던 줄을 저쪽이 지웠으면 이쪽에서도 뺌(Orca 명령으로)
// - SOUL.md·guides.json·메모·스킬: 겹치지 않으면 줄 단위로 합치고, 겹치면 충돌(양쪽 모두 그대로 두고 주인이 고름)
// - 파일 하나를 통째로 지우는 것은 옮기지 않음(지운 쪽은 지운 채, 이쪽은 그대로). 비었거나 통째로 없는 것은 「모두 지움」으로 보지 않음
// - 「이 컴퓨터만」 줄과 비밀값처럼 보이는 줄은 올리지 않고, 합친 뒤 제자리에 다시 넣음
// - 봇 자기 이름은 올릴 때 ⟦이 봇⟧으로 바꾸고 받을 때 이 컴퓨터의 봇 이름으로 되돌림(말머리가 달라도 이어짐)
import { normalizeEol } from '../backup'
import { hashBytes, toBytes, toText } from '../backupfs'
import { recommendTarget, renameSelf, stripTag } from '../pairing'
import type { DiffLine } from '../protocol'
import { compactDiff, diffLines } from '../soul'
import { hideLines, memoryLines, merge3, mergeMemory, restoreHidden, unionText, type Hidden } from './merge'
import type { Categories, Remote, SyncManifest } from './store'

export const SELF = '⟦이 봇⟧'
export const GUIDES_KEY = 'office:guides.json'
/** 한 봇의 MEMORY.md에서 한 번에 이보다 많이(그리고 맞춘 때 줄의 30%보다 많이) 빠지게 되면 멈추고 확인받음 */
export const MASS_REMOVE = 5

export type LocationKind = 'dropbox' | 'gdrive-folder' | 'gdrive' | 'github' | 'folder'
export type Location = { kind: LocationKind; path: string | null; repo: string | null }

export type SyncConfig = {
  version: 1
  location: Location | null
  categories: Categories
  /** 봇 id → 짝 이름(null: 동기화하지 않음). 없으면 저절로(말머리를 뺀 이름) */
  pairs: Record<string, string | null>
  /** 파일 키 → 「이 컴퓨터만」 줄(봇이 읽는 글에는 표시하지 않고 여기에만 둠) */
  localOnly: Record<string, string[]>
  /** 충돌에서 「이쪽 것」을 고른 파일 키 → 밀어낸 저쪽 내용의 sha256 */
  resolved: Record<string, string>
}

export type SyncState = {
  version: 1
  computerId: string
  /** 다른 컴퓨터 id → 파일 키 → 맞춘 때 내용의 sha256(내용은 자료 폴더 sync/objects/에) */
  bases: Record<string, Record<string, string>>
  /** 마지막으로 올린 내용의 지문(같으면 다시 쓰지 않음) */
  lastPublished: string | null
  /** 주고받을 때마다 커지는 번호(Lamport 시계). 컴퓨터 시계가 달라도 어느 맞춘 때가 나중인지 가림 */
  clock?: number
  /** 다른 컴퓨터 id → 파일 키 → 그 base를 정한 때의 번호 */
  marks?: Record<string, Record<string, number>>
}

export function emptyConfig(): SyncConfig {
  return { version: 1, location: null, categories: { guides: true, memory: true, skills: true }, pairs: {}, localOnly: {}, resolved: {} }
}

export type LocalBot = { id: string; name: string; home: string; files: Map<string, Uint8Array> }
export type LocalSide = { bots: LocalBot[]; guides: Uint8Array | null }

/** 파일 키: bot:<짝 이름>\u001f<봇 홈 안 경로>. 봇 이름에 쓰일 수 없는 구분 글자를 씀 */
export const SEP = '\u001f'
export const botKey = (pair: string, rel: string) => `bot:${pair}${SEP}${rel}`

export function categoryOf(rel: string): keyof Categories | null {
  if (rel === 'SOUL.md') return 'guides'
  if (rel === 'MEMORY.md' || (rel.startsWith('memory/') && rel.toLowerCase().endsWith('.md'))) return 'memory'
  if (rel.startsWith('skills/')) return 'skills'
  return null
}

const isText = (data: Uint8Array) => !data.subarray(0, 8192).includes(0)
const sha = (data: Uint8Array | null) => (data ? hashBytes(data) : null)
const eq = (a: Uint8Array | null, b: Uint8Array | null) => sha(a) === sha(b)
const sameLines = (a: string, b: string) => {
  const x = new Set(memoryLines(a))
  const y = new Set(memoryLines(b))
  return x.size === y.size && [...x].every((l) => y.has(l))
}

/** 올릴 모양: 「이 컴퓨터만」·비밀값 줄을 빼고 봇 자기 이름을 ⟦이 봇⟧으로 */
export function viewOf(data: Uint8Array, localOnly: string[], selfName: string | null): { shown: Uint8Array; hidden: Hidden[]; secrets: number } {
  if (!isText(data)) return { shown: data, hidden: [], secrets: 0 }
  const h = hideLines(toText(data), localOnly)
  const shown = selfName ? renameSelf(h.shown, selfName, SELF) : h.shown
  return { shown: toBytes(shown), hidden: h.hidden, secrets: h.secrets }
}

/** 받은 모양을 이 컴퓨터의 파일로: ⟦이 봇⟧을 봇 이름으로 되돌리고 뺀 줄을 제자리에 */
export function unview(shown: Uint8Array, hidden: Hidden[], selfName: string | null): Uint8Array {
  if (!isText(shown)) return shown
  const text = selfName ? renameSelf(toText(shown), SELF, selfName) : toText(shown)
  return toBytes(restoreHidden(text, hidden))
}

/** 봇 짝. 고른 값이 있으면 그것, 없으면 저쪽 짝 이름 가운데 이 봇을 추천하는 것, 그것도 없으면 말머리를 뺀 이름 */
export function pairBots(bots: LocalBot[], config: SyncConfig, remotePairs: string[]): { paired: Map<string, LocalBot>; problems: string[]; skipped: string[] } {
  const names = bots.map((b) => b.name)
  const paired = new Map<string, LocalBot>()
  const problems: string[] = []
  const skipped: string[] = []
  const clash = new Set<string>()
  for (const bot of bots) {
    let pair: string | null
    if (bot.id in config.pairs) pair = config.pairs[bot.id]
    else pair = remotePairs.find((p) => recommendTarget(p, names) === bot.name) ?? (stripTag(bot.name) || bot.name)
    if (pair === null) {
      skipped.push(bot.name)
      continue
    }
    const other = paired.get(pair)
    if (other || clash.has(pair)) {
      if (other) problems.push(`${other.name}와 ${bot.name}가 같은 짝 「${pair}」입니다. 동기화 탭에서 짝을 골라 주세요.`)
      paired.delete(pair)
      clash.add(pair)
      continue
    }
    paired.set(pair, bot)
  }
  return { paired, problems, skipped }
}

export type FileChange = {
  key: string
  botId: string | null
  botName: string | null
  home: string | null
  rel: string
  before: Uint8Array | null
  after: Uint8Array
  /** MEMORY.md면 더할 줄과 뺄 줄(빼기는 Orca 명령으로) */
  memory: { add: string[]; remove: string[] } | null
  /** 어느 컴퓨터에서 온 변경인지 */
  from: string[]
}

/** mine·theirs: 이쪽·저쪽 올릴 모양의 sha256(고를 때 맞춘 때로 씀) */
export type Conflict = { key: string; remoteId: string; remoteName: string; botName: string; rel: string; diff: DiffLine[]; binary: boolean; mine: string; theirs: string }

export type ReviewChoice = 'merge' | 'mine' | 'theirs'
export type ReviewItem = { key: string; botName: string; rel: string; diff: DiffLine[]; onlyMine: string[]; binary: boolean; mineMissing: boolean; theirsMissing: boolean }
export type Review = { remoteId: string; remoteName: string; items: ReviewItem[] }

export type SyncInput = {
  local: LocalSide
  config: SyncConfig
  state: SyncState
  remotes: Remote[]
  /** 맞춘 때 내용(자료 폴더 sync/objects/) */
  base: (sha: string) => Uint8Array | null
  /** 주인이 확인한 처음 맞추기(그 컴퓨터만) */
  review?: { remoteId: string; choices: Record<string, ReviewChoice> } | null
  /** 한 번에 많이 지우는 것을 주인이 확인함 */
  massOk?: boolean
}

export type SyncPlan = {
  changes: FileChange[]
  conflicts: Conflict[]
  reviews: Review[]
  held: string[]
  notes: string[]
  problems: string[]
  /** 한쪽에만 있는 봇(알리기만) */
  oneSided: string[]
  bases: Record<string, Record<string, string>>
  marks: Record<string, Record<string, number>>
  clock: number
  /** 새 base로 남길 내용 */
  objects: Map<string, Uint8Array>
  secrets: number
}

type Slot = { key: string; bot: LocalBot | null; rel: string; selfName: string | null; raw: Uint8Array | null; hidden: Hidden[]; shown: Uint8Array | null }

function memoryApply(text: string, add: string[], remove: string[]): string {
  const gone = new Set(remove)
  const kept = normalizeEol(text)
    .split('\n')
    .filter((l) => !gone.has(l.trim()))
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop()
  const out = [...kept, ...add]
  return out.length > 0 ? out.join('\n') + '\n' : ''
}

const shortDiff = (a: Uint8Array | null, b: Uint8Array | null): DiffLine[] =>
  a && b && !isText(a) ? [] : compactDiff(diffLines(normalizeEol(a ? toText(a) : ''), normalizeEol(b ? toText(b) : '')))

/** 이 컴퓨터의 파일을 키별 칸으로 */
export function localSlots(local: LocalSide, paired: Map<string, LocalBot>, config: SyncConfig): { slots: Map<string, Slot>; secrets: number } {
  const slots = new Map<string, Slot>()
  let secrets = 0
  const add = (key: string, bot: LocalBot | null, rel: string, selfName: string | null, raw: Uint8Array | null) => {
    const v = raw ? viewOf(raw, config.localOnly[key] ?? [], selfName) : null
    secrets += v?.secrets ?? 0
    slots.set(key, { key, bot, rel, selfName, raw, hidden: v?.hidden ?? [], shown: v?.shown ?? null })
  }
  for (const [pair, bot] of paired) {
    for (const [rel, data] of bot.files) {
      const cat = categoryOf(rel)
      if (cat && config.categories[cat]) add(botKey(pair, rel), bot, rel, bot.name, data)
    }
  }
  if (config.categories.guides && local.guides) add(GUIDES_KEY, null, 'guides.json', null, local.guides)
  return { slots, secrets }
}

/** 올릴 manifest와 내용 */
export function buildManifest(
  me: { id: string; name: string; plugin: string; at: number },
  local: LocalSide,
  config: SyncConfig,
  paired: Map<string, LocalBot>,
  state: Pick<SyncState, 'bases' | 'marks' | 'clock'>
): { manifest: SyncManifest; objects: Map<string, Uint8Array>; fingerprint: string } {
  const { slots } = localSlots(local, paired, config)
  const objects = new Map<string, Uint8Array>()
  const bots: SyncManifest['bots'] = {}
  const office: SyncManifest['office'] = {}
  for (const [pair, bot] of paired) bots[pair] = { name: bot.name, files: {} }
  for (const s of slots.values()) {
    if (!s.shown) continue
    const h = hashBytes(s.shown)
    objects.set(h, s.shown)
    if (s.key === GUIDES_KEY) office['guides.json'] = h
    else if (s.bot) bots[pairOfKey(s.key) as string].files[s.rel] = h
  }
  const resolved: Record<string, string> = {}
  for (const [k, v] of Object.entries(config.resolved)) if (slots.has(k)) resolved[k] = v
  const seen: SyncManifest['seen'] = {}
  for (const [rid, keys] of Object.entries(state.bases)) {
    seen[rid] = {}
    for (const [k, h] of Object.entries(keys)) seen[rid][k] = [h, state.marks?.[rid]?.[k] ?? 0]
  }
  const body = { categories: config.categories, bots, office, resolved, seen }
  const manifest: SyncManifest = { format: 'orcaboard-sync', version: 1, computer: { id: me.id, name: me.name }, plugin: me.plugin, at: me.at, clock: state.clock ?? 0, ...body }
  return { manifest, objects, fingerprint: hashBytes(toBytes(JSON.stringify({ ...body, name: me.name }))) }
}

/** 저쪽 manifest의 키 → 내용 */
function remoteFiles(remote: Remote, paired: Map<string, LocalBot>, categories: Categories): { files: Map<string, Uint8Array>; pairs: Set<string> } {
  const files = new Map<string, Uint8Array>()
  const pairs = new Set<string>()
  const m = remote.manifest
  for (const [pair, bot] of Object.entries(m.bots)) {
    if (!paired.has(pair)) continue
    pairs.add(pair)
    for (const [rel, h] of Object.entries(bot.files)) {
      const cat = categoryOf(rel)
      if (!cat || !categories[cat] || !m.categories[cat]) continue
      const data = remote.objects.get(h)
      if (data) files.set(botKey(pair, rel), data)
    }
  }
  if (categories.guides && m.categories.guides && m.office['guides.json']) {
    const data = remote.objects.get(m.office['guides.json'])
    if (data) files.set(GUIDES_KEY, data)
  }
  return { files, pairs }
}

export const pairOfKey = (key: string) => (key.startsWith('bot:') ? key.slice(4, key.indexOf(SEP)) : null)
export const relOfKey = (key: string) => (key === GUIDES_KEY ? 'guides.json' : key.slice(key.indexOf(SEP) + 1))

export function planSync(input: SyncInput): SyncPlan {
  const { config, state } = input
  const remotePairs = [...new Set(input.remotes.flatMap((r) => Object.keys(r.manifest.bots)))]
  const { paired, problems } = pairBots(input.local.bots, config, remotePairs)
  const { slots, secrets } = localSlots(input.local, paired, config)
  const start = new Map([...slots].map(([k, s]) => [k, s.shown]))
  const work = new Map(start)
  const from = new Map<string, string[]>()
  const clock = Math.max(state.clock ?? 0, ...input.remotes.map((r) => r.manifest.clock ?? 0)) + 1
  const plan: SyncPlan = {
    changes: [],
    conflicts: [],
    reviews: [],
    held: [],
    notes: [],
    problems,
    oneSided: [],
    bases: structuredClone(state.bases),
    marks: structuredClone(state.marks ?? {}),
    clock,
    objects: new Map(),
    secrets
  }

  // 한쪽에만 있는 봇은 알리기만
  for (const r of input.remotes) {
    for (const [pair, bot] of Object.entries(r.manifest.bots)) {
      if (!paired.has(pair)) plan.oneSided.push(`${r.manifest.computer.name}에만 있는 봇: ${bot.name}`)
    }
  }
  for (const [pair, bot] of paired) {
    if (input.remotes.length > 0 && !input.remotes.some((r) => pair in r.manifest.bots)) plan.oneSided.push(`이 컴퓨터에만 있는 봇: ${bot.name}`)
  }

  const nameOf = (key: string) => (key === GUIDES_KEY ? '사무실 지침(guides.json)' : (slots.get(key)?.bot?.name ?? paired.get(pairOfKey(key) ?? '')?.name ?? pairOfKey(key) ?? ''))
  const keep = (key: string, h: string, data: Uint8Array, remoteId: string) => {
    plan.objects.set(h, data)
    // 같은 내용이면 번호를 바꾸지 않음(바뀐 것이 없으면 다시 올리지 않게)
    if (plan.bases[remoteId]?.[key] === h) return
    plan.bases[remoteId] = { ...(plan.bases[remoteId] ?? {}), [key]: h }
    plan.marks[remoteId] = { ...(plan.marks[remoteId] ?? {}), [key]: clock }
  }

  for (const remote of [...input.remotes].sort((a, b) => a.manifest.computer.id.localeCompare(b.manifest.computer.id))) {
    const rid = remote.manifest.computer.id
    const rname = remote.manifest.computer.name
    const { files, pairs } = remoteFiles(remote, paired, config.categories)
    const base = state.bases[rid]

    // 처음 맞추는 컴퓨터: 주인이 확인하기 전에는 미리보기만
    if (!base) {
      const confirmed = input.review?.remoteId === rid ? input.review.choices : null
      if (!confirmed) {
        const items: ReviewItem[] = []
        const keys = new Set([...files.keys(), ...[...work.keys()].filter((k) => k === GUIDES_KEY || pairs.has(pairOfKey(k) ?? ''))])
        for (const key of [...keys].sort()) {
          const mine = work.get(key) ?? null
          const theirs = files.get(key) ?? null
          if (eq(mine, theirs)) continue
          const binary = !!((mine && !isText(mine)) || (theirs && !isText(theirs)))
          const onlyMine = binary || !mine ? [] : (() => {
            const t = new Set(normalizeEol(theirs ? toText(theirs) : '').split('\n').map((l) => l.trim()))
            return normalizeEol(toText(mine)).split('\n').filter((l) => l.trim() !== '' && !t.has(l.trim()))
          })()
          items.push({ key, botName: nameOf(key), rel: relOfKey(key), diff: binary ? [] : shortDiff(mine, theirs), onlyMine, binary, mineMissing: !mine, theirsMissing: !theirs })
        }
        plan.reviews.push({ remoteId: rid, remoteName: rname, items })
        continue
      }
      for (const [key, theirs] of files) {
        const mine = work.get(key) ?? null
        const choice = confirmed[key] ?? 'merge'
        let next = mine
        if (!eq(mine, theirs)) {
          if (choice === 'theirs' || !mine) next = theirs
          else if (choice === 'merge' && isText(mine) && isText(theirs)) {
            next =
              relOfKey(key) === 'MEMORY.md'
                ? toBytes(memoryApply(toText(mine), memoryLines(toText(theirs)).filter((l) => !new Set(memoryLines(toText(mine))).has(l)), []))
                : toBytes(unionText(toText(mine), toText(theirs)))
          }
        }
        if (!eq(next, mine)) {
          work.set(key, next)
          from.set(key, [...(from.get(key) ?? []), rname])
        }
        keep(key, hashBytes(theirs), theirs, rid)
      }
      plan.bases[rid] ??= {}
      continue
    }

    // 맞춘 적이 있는 컴퓨터: 세 방향
    const keys = new Set([...files.keys(), ...Object.keys(base).filter((k) => (k === GUIDES_KEY ? config.categories.guides && remote.manifest.categories.guides : pairs.has(pairOfKey(k) ?? '')))])
    // 저쪽 봇의 한 갈래가 통째로 비었으면 그 갈래는 건너뜀(모두 지운 것으로 보지 않음)
    const emptyCats = new Set<string>()
    for (const pair of pairs) {
      for (const cat of ['guides', 'memory', 'skills'] as const) {
        if (!config.categories[cat] || !remote.manifest.categories[cat]) continue
        const had = Object.keys(base).some((k) => pairOfKey(k) === pair && categoryOf(relOfKey(k)) === cat)
        const has = [...files.keys()].some((k) => pairOfKey(k) === pair && categoryOf(relOfKey(k)) === cat)
        if (had && !has) {
          emptyCats.add(`${pair}:${cat}`)
          plan.notes.push(`${rname}의 ${paired.get(pair)?.name ?? pair}에 ${cat === 'guides' ? 'SOUL.md' : cat === 'memory' ? '기억' : '스킬'}이 하나도 없어 지운 것으로 보지 않고 건너뜁니다.`)
        }
      }
    }
    for (const key of [...keys].sort()) {
      const rel = relOfKey(key)
      const pair = pairOfKey(key)
      if (pair && emptyCats.has(`${pair}:${categoryOf(rel)}`)) continue
      const mine = work.get(key) ?? null
      const theirs = files.get(key) ?? null
      // 저쪽이 이쪽 지금 내용으로 맞춘 적이 있으면 그것이 가장 가까운 맞춘 때(저쪽이 받은 뒤 되돌렸으면 되돌린 것을 따름)
      // 번호가 이쪽 base보다 클 때만(더 나중에 맞춘 것일 때만) 씀
      const agreed = remote.manifest.seen[state.computerId]?.[key]
      const newer = !!agreed && !!mine && agreed[0] === hashBytes(mine) && agreed[1] > (state.marks?.[rid]?.[key] ?? -1)
      const baseSha = newer && agreed ? agreed[0] : (base[key] ?? null)
      const old = baseSha ? (input.base(baseSha) ?? (theirs && hashBytes(theirs) === baseSha ? theirs : mine && hashBytes(mine) === baseSha ? mine : null)) : null
      if (baseSha && old) plan.objects.set(baseSha, old)
      if (baseSha && !old) {
        plan.notes.push(`${nameOf(key)} ${rel}: 맞춘 때 내용을 찾지 못해 이번에는 건너뜁니다.`)
        continue
      }
      if (!theirs) {
        // 저쪽에서 파일을 통째로 지웠거나 아직 없음: 이쪽은 그대로 두고, 지운 것은 한 번만 알림
        if (old && mine && eq(mine, old)) plan.notes.push(`${rname}에서 지운 ${nameOf(key)} ${rel}은 이 컴퓨터에서 지우지 않고 남겼습니다.`)
        if (baseSha) {
          const { [key]: _drop, ...rest } = plan.bases[rid] ?? {}
          plan.bases[rid] = rest
          const { [key]: _mark, ...marks } = plan.marks[rid] ?? {}
          plan.marks[rid] = marks
        }
        continue
      }
      let next: Uint8Array | null = mine
      if (eq(mine, theirs)) {
        // 같음
      } else if (mine && remote.manifest.resolved[key] === hashBytes(mine)) {
        // 저쪽 주인이 충돌에서 저쪽 것을 골랐음
        next = theirs
      } else if (rel === 'MEMORY.md' && (!mine || isText(mine))) {
        const b = old ? toText(old) : ''
        if (memoryLines(toText(theirs)).length === 0 && memoryLines(b).length > 0) {
          plan.notes.push(`${rname}의 ${nameOf(key)} MEMORY.md가 비어 있어 지운 것으로 보지 않고 건너뜁니다.`)
          continue
        }
        const m = mergeMemory(b, mine ? toText(mine) : '', toText(theirs))
        const limit = Math.max(MASS_REMOVE, Math.floor(memoryLines(b).length * 0.3))
        if (m.remove.length > limit && !input.massOk) {
          plan.held.push(`${rname}에서 ${nameOf(key)}의 MEMORY.md 줄 ${m.remove.length}개가 지워졌습니다. 한꺼번에 많이 지워져 멈췄습니다. 확인하면 이 컴퓨터에서도 뺍니다.`)
          continue
        }
        next = toBytes(memoryApply(mine ? toText(mine) : '', m.add, m.remove))
      } else if (!mine) {
        // 이쪽에 없던 파일
        if (old) continue // 이쪽에서 지웠음: 지운 채로 둠
        next = theirs
      } else if (old && eq(mine, old)) next = theirs
      else if (old && eq(theirs, old)) next = mine
      else {
        const merged = isText(mine) && isText(theirs) ? merge3(old ? toText(old) : '', toText(mine), toText(theirs)) : { ok: false as const }
        if (merged.ok) next = toBytes(merged.text)
        else {
          plan.conflicts.push({ key, remoteId: rid, remoteName: rname, botName: nameOf(key), rel, diff: shortDiff(mine, theirs), binary: !isText(mine) || !isText(theirs), mine: hashBytes(mine), theirs: hashBytes(theirs) })
          continue
        }
      }
      if (!eq(next, mine)) {
        work.set(key, next)
        from.set(key, [...(from.get(key) ?? []), rname])
      }
      const settled = rel === 'MEMORY.md' && next && isText(next) ? sameLines(toText(next), toText(theirs)) : eq(next, theirs)
      if (settled) keep(key, hashBytes(theirs), theirs, rid)
    }
  }

  // 이 컴퓨터 파일로 바꿀 것
  for (const [key, shown] of work) {
    const before = start.get(key) ?? null
    if (!shown || eq(shown, before)) continue
    const s = slots.get(key)
    const pair = pairOfKey(key)
    const bot = s?.bot ?? (pair ? (paired.get(pair) ?? null) : null)
    const rel = relOfKey(key)
    const raw = s?.raw ?? null
    const after = unview(shown, s?.hidden ?? [], bot?.name ?? null)
    let memory: FileChange['memory'] = null
    if (rel === 'MEMORY.md') {
      const was = new Set(memoryLines(raw ? toText(raw) : ''))
      const now = new Set(memoryLines(toText(after)))
      memory = { add: [...now].filter((l) => !was.has(l)), remove: [...was].filter((l) => !now.has(l)) }
      if (memory.add.length === 0 && memory.remove.length === 0) continue
    }
    plan.changes.push({ key, botId: bot?.id ?? null, botName: bot?.name ?? null, home: bot?.home ?? null, rel, before: raw, after, memory, from: from.get(key) ?? [] })
  }
  return plan
}
