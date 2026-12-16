// 백업 폴더를 이 컴퓨터와 비교해 항목별 「새로 만듦 / 바뀜 / 같음 / 손으로 해야 함」을 만들고,
// 주인이 고른 것만 적용하며, 적용한 것을 단계(step)로 남겨 되돌린다.
// orca 호출은 넘겨받은 run(허용 목록)으로만, 파일 쓰기는 botFileRefusal을 통과한 봇 홈 파일에만 한다. 지우는 동작은 없다.
import {
  appendLines,
  fromHomePath,
  missingLines,
  normalizeEol,
  SETTING_LABEL,
  toHomePath,
  withEol,
  type BackupAutomation,
  type BackupConnector,
  type BackupSettings,
  type BackupTool
} from './backup'
import { botFileRefusal, hashBytes, toBytes, toText, type Fs, type ReadBundle } from './backupfs'
import { botSetArgs } from './changes'
import type { Run } from './cli'
import type { BotRecords, RawBot } from './org'
import type { RawFullAutomation, RawPlugin } from './office'
import type { RawRepo } from './projects'
import type { DiffLine, RestoreItem, RestoreStep, SettingValue } from './protocol'
import { compactDiff, diffLines } from './soul'
import { renameSelf, type BotChoice } from './pairing'
import { join } from 'node:path'

export type FileWrite = { rel: string; data: Uint8Array; beforeHash: string | null }

export type RestoreAction =
  | { type: 'setting'; key: keyof BackupSettings; value: SettingValue; before: SettingValue }
  | { type: 'bot-model'; bot: string; model: string | null; effort: string | null }
  | { type: 'files'; bot: string; home: string; files: FileWrite[] }
  | { type: 'lines'; bot: string; home: string; rel: string; lines: string[]; beforeHash: string | null }
  /** 0.9.0 덮어쓰기의 MEMORY.md: 빼는 줄은 Orca의 bot memory forget으로, 더하는 줄은 끝에 */
  | { type: 'memory'; bot: string; home: string; add: string[]; remove: string[]; beforeHash: string }
  | { type: 'automation'; spec: BackupAutomation; runsIn: string; agent: string | null }
  | { type: 'register'; path: string; home: string; name: string; kind: 'git' | 'folder'; hidden: boolean }
  | { type: 'hidden'; repoId: string; name: string; hidden: boolean }
  | { type: 'guides'; data: Uint8Array; beforeHash: string | null }

/** 백업 안 지침 문안·조직 정책 파일의 자리(경로 구분은 /). 복원할 때는 이 컴퓨터의 guidesPath에 씀 */
export const GUIDES_REL = 'settings/guides.json'

export type Planned = { item: RestoreItem; action: RestoreAction | null }

export type LocalState = {
  home: string
  platform: string
  settings: BackupSettings
  bots: RawBot[]
  records: BotRecords
  /** 봇 이름 → 봇 홈(못 찾으면 null) */
  botHomes: Map<string, string | null>
  automations: RawFullAutomation[]
  repos: RawRepo[]
  plugins: RawPlugin[]
  tools: BackupTool[]
  connectors: BackupConnector[]
  /** 이 컴퓨터의 guides.json 경로(~/.orca/hossam-orcaboard/guides.json) */
  guidesPath: string
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '없음' : String(v))
const choice = (m: string | null, e: string | null) => `${m ?? '기본값'} / ${e ?? '기본값'}`
const hashOf = (data: Uint8Array | null) => (data ? hashBytes(data) : null)
const isText = (data: Uint8Array) => !data.subarray(0, 8192).includes(0)

function item(partial: Partial<RestoreItem> & Pick<RestoreItem, 'key' | 'group' | 'name' | 'what' | 'status'>): RestoreItem {
  return {
    before: '',
    after: '',
    diff: [],
    selectable: partial.status === 'new' || partial.status === 'changed',
    note: '',
    ...partial
  }
}

function textDiff(before: string, after: string): DiffLine[] {
  return compactDiff(diffLines(normalizeEol(before), normalizeEol(after)))
}

// ── 비교 ────────────────────────────────────────────────────

function planSettings(incoming: BackupSettings, local: LocalState): Planned[] {
  const out: Planned[] = []
  for (const key of Object.keys(SETTING_LABEL) as (keyof BackupSettings)[]) {
    const label = SETTING_LABEL[key]
    if (!(key in incoming)) continue
    if (key === 'protectedPaths') {
      const have = new Set(local.settings.protectedPaths.map((p) => toHomePath(p, local.home) ?? p))
      const add = incoming.protectedPaths.filter((p) => !have.has(p))
      const next = [...local.settings.protectedPaths, ...add]
      out.push({
        item: item({
          key: 'setting:protectedPaths',
          group: '설정',
          name: label,
          what: '보호 목록',
          status: add.length > 0 ? 'changed' : 'same',
          before: `${local.settings.protectedPaths.length}개`,
          after: add.length > 0 ? `${next.length}개(더함: ${add.join(', ')})` : `${local.settings.protectedPaths.length}개`,
          note: add.length > 0 ? '없는 경로만 더하고 지우지 않습니다.' : ''
        }),
        action: add.length > 0 ? { type: 'setting', key, value: next.join('\n'), before: local.settings.protectedPaths.join('\n') } : null
      })
      continue
    }
    const before = local.settings[key]
    const after = incoming[key]
    const same = before === after
    out.push({
      item: item({ key: `setting:${key}`, group: '설정', name: label, what: '설정', status: same ? 'same' : 'changed', before: show(before), after: show(after) }),
      action: same ? null : { type: 'setting', key, value: after as SettingValue, before: before as SettingValue }
    })
  }
  return out
}

async function readLocal(fs: Fs, home: string, rel: string): Promise<Uint8Array | null> {
  return fs.read(join(home, ...rel.split('/')))
}

/** 이어쓰기에서 이름은 같고 내용이 다른 메모 파일을 나란히 둘 이름: memory/note.md → memory/note.from-<컴퓨터>.md */
export function sideName(rel: string, computer: string, n = 1): string {
  const tag = computer.replace(/[^\w.-]+/g, '_') || 'backup'
  const dot = rel.lastIndexOf('.')
  const stem = dot > rel.lastIndexOf('/') ? rel.slice(0, dot) : rel
  const ext = dot > rel.lastIndexOf('/') ? rel.slice(dot) : ''
  return `${stem}.from-${tag}${n > 1 ? `-${n}` : ''}${ext}`
}

async function planBot(bundle: ReadBundle, pick: BotChoice, local: LocalState, fs: Fs): Promise<Planned[]> {
  const source = pick.source
  const bot = bundle.office.bots.find((b) => b.name === source)!
  const prefix = `bots/${bot.folder}/`
  const key = (s: string) => `bot:${source}:${s}`
  if (pick.mode === 'skip') {
    return [{ item: item({ key: key('skip'), group: '봇', name: source, what: '복구하지 않음', status: 'same', before: '', after: '그대로', note: '이 봇은 복구하지 않습니다.' }), action: null }]
  }
  if (pick.mode === 'new') {
    const name = (pick.newName ?? '').trim()
    return [
      {
        item: item({
          key: key('new'),
          group: '봇',
          name: source,
          what: '새 봇 만들기',
          status: 'manual',
          before: '이 컴퓨터에 없음',
          after: `「${name}」(${bot.agent})`,
          note: `플러그인은 봇을 만들 수 없습니다(Orca에서 주인이 「Create bot」을 눌러야 만들어짐). Orca에서 「${name}」 봇을 ${bot.agent}로 만든 뒤 이 백업을 다시 열어 「${source}」을 덮어쓰기로, 대상을 「${name}」으로 고르면 설정·SOUL.md·기억·스킬이 이어집니다.`
        }),
        action: null
      }
    ]
  }
  const name = pick.target as string
  const mode = pick.mode
  const here = local.bots.find((b) => b.name === name)
  if (!here) {
    return [{ item: item({ key: key('missing'), group: '봇', name: source, what: '대상 봇', status: 'manual', note: `대상 봇 「${name}」이 이 컴퓨터에 없습니다.` }), action: null }]
  }
  const label = source === name ? name : `${source} → ${name}`
  const rename = (text: string) => renameSelf(text, source, name)
  const out: Planned[] = []
  const agentDiffers = here.agent !== bot.agent
  if (agentDiffers) {
    out.push({
      item: item({
        key: key('agent'),
        group: '봇',
        name: label,
        what: 'AI 종류',
        status: 'manual',
        before: here.agent,
        after: bot.agent,
        note: 'AI 종류를 바꾸는 명령이 없어 경고만 합니다. 모델·강도도 맞추지 않습니다.'
      }),
      action: null
    })
  }
  if (bot.model || bot.effort) {
    const rec = local.records.bots[name] ?? null
    const same = rec !== null && rec.model === bot.model && rec.effort === bot.effort
    const keep = mode === 'append'
    out.push({
      item: item({
        key: key('model'),
        group: '봇',
        name: label,
        what: '모델·강도',
        status: keep ? 'same' : agentDiffers ? 'manual' : same ? 'same' : 'changed',
        before: rec ? choice(rec.model, rec.effort) : '알 수 없음(이 플러그인의 기록 없음)',
        after: keep ? '지금 값 유지(이어쓰기)' : choice(bot.model, bot.effort),
        note: keep ? '' : agentDiffers ? 'AI 종류가 달라 맞추지 않습니다.' : rec ? '' : 'Orca에는 지금 값을 읽는 명령이 없어 「전」은 이 플러그인이 기록해 둔 값입니다.'
      }),
      action: keep || agentDiffers || same ? null : { type: 'bot-model', bot: name, model: bot.model, effort: bot.effort }
    })
  }
  const home = local.botHomes.get(name) ?? null
  if (!home) {
    out.push({ item: item({ key: key('home'), group: '봇', name: label, what: '봇 파일', status: 'manual', note: '봇 홈 폴더를 찾지 못해 파일을 맞추지 않습니다.' }), action: null })
    return out
  }
  const incoming = (rel: string) => bundle.files.get(prefix + rel) ?? null
  /** 글 파일은 자기 이름을 대상 이름으로 바꿔 견줌 */
  const incomingText = (rel: string) => {
    const data = incoming(rel)
    return data ? rename(toText(data)) : null
  }

  // SOUL.md: 덮어쓰기만 바꿈(이어쓰기는 지금 것 유지)
  const soulIn = incomingText('SOUL.md')
  if (soulIn !== null) {
    const now = await readLocal(fs, home, 'SOUL.md')
    const nowText = now ? toText(now) : ''
    const next = withEol(soulIn, now ? nowText : null)
    const same = now !== null && normalizeEol(nowText) === normalizeEol(next)
    const keep = mode === 'append' && now !== null
    out.push({
      item: item({
        key: key('SOUL.md'),
        group: '봇',
        name: label,
        what: 'SOUL.md',
        status: keep || same ? 'same' : now === null ? 'new' : 'changed',
        before: now ? `${normalizeEol(nowText).split('\n').length}줄` : '없음',
        after: keep ? '지금 것 유지(이어쓰기)' : `${normalizeEol(next).split('\n').length}줄`,
        diff: keep || same ? [] : textDiff(nowText, next),
        note: keep || same ? '' : `백업 내용으로 통째로 바꿉니다${source !== name ? `(글 안의 「${source}」은 「${name}」으로)` : ''}. 바꾸기 전 원본은 복구 지점에 남습니다.`
      }),
      action: keep || same ? null : { type: 'files', bot: name, home, files: [{ rel: 'SOUL.md', data: toBytes(next), beforeHash: hashOf(now) }] }
    })
  }

  // MEMORY.md: 이어쓰기는 없는 줄만 더함, 덮어쓰기는 백업 내용으로(빼는 줄은 Orca의 bot memory forget으로)
  if (incoming('MEMORY.md')) {
    const data = incomingText('MEMORY.md') as string
    const now = await readLocal(fs, home, 'MEMORY.md')
    const nowText = now ? toText(now) : ''
    const add = missingLines(nowText, data)
    const keepSet = new Set(normalizeEol(data).split('\n').map((l) => l.trim()).filter(Boolean))
    const remove = mode === 'overwrite' ? normalizeEol(nowText).split('\n').map((l) => l.trim()).filter((l) => l && !keepSet.has(l) && !l.startsWith('#')) : []
    const nothing = add.length === 0 && remove.length === 0
    if (!now) {
      out.push({
        item: item({ key: key('MEMORY.md'), group: '봇', name: label, what: 'MEMORY.md', status: 'new', before: '없음', after: `${normalizeEol(data).split('\n').length}줄`, note: '새 파일로 더합니다.' }),
        action: { type: 'files', bot: name, home, files: [{ rel: 'MEMORY.md', data: toBytes(withEol(data, null)), beforeHash: null }] }
      })
    } else {
      out.push({
        item: item({
          key: key('MEMORY.md'),
          group: '봇',
          name: label,
          what: 'MEMORY.md',
          status: nothing ? 'same' : 'changed',
          before: `${normalizeEol(nowText).split('\n').length}줄`,
          after: nothing ? '바꿀 줄 없음' : [add.length ? `${add.length}줄 더함` : '', remove.length ? `${remove.length}줄 뺌` : ''].filter(Boolean).join(', '),
          diff: [...remove.map((text): DiffLine => ({ op: '-', text })), ...add.map((text): DiffLine => ({ op: '+', text }))],
          note: nothing
            ? ''
            : mode === 'overwrite'
              ? '백업 내용으로 맞춥니다. 빼는 줄은 Orca의 `bot memory forget`으로 빼고(다른 방법으로 지운 줄은 Orca가 되살림), 되돌리면 다시 더합니다.'
              : '없는 줄만 끝에 더하고 지우지 않습니다. 되돌리기는 Orca의 `bot memory forget`으로 합니다.'
        }),
        action: nothing ? null : remove.length > 0 ? { type: 'memory', bot: name, home, add, remove, beforeHash: hashBytes(now) } : { type: 'lines', bot: name, home, rel: 'MEMORY.md', lines: add, beforeHash: hashBytes(now) }
      })
    }
  }

  // memory/ 메모: 없는 파일은 더함. 이름이 같고 내용이 다르면 이어쓰기는 나란히 두고, 덮어쓰기는 백업 내용으로 바꿈
  const notes = [...bundle.files.keys()]
    .filter((p) => p.startsWith(prefix + 'memory/') && p.toLowerCase().endsWith('.md'))
    .map((p) => p.slice(prefix.length))
  for (const rel of notes) {
    const data = incomingText(rel) as string
    const now = await readLocal(fs, home, rel)
    if (!now) {
      out.push({
        item: item({ key: key(rel), group: '봇', name: label, what: rel, status: 'new', before: '없음', after: `${normalizeEol(data).split('\n').length}줄`, note: '새 파일로 더합니다.' }),
        action: { type: 'files', bot: name, home, files: [{ rel, data: toBytes(withEol(data, null)), beforeHash: null }] }
      })
      continue
    }
    if (normalizeEol(toText(now)) === normalizeEol(data)) {
      out.push({ item: item({ key: key(rel), group: '봇', name: label, what: rel, status: 'same', before: '같음', after: '같음' }), action: null })
      continue
    }
    if (mode === 'overwrite') {
      const next = withEol(data, toText(now))
      out.push({
        item: item({ key: key(rel), group: '봇', name: label, what: rel, status: 'changed', before: `${normalizeEol(toText(now)).split('\n').length}줄`, after: `${normalizeEol(next).split('\n').length}줄`, diff: textDiff(toText(now), next), note: '백업 내용으로 바꿉니다. 바꾸기 전 원본은 복구 지점에 남습니다.' }),
        action: { type: 'files', bot: name, home, files: [{ rel, data: toBytes(next), beforeHash: hashBytes(now) }] }
      })
      continue
    }
    // 이어쓰기: 기존 파일은 그대로, 백업 것은 다른 이름으로 나란히(이미 같은 것이 있으면 그대로)
    let side = ''
    let sideNow: Uint8Array | null = null
    for (let n = 1; n < 50; n++) {
      side = sideName(rel, bundle.manifest.computer, n)
      sideNow = await readLocal(fs, home, side)
      if (!sideNow || normalizeEol(toText(sideNow)) === normalizeEol(data)) break
    }
    const already = sideNow !== null
    out.push({
      item: item({
        key: key(rel),
        group: '봇',
        name: label,
        what: rel,
        status: already ? 'same' : 'new',
        before: '내용이 다름',
        after: already ? `${side} 있음` : `${side}로 나란히 둠`,
        note: already ? '' : '이어쓰기라 기존 파일은 그대로 두고 백업 것을 다른 이름으로 나란히 둡니다.'
      }),
      action: already ? null : { type: 'files', bot: name, home, files: [{ rel: side, data: toBytes(withEol(data, null)), beforeHash: null }] }
    })
  }

  // skills/: 능력 폴더마다. 이어쓰기는 없는 파일만, 덮어쓰기는 다른 파일을 백업 쪽으로(이 컴퓨터에만 있는 파일은 그대로)
  const skills = new Map<string, string[]>()
  for (const p of bundle.files.keys()) {
    if (!p.startsWith(prefix + 'skills/')) continue
    const rel = p.slice(prefix.length)
    const skill = rel.split('/')[1]
    skills.set(skill, [...(skills.get(skill) ?? []), rel])
  }
  for (const [skill, rels] of skills) {
    const writes: FileWrite[] = []
    const diff: DiffLine[] = []
    let existing = 0
    let kept = 0
    for (const rel of rels.sort()) {
      const raw = incoming(rel)!
      const text = isText(raw)
      const data = text ? toBytes(rename(toText(raw))) : raw
      const now = await readLocal(fs, home, rel)
      if (now) existing++
      if (now && hashBytes(now) === hashBytes(data)) continue
      const next = text ? toBytes(withEol(toText(data), now ? toText(now) : null)) : data
      if (now && text && normalizeEol(toText(now)) === normalizeEol(toText(next))) continue
      if (now && mode === 'append') {
        kept++
        continue
      }
      writes.push({ rel, data: next, beforeHash: hashOf(now) })
      diff.push({ op: ' ', text: `── ${rel} ${now ? '(바뀜)' : '(새 파일)'}` })
      if (text && now) diff.push(...textDiff(toText(now), toText(next)))
      else if (text) diff.push(...normalizeEol(toText(next)).split('\n').slice(0, 20).map((t): DiffLine => ({ op: '+', text: t })))
    }
    const status = writes.length === 0 ? 'same' : existing === 0 ? 'new' : 'changed'
    out.push({
      item: item({
        key: key(`skills/${skill}`),
        group: '봇',
        name: label,
        what: `skills/${skill}`,
        status,
        before: existing === 0 ? '없음' : `파일 ${existing}개`,
        after: writes.length === 0 ? (kept > 0 ? `다른 파일 ${kept}개는 지금 것 유지` : '같음') : `파일 ${writes.length}개 씀${kept > 0 ? `, 다른 파일 ${kept}개 유지` : ''}`,
        diff,
        note: status === 'changed' ? '고르면 백업 쪽 파일로 씁니다(이 컴퓨터에만 있는 파일은 그대로).' : kept > 0 ? '이어쓰기라 내용이 다른 파일은 지금 것을 둡니다.' : ''
      }),
      action: writes.length > 0 ? { type: 'files', bot: name, home, files: writes } : null
    })
  }

  const avatar = incoming('avatar.png')
  if (avatar) {
    const now = await readLocal(fs, home, 'avatar.png')
    const same = now !== null && hashBytes(now) === hashBytes(avatar)
    const keep = mode === 'append' && now !== null
    out.push({
      item: item({
        key: key('avatar.png'),
        group: '봇',
        name: label,
        what: 'avatar.png',
        status: keep || same ? 'same' : now === null ? 'new' : 'changed',
        before: now ? `${Math.round(now.length / 1024)}KB` : '없음',
        after: keep ? '지금 것 유지(이어쓰기)' : `${Math.round(avatar.length / 1024)}KB`
      }),
      action: keep || same ? null : { type: 'files', bot: name, home, files: [{ rel: 'avatar.png', data: avatar, beforeHash: hashOf(now) }] }
    })
  }
  return out
}

function automationText(a: { bot: string | null; rrule: string | null; timezone: string | null; agent: string | null; model: string | null; effort: string | null; runsIn: string | null; resultsTo: string | null }) {
  return `${a.bot ?? '프로젝트'} · ${a.rrule ?? '이벤트'}${a.timezone ? ` (${a.timezone})` : ''} · ${a.agent ?? '봇의 AI'}/${a.model ?? '기본'}/${a.effort ?? '기본'} · ${a.runsIn ?? '-'} → ${a.resultsTo ?? '-'}`
}

function planAutomations(bundle: ReadBundle, local: LocalState, mapped: BotMap): Planned[] {
  const names = new Map(local.bots.map((b) => [b.id, b.name]))
  return bundle.office.automations.map((spec): Planned => {
    const key = `automation:${spec.name}`
    const here = local.automations.find((a) => a.name === spec.name)
    const after = automationText({ ...spec, bot: spec.bot ? (mapped(spec.bot).name ?? spec.bot) : null })
    if (here) {
      const setup = here.bot?.agentSetup ?? null
      const now = {
        bot: here.bot?.botId ? (names.get(here.bot.botId) ?? null) : null,
        rrule: here.rrule ?? null,
        timezone: here.timezone ?? null,
        agent: setup?.agent ?? here.agentId ?? null,
        model: setup?.launch?.model ?? null,
        effort: setup?.launch?.options?.effort ?? null,
        runsIn: here.bot?.runsIn ?? null,
        resultsTo: here.bot?.resultsTo ?? null
      }
      const before = automationText(now)
      const promptSame = normalizeEol(here.prompt ?? '') === normalizeEol(spec.prompt)
      const same = before === after && promptSame
      return {
        item: item({
          key,
          group: '자동화',
          name: spec.name,
          what: '자동화',
          status: same ? 'same' : 'manual',
          before,
          after,
          diff: promptSame ? [] : textDiff(here.prompt ?? '', spec.prompt),
          note: same ? '' : '같은 이름이 있어 차이만 보여 줍니다. 바꾸려면 Orca에서 직접 고치세요.'
        }),
        action: null
      }
    }
    const manual = (note: string): Planned => ({ item: item({ key, group: '자동화', name: spec.name, what: '자동화', status: 'manual', before: '없음', after, note }), action: null })
    if (!spec.bot) return manual('프로젝트 자동화는 대상 프로젝트가 컴퓨터마다 달라 Orca에서 직접 만드세요.')
    // 0.9.0 담당 봇은 고른 대상으로 이어짐(이름이 달라도)
    const target = mapped(spec.bot)
    if (!target.name) return manual(target.why)
    const bot = local.bots.find((b) => b.name === target.name)
    if (!bot) return manual(`담당 봇 「${target.name}」이 이 컴퓨터에 없습니다. 봇을 먼저 만든 뒤 다시 복원하세요.`)
    if (spec.eventOnly || !spec.rrule) return manual('이벤트로 도는 자동화는 커넥터 연결이 먼저라 Orca에서 직접 만드세요.')
    const runsIn = spec.runsIn && spec.runsIn.startsWith('chat:') ? 'chat' : (spec.runsIn ?? 'new')
    const agent = runsIn === 'new' && spec.agent && spec.agent !== bot.agent ? spec.agent : null
    const notes = ['두 컴퓨터에서 같은 일이 두 번 돌지 않게 꺼진 상태로 만듭니다. 켤지는 주인이 정합니다.']
    if (runsIn !== spec.runsIn) notes.push('특정 채팅에서 돌던 자동화라 봇의 채팅(chat)에서 돌게 만듭니다.')
    return {
      item: item({ key, group: '자동화', name: spec.name, what: '자동화', status: 'new', before: '없음', after: `${after} · 꺼짐`, diff: textDiff('', spec.prompt), note: notes.join(' ') }),
      action: { type: 'automation', spec: { ...spec, bot: bot.name }, runsIn, agent }
    }
  })
}

async function planProjects(bundle: ReadBundle, local: LocalState, fs: Fs): Promise<Planned[]> {
  const win = local.platform === 'win32'
  const eq = (a: string | null, b: string | null) => a !== null && b !== null && (win ? a.toLowerCase() === b.toLowerCase() : a === b)
  const out: Planned[] = []
  for (const p of bundle.office.projects) {
    const key = `project:${p.home ?? p.path}`
    const manual = (note: string, after: string = p.kind) => ({
      item: item({ key, group: '프로젝트', name: p.name, what: p.home ?? p.path ?? p.name, status: 'manual' as const, before: '등록 안 됨', after, note }),
      action: null
    })
    if (!p.home) {
      out.push(manual('홈 폴더 밖 경로라 컴퓨터마다 달라 맞추지 않습니다.'))
      continue
    }
    const path = fromHomePath(p.home, local.home, local.platform)
    if (!path) {
      out.push(manual('경로를 이 컴퓨터 경로로 바꾸지 못했습니다.'))
      continue
    }
    const repo = local.repos.find((r) => eq(toHomePath(r.path, local.home), p.home))
    if (repo) {
      const hidden = Boolean(repo.hiddenAt)
      out.push({
        item: item({
          key,
          group: '프로젝트',
          name: p.name,
          what: p.home,
          status: hidden === p.hidden ? 'same' : 'changed',
          before: `등록됨 · ${hidden ? '숨김' : '보임'}`,
          after: `등록됨 · ${p.hidden ? '숨김' : '보임'}`
        }),
        action: hidden === p.hidden ? null : { type: 'hidden', repoId: repo.id, name: repo.displayName, hidden: p.hidden }
      })
      continue
    }
    if ((await fs.real(path)) === null) {
      out.push(
        manual(
          p.remote
            ? `폴더가 없습니다. 받으려면: git clone ${p.remote} "${path}" 뒤 다시 복원하세요(받기는 이 플러그인이 하지 않음).`
            : '폴더가 없고 원격 주소도 없어 손으로 옮겨야 합니다.',
          `${p.kind}${p.hidden ? ' · 숨김' : ''}`
        )
      )
      continue
    }
    out.push({
      item: item({
        key,
        group: '프로젝트',
        name: p.name,
        what: p.home,
        status: 'new',
        before: '등록 안 됨',
        after: `등록(${p.kind === 'git' ? 'git' : '폴더'})${p.hidden ? ' · 숨김' : ''}`,
        note: '같은 종류로 등록합니다. 이미 있는 기록이면 그대로 씁니다.'
      }),
      action: { type: 'register', path, home: p.home, name: p.name, kind: p.kind, hidden: p.hidden }
    })
  }
  return out
}

function planLists(bundle: ReadBundle, local: LocalState, mapped: BotMap): Planned[] {
  const out: Planned[] = []
  for (const p of bundle.office.plugins) {
    if (p.bundled || p.key.endsWith('.hossam-office-manager') || p.key.endsWith('.hossam-orcaboard')) continue
    const here = local.plugins.find((x) => x.pluginKey === p.key)
    const same = here && here.version === p.version
    out.push({
      item: item({
        key: `plugin:${p.key}`,
        group: '플러그인',
        name: p.name,
        what: p.key,
        status: same ? 'same' : 'manual',
        before: here ? `v${here.version}` : '없음',
        after: `v${p.version}`,
        note: same ? '' : here ? `업데이트: orca plugin update ${p.key} (승인은 Orca 화면에서)` : `설치: orca plugin install ${p.source} (승인은 Orca 화면에서)`
      }),
      action: null
    })
  }
  for (const raw of bundle.office.tools) {
    // 0.9.0 봇 도구는 고른 대상 봇의 것과 견줌. 복구하지 않는 봇의 도구는 빼지 않고 원래 이름으로 보임
    const t = raw.bot ? { ...raw, bot: mapped(raw.bot).name ?? raw.bot } : raw
    const here = local.tools.find((x) => x.bot === t.bot && x.name === t.name)
    const where = t.url ?? t.command ?? ''
    out.push({
      item: item({
        key: `tool:${t.bot ?? ''}:${t.name}`,
        group: '도구',
        name: t.bot ? `${t.bot} · ${t.name}` : t.name,
        what: t.bot ? '봇 도구' : 'MCP 서버',
        status: here ? 'same' : 'manual',
        before: here ? '있음' : '없음',
        after: where,
        note: here
          ? ''
          : t.bot
            ? `봇 채팅에서: orca bot tools add ${where} --name ${t.name} (키·헤더는 다시 넣음)`
            : `Orca 설정의 MCP 서버에서 다시 추가: ${where} (env·headers 값은 담지 않았습니다)`
      }),
      action: null
    })
  }
  for (const c of bundle.office.connectors) {
    const here = local.connectors.find((x) => x.service === c.service)
    const missing = c.accounts.filter((a) => !(here?.accounts ?? []).includes(a))
    out.push({
      item: item({
        key: `connector:${c.service}`,
        group: '커넥터',
        name: c.service,
        what: '커넥터',
        status: missing.length === 0 && (!c.connected || here?.connected) ? 'same' : 'manual',
        before: here ? `${here.connected ? '연결됨' : '안 됨'} ${here.accounts.join(', ')}` : '없음',
        after: `${c.connected ? '연결됨' : '안 됨'} ${c.accounts.join(', ')}`,
        note: missing.length > 0 || (c.connected && !here?.connected) ? `다시 연결: orca google connect (계정 ${missing.join(', ') || c.accounts.join(', ')})` : ''
      }),
      action: null
    })
  }
  return out
}

/** 백업과 이 컴퓨터를 비교한 항목 목록. 읽기만 함 */
/** 백업의 봇 이름 → 이 컴퓨터의 대상 봇 이름(복구하지 않거나 새로 만들 봇이면 null과 까닭) */
type BotMap = (source: string) => { name: string | null; why: string }

export function botMap(choices: BotChoice[]): BotMap {
  const by = new Map(choices.map((c) => [c.source, c]))
  return (source) => {
    const c = by.get(source)
    if (!c) return { name: null, why: `담당 봇 「${source}」이 백업에 없습니다.` }
    if ((c.mode === 'append' || c.mode === 'overwrite') && c.target) return { name: c.target, why: '' }
    if (c.mode === 'new') return { name: null, why: `담당 봇을 새 봇 「${c.newName ?? ''}」으로 만들기로 했습니다. 봇을 만든 뒤 다시 복원하세요.` }
    return { name: null, why: `담당 봇 「${source}」은 복구하지 않기로 했습니다.` }
  }
}

/**
 * 백업과 이 컴퓨터를 비교한 항목 목록. 읽기만 함.
 * 0.9.0: 봇은 이름으로 짝짓지 않고 주인이 고른 choices(이어쓰기·덮어쓰기·새 봇·복구 안 함)를 따름
 */
export async function planRestore(bundle: ReadBundle, local: LocalState, fs: Fs, choices: BotChoice[]): Promise<Planned[]> {
  const mapped = botMap(choices)
  const out: Planned[] = [...planSettings(bundle.office.settings, local)]
  for (const bot of bundle.office.bots) {
    const c = choices.find((x) => x.source === bot.name) ?? { source: bot.name, mode: 'skip' as const, target: null, newName: null }
    out.push(...(await planBot(bundle, c, local, fs)))
  }
  out.push(...planAutomations(bundle, local, mapped))
  out.push(...(await planProjects(bundle, local, fs)))
  out.push(...planLists(bundle, local, mapped))
  out.push(...(await planGuides(bundle, local, fs)))
  return out
}

/** guides.json: 백업에 있으면 이 컴퓨터의 파일과 견줌. JSON이 아니면 쓰지 않음 */
async function planGuides(bundle: ReadBundle, local: LocalState, fs: Fs): Promise<Planned[]> {
  const data = bundle.files.get(GUIDES_REL)
  if (!data) return []
  const now = await fs.read(local.guidesPath)
  const base = { key: 'guides', group: '설정' as const, name: 'guides.json', what: '지침 문안·조직 정책' }
  try {
    JSON.parse(toText(data))
  } catch {
    return [{ item: item({ ...base, status: 'manual', note: '백업의 guides.json이 JSON이 아니라 쓰지 않습니다.' }), action: null }]
  }
  const same = now !== null && hashBytes(now) === hashBytes(data)
  return [
    {
      item: item({
        ...base,
        status: same ? 'same' : now === null ? 'new' : 'changed',
        before: now === null ? '없음' : `${now.length}바이트`,
        after: `${data.length}바이트`,
        diff: same || now === null ? [] : compactDiff(diffLines(toText(now), toText(data))),
        note: `이 컴퓨터의 ${local.guidesPath}에 씁니다. 바꾸기 전 파일은 복구 지점에 남깁니다.`
      }),
      action: same ? null : { type: 'guides', data, beforeHash: hashOf(now) }
    }
  ]
}

// ── 적용 ────────────────────────────────────────────────────

export type ApplyContext = {
  run: Run
  fs: Fs
  botsDir: string
  botIds: Set<string>
  /** 바꾸기 전 원본을 남길 복구 지점 폴더 */
  pointDir: string
  setSetting: (key: string, value: SettingValue) => Promise<void>
  knownRepoIds: Set<string>
  guidesPath: string
  /** 그 봇의 적용 전 HOM 기록값(모르면 null) */
  botRecord: (bot: string) => { model: string | null; effort: string | null } | null
}

export type Applied = { name: string; ok: boolean; message: string; steps: RestoreStep[] }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function guardedWrite(ctx: Pick<ApplyContext, 'fs' | 'botsDir' | 'botIds'>, path: string, data: Uint8Array): Promise<void> {
  const why = await botFileRefusal(ctx.fs, path, ctx.botsDir, ctx.botIds)
  if (why) throw new Error(why)
  await ctx.fs.write(path, data)
}

export function automationCreateArgs(a: { spec: BackupAutomation; runsIn: string; agent: string | null }): string[] {
  const s = a.spec
  return [
    'automations',
    'create',
    '--bot',
    s.bot ?? '',
    '--name',
    s.name,
    '--trigger',
    s.rrule ?? '',
    ...(s.timezone ? ['--timezone', s.timezone] : []),
    '--prompt',
    s.prompt,
    ...(a.agent ? ['--agent', a.agent, ...(s.model ? ['--model', s.model] : []), ...(s.effort ? ['--effort', s.effort] : [])] : []),
    '--runs-in',
    a.runsIn,
    ...(s.resultsTo ? ['--results-to', s.resultsTo] : []),
    '--disabled'
  ]
}

let originalSeq = 0

/** 한 항목 적용. 실패해도 던지지 않고 ok:false를 돌려줌. 성공한 단계는 steps에 */
export async function applyOne(p: Planned, ctx: ApplyContext): Promise<Applied> {
  const a = p.action
  const name = `${p.item.group} · ${p.item.name} · ${p.item.what}`
  const steps: RestoreStep[] = []
  if (!a) return { name, ok: false, message: '적용할 것이 없는 항목입니다.', steps }
  try {
    if (a.type === 'setting') {
      await ctx.setSetting(a.key, a.value)
      steps.push({ type: 'setting', key: a.key, before: a.before, after: a.value })
      return { name, ok: true, message: '설정을 바꿨습니다.', steps }
    }
    if (a.type === 'bot-model') {
      await ctx.run(botSetArgs(a.bot, { model: a.model, effort: a.effort }), { purpose: 'bot' })
      steps.push({ type: 'bot-model', bot: a.bot, before: ctx.botRecord(a.bot), after: { model: a.model, effort: a.effort } })
      return { name, ok: true, message: `모델·강도를 ${choice(a.model, a.effort)}(으)로 바꿨습니다.`, steps }
    }
    if (a.type === 'files') {
      // 미리보기 뒤 바뀐 파일이 하나라도 있으면 아무것도 쓰지 않음
      for (const f of a.files) {
        const now = await ctx.fs.read(join(a.home, ...f.rel.split('/')))
        if (hashOf(now) !== f.beforeHash) throw new Error(`미리보기 뒤 바뀌어 쓰지 않습니다: ${f.rel}`)
      }
      for (const f of a.files) {
        const path = join(a.home, ...f.rel.split('/'))
        const now = await ctx.fs.read(path)
        let original: string | null = null
        if (now) {
          original = `originals/${Date.now().toString(36)}-${(originalSeq++).toString(36)}`
          await ctx.fs.write(join(ctx.pointDir, ...original.split('/')), now)
        }
        await guardedWrite(ctx, path, f.data)
        steps.push({ type: 'file', bot: a.bot, path, rel: f.rel, existed: now !== null, beforeHash: hashOf(now), afterHash: hashBytes(f.data), original })
      }
      return { name, ok: true, message: `파일 ${a.files.length}개를 썼습니다.`, steps }
    }
    if (a.type === 'lines') {
      const path = join(a.home, ...a.rel.split('/'))
      const now = await ctx.fs.read(path)
      if (hashOf(now) !== a.beforeHash) throw new Error(`미리보기 뒤 ${a.rel}이 바뀌었습니다. 다시 미리보기 해 주세요.`)
      const next = toBytes(appendLines(now ? toText(now) : '', a.lines))
      await guardedWrite(ctx, path, next)
      steps.push({ type: 'lines', bot: a.bot, path, rel: a.rel, lines: a.lines, beforeHash: a.beforeHash, afterHash: hashBytes(next) })
      return { name, ok: true, message: `${a.rel} 끝에 ${a.lines.length}줄을 더했습니다.`, steps }
    }
    if (a.type === 'memory') {
      const path = join(a.home, 'MEMORY.md')
      const now = await ctx.fs.read(path)
      if (hashOf(now) !== a.beforeHash) throw new Error('미리보기 뒤 MEMORY.md가 바뀌었습니다. 다시 미리보기 해 주세요.')
      const original = `originals/${Date.now().toString(36)}-${(originalSeq++).toString(36)}`
      await ctx.fs.write(join(ctx.pointDir, ...original.split('/')), now as Uint8Array)
      // 빼는 줄은 Orca 명령으로만(파일에서 그냥 지우면 Orca가 되살림)
      const removed: string[] = []
      for (const line of a.remove) {
        await ctx.run(['bot', 'memory', 'forget', '--bot', a.bot, '--fact', line], { purpose: 'memory' })
        removed.push(line)
      }
      const after = await ctx.fs.read(path)
      const add = missingLines(after ? toText(after) : '', a.add.join('\n'))
      const next = toBytes(appendLines(after ? toText(after) : '', add))
      if (add.length > 0) await guardedWrite(ctx, path, next)
      steps.push({ type: 'memory', bot: a.bot, path, added: add, removed, afterHash: hashBytes(add.length > 0 ? next : (after ?? next)), original })
      return { name, ok: true, message: `MEMORY.md를 백업 내용으로 맞췄습니다(${add.length}줄 더함, ${removed.length}줄 뺌).`, steps }
    }
    if (a.type === 'automation') {
      const result = (await ctx.run(automationCreateArgs(a), { purpose: 'restore' })) as { automation?: { id?: string } } | null
      steps.push({ type: 'automation', name: a.spec.name, id: result?.automation?.id ?? '' })
      return { name, ok: true, message: '꺼진 상태로 만들었습니다. 켤지는 Orca 자동화 화면에서 정하세요.', steps }
    }
    if (a.type === 'guides') {
      const now = await ctx.fs.read(ctx.guidesPath)
      if (hashOf(now) !== a.beforeHash) throw new Error('미리보기 뒤 guides.json이 바뀌어 쓰지 않습니다.')
      let original: string | null = null
      if (now) {
        original = `originals/${Date.now().toString(36)}-${(originalSeq++).toString(36)}`
        await ctx.fs.write(join(ctx.pointDir, ...original.split('/')), now)
      }
      await ctx.fs.write(ctx.guidesPath, a.data)
      steps.push({ type: 'guides', path: ctx.guidesPath, existed: now !== null, afterHash: hashBytes(a.data), original })
      return { name, ok: true, message: 'guides.json을 썼습니다. 지침 문안과 조직 정책은 다음 읽기부터 바뀝니다.', steps }
    }
    if (a.type === 'register') {
      const { repo } = (await ctx.run(['repo', 'add', '--path', a.path, '--kind', a.kind], { purpose: 'register' })) as { repo: { id: string } }
      const reused = ctx.knownRepoIds.has(repo.id)
      steps.push({ type: 'register', repoId: repo.id, name: a.name, path: a.path, home: a.home, kind: a.kind, reused })
      if (a.hidden) {
        await ctx.run(['repo', 'hide', '--repo', `id:${repo.id}`])
        steps.push({ type: 'hidden', repoId: repo.id, name: a.name, before: false, after: true })
      }
      return { name, ok: true, message: reused ? '이미 있던 기록을 그대로 썼습니다.' : `등록했습니다${a.hidden ? '(숨김)' : ''}.`, steps }
    }
    await ctx.run(['repo', a.hidden ? 'hide' : 'unhide', '--repo', `id:${a.repoId}`])
    steps.push({ type: 'hidden', repoId: a.repoId, name: a.name, before: !a.hidden, after: a.hidden })
    return { name, ok: true, message: a.hidden ? '숨겼습니다.' : '다시 보이게 했습니다.', steps }
  } catch (error) {
    return { name, ok: false, message: errorText(error), steps }
  }
}

// ── 되돌리기 ─────────────────────────────────────────────────

export type UndoContext = {
  run: Run
  fs: Fs
  botsDir: string
  botIds: Set<string>
  pointDir: string
  guidesPath: string
  getSetting: (key: string) => Promise<unknown>
  setSetting: (key: string, value: SettingValue) => Promise<void>
}

/** 한 단계 되돌리기. 결과 글과, 손으로 할 것인지(manual) */
export async function undoStep(step: RestoreStep, ctx: UndoContext): Promise<{ ok: boolean; manual: boolean; message: string }> {
  try {
    if (step.type === 'setting') {
      const now = await ctx.getSetting(step.key)
      if (JSON.stringify(now) !== JSON.stringify(step.after)) return { ok: false, manual: true, message: `설정 ${step.key}이 또 바뀌어 되돌리지 않습니다.` }
      await ctx.setSetting(step.key, step.before)
      return { ok: true, manual: false, message: `설정 ${step.key}을 되돌렸습니다.` }
    }
    if (step.type === 'bot-model') {
      const before = step.before
      if (!before || (!before.model && !before.effort)) return { ok: false, manual: true, message: `${step.bot}: 적용 전 모델·강도를 몰라 되돌릴 값이 없습니다.` }
      await ctx.run(botSetArgs(step.bot, before), { purpose: 'bot' })
      return { ok: true, manual: false, message: `${step.bot}: 모델·강도를 ${choice(before.model, before.effort)}(으)로 되돌렸습니다.` }
    }
    if (step.type === 'file') {
      if (!step.existed) return { ok: false, manual: true, message: `새로 만든 파일이라 이 플러그인이 지우지 않습니다. 필요 없으면 손으로 지우세요: ${step.path}` }
      const now = await ctx.fs.read(step.path)
      if (hashOf(now) !== step.afterHash) return { ok: false, manual: true, message: `적용 뒤 또 바뀌어 되돌리지 않습니다: ${step.path}` }
      const original = step.original ? await ctx.fs.read(join(ctx.pointDir, ...step.original.split('/'))) : null
      if (!original) return { ok: false, manual: true, message: `복구 지점에서 원본을 찾지 못했습니다: ${step.path}` }
      await guardedWrite(ctx, step.path, original)
      return { ok: true, manual: false, message: `원본으로 되돌렸습니다: ${step.rel}` }
    }
    if (step.type === 'guides') {
      if (step.path !== ctx.guidesPath) return { ok: false, manual: true, message: `다른 컴퓨터 경로라 되돌리지 않습니다: ${step.path}` }
      if (!step.existed) return { ok: false, manual: true, message: `새로 만든 파일이라 이 플러그인이 지우지 않습니다. 필요 없으면 손으로 지우세요: ${step.path}` }
      const now = await ctx.fs.read(step.path)
      if (hashOf(now) !== step.afterHash) return { ok: false, manual: true, message: `적용 뒤 또 바뀌어 되돌리지 않습니다: ${step.path}` }
      const original = step.original ? await ctx.fs.read(join(ctx.pointDir, ...step.original.split('/'))) : null
      if (!original) return { ok: false, manual: true, message: `복구 지점에서 원본을 찾지 못했습니다: ${step.path}` }
      await ctx.fs.write(step.path, original)
      return { ok: true, manual: false, message: '원본으로 되돌렸습니다: guides.json' }
    }
    if (step.type === 'lines') {
      const now = await ctx.fs.read(step.path)
      const text = now ? normalizeEol(toText(now)).split('\n').map((l) => l.trim()) : []
      const present = step.lines.filter((l) => text.includes(l.trim()))
      if (step.rel !== 'MEMORY.md') {
        return { ok: false, manual: true, message: `${step.rel}에 더한 줄 ${present.length}개는 이 플러그인이 지우지 않습니다. 필요 없으면 손으로 지우세요.` }
      }
      // MEMORY.md는 다른 방법으로 지운 줄을 Orca가 되살리므로 Orca 명령으로만 뺌
      for (const line of present) {
        await ctx.run(['bot', 'memory', 'forget', '--bot', step.bot, '--fact', line.trim()], { purpose: 'memory-undo' })
      }
      return { ok: true, manual: false, message: `MEMORY.md에 더한 줄 ${present.length}개를 Orca 메모리 명령으로 뺐습니다.` }
    }
    if (step.type === 'memory') {
      // 더한 줄은 Orca 명령으로 빼고, 뺀 줄은 끝에 다시 더함
      const now = await ctx.fs.read(step.path)
      const lines = now ? normalizeEol(toText(now)).split('\n').map((l) => l.trim()) : []
      for (const line of step.added.filter((l) => lines.includes(l.trim()))) {
        await ctx.run(['bot', 'memory', 'forget', '--bot', step.bot, '--fact', line.trim()], { purpose: 'memory-undo' })
      }
      const after = await ctx.fs.read(step.path)
      const back = missingLines(after ? toText(after) : '', step.removed.join('\n'))
      if (back.length > 0) await guardedWrite(ctx, step.path, toBytes(appendLines(after ? toText(after) : '', back)))
      return { ok: true, manual: false, message: `MEMORY.md: 더한 줄 ${step.added.length}개를 빼고 뺀 줄 ${back.length}개를 다시 더했습니다.` }
    }
    if (step.type === 'automation') {
      return { ok: false, manual: true, message: `자동화 「${step.name}」은 꺼진 채로 둡니다. 이 플러그인은 자동화를 지우지 않으니 필요 없으면 Orca에서 지우세요.` }
    }
    if (step.type === 'register') {
      if (step.reused) return { ok: true, manual: false, message: `${step.name}: 이미 있던 기록이라 되돌릴 것이 없습니다.` }
      await ctx.run(['repo', 'hide', '--repo', `id:${step.repoId}`])
      return { ok: true, manual: false, message: `${step.name}: 등록을 숨김으로 되돌렸습니다(등록 해제는 프로젝트 탭에서).` }
    }
    await ctx.run(['repo', step.before ? 'hide' : 'unhide', '--repo', `id:${step.repoId}`])
    return { ok: true, manual: false, message: `${step.name}: ${step.before ? '다시 숨겼습니다' : '다시 보이게 했습니다'}.` }
  } catch (error) {
    return { ok: false, manual: false, message: errorText(error) }
  }
}
