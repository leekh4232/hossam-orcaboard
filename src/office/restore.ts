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
import { botFileRefusal, breaksWithoutLines, hashBytes, toBytes, toText, utf8Text, type Fs, type ReadBundle } from './backupfs'
import { botSetArgs, RESET } from './changes'
import type { Run } from './cli'
import type { BotRecords, RawBot } from './org'
import { cleanTool, promptLabel, type RawFullAutomation, type RawPlugin } from './office'
import { pathKey, type RawRepo } from './projects'
import type { DiffLine, FolderPair, RestoreItem, RestoreStep, SettingValue } from './protocol'
import { cleanJson, cleanText, HIDDEN_LINE, isSameButRemoved, keepSecrets, mayBeRemoved } from './secrets'
import { compactDiff, diffLines } from './soul'
import { renameSelf, type BotChoice } from './pairing'
import { join } from 'node:path'
import { say, tr } from '../../panel/i18n.js'

export type FileWrite = { rel: string; data: Uint8Array; beforeHash: string | null; executable?: boolean }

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
  /** 봇 id → 봇 홈(못 찾으면 null) */
  botHomes: Map<string, string | null>
  automations: RawFullAutomation[]
  repos: RawRepo[]
  plugins: RawPlugin[]
  tools: BackupTool[]
  connectors: BackupConnector[]
  /** 이 컴퓨터의 guides.json 경로(~/.orca/hossam-orcaboard/guides.json) */
  guidesPath: string
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? tr`없음` : String(v))
const choice = (m: string | null, e: string | null) => `${m ?? tr`기본값`} / ${e ?? tr`기본값`}`
const hashOf = (data: Uint8Array | null) => (data ? hashBytes(data) : null)

/** 백업을 만들 때 그 자리(파일 경로나 이름)에서 비밀값처럼 보여 뺀 수 */
const removedIn = (bundle: ReadBundle, label: string) => bundle.manifest.filtered?.byFile?.[label] ?? 0

/** 뺀 줄이 있다는 안내. kept는 그대로 둔 이 컴퓨터의 비밀값 줄 수 */
function removedNote(removed: number, kept = 0): string {
  if (removed === 0) return ''
  return [
    tr` 백업을 만들 때 비밀값처럼 보이는 줄 ${removed}곳을 뺐습니다.`,
    kept > 0 ? tr`이 컴퓨터에 있는 그런 줄 ${kept}개는 그대로 둡니다.` : '',
    kept < removed ? tr`빠진 값은 적용한 뒤 직접 넣어야 합니다.` : ''
  ].filter(Boolean).join(' ')
}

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
      const have = new Set(local.settings.protectedPaths.map((p) => pathKey(p, local.home)))
      const add = incoming.protectedPaths.filter((p) => !have.has(pathKey(p, local.home)))
      const next = [...local.settings.protectedPaths, ...add]
      out.push({
        item: item({
          key: 'setting:protectedPaths',
          group: '설정',
          name: label,
          what: tr`보호 목록`,
          status: add.length > 0 ? 'changed' : 'same',
          before: tr`${local.settings.protectedPaths.length}개`,
          after: add.length > 0 ? tr`${next.length}개(더함: ${add.join(', ')})` : tr`${local.settings.protectedPaths.length}개`,
          note: add.length > 0 ? tr`없는 경로만 더하고 지우지 않습니다.` : ''
        }),
        action: add.length > 0 ? { type: 'setting', key, value: next.join('\n'), before: local.settings.protectedPaths.join('\n') } : null
      })
      continue
    }
    const before = local.settings[key]
    const after = incoming[key]
    const same = before === after
    out.push({
      item: item({ key: `setting:${key}`, group: '설정', name: label, what: tr`설정`, status: same ? 'same' : 'changed', before: show(before), after: show(after) }),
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
    return [{ item: item({ key: key('skip'), group: '봇', name: source, what: tr`복구하지 않음`, status: 'same', before: '', after: tr`그대로`, note: tr`이 봇은 복구하지 않습니다.` }), action: null }]
  }
  if (pick.mode === 'new') {
    const name = (pick.newName ?? '').trim()
    return [
      {
        item: item({
          key: key('new'),
          group: '봇',
          name: source,
          what: tr`새 봇 만들기`,
          status: 'manual',
          before: tr`이 컴퓨터에 없음`,
          after: `「${name}」(${bot.agent})`,
          note: tr`플러그인은 봇을 만들 수 없습니다(Orca에서 사용자가 「Create bot」을 눌러야 만들어짐). Orca에서 「${name}」 봇을 ${bot.agent}로 만든 뒤 이 백업을 다시 열어 「${source}」을 덮어쓰기로, 대상을 「${name}」으로 고르면 설정·SOUL.md·기억·스킬이 이어집니다.`
        }),
        action: null
      }
    ]
  }
  const name = pick.target as string
  const mode = pick.mode
  const here = local.bots.find((b) => b.name === name)
  if (!here) {
    return [{ item: item({ key: key('missing'), group: '봇', name: source, what: tr`대상 봇`, status: 'manual', note: tr`대상 봇 「${name}」이 이 컴퓨터에 없습니다.` }), action: null }]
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
        what: tr`AI 종류`,
        status: 'manual',
        before: here.agent,
        after: bot.agent,
        note: tr`AI 종류를 바꾸는 명령이 없어 경고만 합니다. 모델·강도도 맞추지 않습니다.`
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
        what: tr`모델·강도`,
        status: keep ? 'same' : agentDiffers ? 'manual' : same ? 'same' : 'changed',
        before: rec ? choice(rec.model, rec.effort) : tr`알 수 없음(이 플러그인의 기록 없음)`,
        after: keep ? tr`지금 값 유지(이어쓰기)` : choice(bot.model, bot.effort),
        note: keep ? '' : agentDiffers ? tr`AI 종류가 달라 맞추지 않습니다.` : rec ? '' : tr`Orca에는 지금 값을 읽는 명령이 없어 「전」은 이 플러그인이 기록해 둔 값입니다.`
      }),
      action: keep || agentDiffers || same ? null : { type: 'bot-model', bot: name, model: bot.model, effort: bot.effort }
    })
  }
  const home = local.botHomes.get(here.id) ?? null
  if (!home) {
    out.push({ item: item({ key: key('home'), group: '봇', name: label, what: tr`봇 파일`, status: 'manual', note: tr`봇 홈 폴더를 찾지 못해 파일을 맞추지 않습니다.` }), action: null })
    return out
  }
  const incoming = (rel: string) => bundle.files.get(prefix + rel) ?? null
  const executable = new Set(bundle.manifest.executable)
  // 원본 그대로인 복구 지점을 같은 봇에 되돌릴 때는 줄바꿈과 이름까지 그대로 씀
  const exact = bundle.manifest.raw === true && source === name
  /** 대상 봇에 쓸 내용. 글은 자기 이름을 대상 이름으로 바꾸고, 줄이 빠진 글에는 이 컴퓨터의 비밀값 줄을 남김 */
  const contentOf = (rel: string, now: Uint8Array | null) => {
    const raw = incoming(rel)!
    const removed = removedIn(bundle, prefix + rel)
    const text = exact ? null : utf8Text(raw)
    if (text === null) return { data: raw, same: now !== null && hashBytes(now) === hashBytes(raw), removed, note: '' }
    const nowText = now ? toText(now) : null
    // 스킬의 코드에서는 이름을 바꾸지 않음. 글자만 같은 변수나 주소가 바뀌면 돌지 않음
    const renamed = breaksWithoutLines(rel) ? text : rename(text)
    const { text: full, kept } = removed > 0 && nowText !== null ? keepSecrets(nowText, renamed) : { text: renamed, kept: 0 }
    const data = toBytes(withEol(full, nowText))
    const same = nowText !== null && (normalizeEol(nowText) === normalizeEol(toText(data)) || (removed > 0 && isSameButRemoved(nowText, renamed.replace(/^\uFEFF/, ''), removed)))
    return { data, same, removed, note: removedNote(removed, kept) }
  }
  const lineCount = (data: Uint8Array) => tr`${normalizeEol(toText(data)).split('\n').length}줄`

  // SOUL.md: 덮어쓰기만 바꿈(이어쓰기는 지금 것 유지)
  if (incoming('SOUL.md')) {
    const now = await readLocal(fs, home, 'SOUL.md')
    const next = contentOf('SOUL.md', now)
    const keep = next.same || (mode === 'append' && now !== null)
    out.push({
      item: item({
        key: key('SOUL.md'),
        group: '봇',
        name: label,
        what: 'SOUL.md',
        status: keep ? 'same' : now === null ? 'new' : 'changed',
        before: now ? lineCount(now) : tr`없음`,
        after: mode === 'append' && now !== null ? tr`지금 것 유지(이어쓰기)` : lineCount(next.data),
        diff: keep ? [] : textDiff(now ? toText(now) : '', toText(next.data)),
        note: keep ? '' : tr`백업 내용으로 통째로 바꿉니다${source !== name ? tr`(글 안의 「${source}」은 「${name}」으로)` : ''}. 바꾸기 전 원본은 복구 지점에 남습니다.${next.note}`
      }),
      action: keep ? null : { type: 'files', bot: name, home, files: [{ rel: 'SOUL.md', data: next.data, beforeHash: hashOf(now) }] }
    })
  }

  // MEMORY.md: 이어쓰기는 없는 줄만 더함, 덮어쓰기는 백업 내용으로(빼는 줄은 Orca의 bot memory forget으로)
  if (incoming('MEMORY.md')) {
    const now = await readLocal(fs, home, 'MEMORY.md')
    const next = contentOf('MEMORY.md', now)
    const data = toText(next.data)
    const nowText = now ? toText(now) : ''
    const add = missingLines(nowText, data)
    // 줄이 빠진 백업이면 여기에만 있는 비밀값 줄은 백업이 뺀 것일 수 있어 빼지 않음
    const keepSet = new Set(normalizeEol(data).split('\n').map((l) => l.trim()).filter(Boolean))
    const remove = mode === 'overwrite' ? normalizeEol(nowText).split('\n').map((l) => l.trim()).filter((l) => l && !keepSet.has(l) && !l.startsWith('#') && !(next.removed > 0 && mayBeRemoved(l))) : []
    const nothing = add.length === 0 && remove.length === 0
    if (!now) {
      out.push({
        item: item({ key: key('MEMORY.md'), group: '봇', name: label, what: 'MEMORY.md', status: 'new', before: tr`없음`, after: lineCount(next.data), note: tr`새 파일로 더합니다.${next.note}` }),
        action: { type: 'files', bot: name, home, files: [{ rel: 'MEMORY.md', data: next.data, beforeHash: null }] }
      })
    } else {
      out.push({
        item: item({
          key: key('MEMORY.md'),
          group: '봇',
          name: label,
          what: 'MEMORY.md',
          status: nothing ? 'same' : 'changed',
          before: tr`${normalizeEol(nowText).split('\n').length}줄`,
          after: nothing ? tr`바꿀 줄 없음` : [add.length ? tr`${add.length}줄 더함` : '', remove.length ? tr`${remove.length}줄 뺌` : ''].filter(Boolean).join(', '),
          diff: [...remove.map((text): DiffLine => ({ op: '-', text })), ...add.map((text): DiffLine => ({ op: '+', text }))],
          note: nothing
            ? ''
            : (mode === 'overwrite'
                ? tr`백업 내용으로 맞춥니다. 빼는 줄은 Orca의 \`bot memory forget\`으로 빼고(다른 방법으로 지운 줄은 Orca가 되살림). 되돌리려면 복구 지점을 가져옵니다.`
                : tr`없는 줄만 끝에 더하고 지우지 않습니다. 더한 줄을 빼려면 Orca의 \`bot memory forget\`을 씁니다.`) + next.note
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
    const now = await readLocal(fs, home, rel)
    const next = contentOf(rel, now)
    if (!now) {
      out.push({
        item: item({ key: key(rel), group: '봇', name: label, what: rel, status: 'new', before: tr`없음`, after: lineCount(next.data), note: tr`새 파일로 더합니다.${next.note}` }),
        action: { type: 'files', bot: name, home, files: [{ rel, data: next.data, beforeHash: null }] }
      })
      continue
    }
    if (next.same) {
      out.push({ item: item({ key: key(rel), group: '봇', name: label, what: rel, status: 'same', before: tr`같음`, after: tr`같음` }), action: null })
      continue
    }
    if (mode === 'overwrite') {
      out.push({
        item: item({ key: key(rel), group: '봇', name: label, what: rel, status: 'changed', before: lineCount(now), after: lineCount(next.data), diff: textDiff(toText(now), toText(next.data)), note: tr`백업 내용으로 바꿉니다. 바꾸기 전 원본은 복구 지점에 남습니다.${next.note}` }),
        action: { type: 'files', bot: name, home, files: [{ rel, data: next.data, beforeHash: hashBytes(now) }] }
      })
      continue
    }
    // 이어쓰기: 기존 파일은 그대로, 백업 것은 다른 이름으로 나란히(이미 같은 것이 있으면 그대로)
    const beside = contentOf(rel, null)
    let side = ''
    let sideNow: Uint8Array | null = null
    for (let n = 1; n < 50; n++) {
      side = sideName(rel, bundle.manifest.computer, n)
      sideNow = await readLocal(fs, home, side)
      if (!sideNow || normalizeEol(toText(sideNow)) === normalizeEol(toText(beside.data))) break
    }
    const already = sideNow !== null
    out.push({
      item: item({
        key: key(rel),
        group: '봇',
        name: label,
        what: rel,
        status: already ? 'same' : 'new',
        before: tr`내용이 다름`,
        after: already ? tr`${side} 있음` : tr`${side}로 나란히 둠`,
        note: already ? '' : tr`이어쓰기라 기존 파일은 그대로 두고 백업 것을 다른 이름으로 나란히 둡니다.${beside.note}`
      }),
      action: already ? null : { type: 'files', bot: name, home, files: [{ rel: side, data: beside.data, beforeHash: null }] }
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
    let removed = ''
    for (const rel of rels.sort()) {
      const now = await readLocal(fs, home, rel)
      const next = contentOf(rel, now)
      if (now) existing++
      if (next.same) continue
      if (now && mode === 'append') {
        kept++
        continue
      }
      const nextText = utf8Text(next.data)
      // 줄이 빠졌거나(비밀값) 글자가 깨진(0.9.47까지는 UTF-8이 아닌 글을 깨뜨려 담음) 파일을 쓰면 스크립트가 말없이 망가짐
      const lost = breaksWithoutLines(rel) && next.removed > 0
      const garbled = !exact && nextText?.includes('\uFFFD') && !(now && toText(now).includes('\uFFFD') && utf8Text(now) !== null)
      if (lost || garbled) {
        out.push({
          item: item({
            key: key(rel),
            group: '봇',
            name: label,
            what: rel,
            status: 'manual',
            before: now ? tr`내용이 다름` : tr`없음`,
            after: tr`쓰지 않음`,
            diff: textDiff(now ? toText(now) : '', toText(incoming(rel)!)),
            note: lost
              ? tr`백업을 만들 때 비밀값처럼 보이는 줄 ${next.removed}곳을 빼서 온전하지 않은 파일이라 저절로 쓰지 않습니다. 쓰려면 백업 안의 ${prefix}${rel}을 꺼내 빠진 줄(「${HIDDEN_LINE}」 자리, 0.9.47까지의 백업에는 표시가 없음)을 채워 직접 넣어 주세요.`
              : tr`백업에 글자가 깨진 채 담긴 파일(UTF-8이 아닌 글)이라 저절로 쓰지 않습니다. 원래 컴퓨터에서 직접 옮겨 주세요.`
          }),
          action: null
        })
        continue
      }
      writes.push({ rel, data: next.data, beforeHash: hashOf(now), executable: executable.has(prefix + rel) })
      if (next.note) removed += ` ${rel}:${next.note}`
      diff.push({ op: ' ', text: `── ${rel} ${now ? tr`(바뀜)` : tr`(새 파일)`}` })
      if (nextText !== null && now) diff.push(...textDiff(toText(now), nextText))
      else if (nextText !== null) diff.push(...normalizeEol(nextText).split('\n').slice(0, 20).map((t): DiffLine => ({ op: '+', text: t })))
    }
    const status = writes.length === 0 ? 'same' : existing === 0 ? 'new' : 'changed'
    out.push({
      item: item({
        key: key(`skills/${skill}`),
        group: '봇',
        name: label,
        what: `skills/${skill}`,
        status,
        before: existing === 0 ? tr`없음` : tr`파일 ${existing}개`,
        after: writes.length === 0 ? (kept > 0 ? tr`다른 파일 ${kept}개는 지금 것 유지` : tr`같음`) : tr`파일 ${writes.length}개 씀${kept > 0 ? tr`, 다른 파일 ${kept}개 유지` : ''}`,
        diff,
        note: ((status === 'changed' ? tr`고르면 백업 쪽 파일로 씁니다(이 컴퓨터에만 있는 파일은 그대로).` : kept > 0 ? tr`이어쓰기라 내용이 다른 파일은 지금 것을 둡니다.` : '') + removed).trim()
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
        before: now ? `${Math.round(now.length / 1024)}KB` : tr`없음`,
        after: keep ? tr`지금 것 유지(이어쓰기)` : `${Math.round(avatar.length / 1024)}KB`
      }),
      action: keep || same ? null : { type: 'files', bot: name, home, files: [{ rel: 'avatar.png', data: avatar, beforeHash: hashOf(now) }] }
    })
  }
  return out
}

function automationText(a: { bot: string | null; rrule: string | null; timezone: string | null; agent: string | null; model: string | null; effort: string | null; runsIn: string | null; resultsTo: string | null }) {
  return `${a.bot ?? tr`프로젝트`} · ${a.rrule ?? tr`이벤트`}${a.timezone ? ` (${a.timezone})` : ''} · ${a.agent ?? tr`봇의 AI`}/${a.model ?? tr`기본`}/${a.effort ?? tr`기본`} · ${a.runsIn ?? '-'} → ${a.resultsTo ?? '-'}`
}

function planAutomations(bundle: ReadBundle, local: LocalState, mapped: BotMap): Planned[] {
  const names = new Map(local.bots.map((b) => [b.id, b.name]))
  const botOf = (a: RawFullAutomation) => (a.bot?.botId ? (names.get(a.bot.botId) ?? null) : null)
  // 이름이 같은 자동화가 봇마다 있을 수 있어 담당 봇까지 같은 것끼리, 그것도 여럿이면 차례대로 짝지음
  const paired = new Set<RawFullAutomation>()
  const seen = new Map<string, number>()
  return bundle.office.automations.map((spec): Planned => {
    const base = `automation:${spec.bot ?? ''}:${spec.name}`
    const nth = (seen.get(base) ?? 0) + 1
    seen.set(base, nth)
    const key = nth === 1 ? base : `${base}:${nth}`
    const removed = removedIn(bundle, promptLabel(spec.name, spec.bot)) || removedIn(bundle, promptLabel(spec.name))
    const owner = spec.bot ? mapped(spec.bot).name : null
    const here = spec.bot && !owner ? undefined : local.automations.find((a) => !paired.has(a) && a.name === spec.name && botOf(a) === owner)
    if (here) paired.add(here)
    const after = automationText({ ...spec, bot: spec.bot ? (mapped(spec.bot).name ?? spec.bot) : null })
    if (here) {
      const setup = here.bot?.agentSetup ?? null
      const now = {
        bot: botOf(here),
        rrule: here.rrule ?? null,
        timezone: here.timezone ?? null,
        agent: setup?.agent ?? here.agentId ?? null,
        model: setup?.launch?.model ?? null,
        effort: setup?.launch?.options?.effort ?? null,
        runsIn: here.bot?.runsIn ?? null,
        resultsTo: here.bot?.resultsTo ?? null
      }
      const before = automationText(now)
      const promptSame = normalizeEol(here.prompt ?? '') === normalizeEol(spec.prompt) || (removed > 0 && isSameButRemoved(here.prompt ?? '', spec.prompt, removed))
      const same = before === after && promptSame
      return {
        item: item({
          key,
          group: '자동화',
          name: spec.name,
          what: tr`자동화`,
          status: same ? 'same' : 'manual',
          before,
          after,
          diff: promptSame ? [] : textDiff(here.prompt ?? '', spec.prompt),
          note: same ? '' : tr`같은 이름이 있어 차이만 보여 줍니다. 바꾸려면 Orca에서 직접 고치세요.`
        }),
        action: null
      }
    }
    const manual = (note: string): Planned => ({ item: item({ key, group: '자동화', name: spec.name, what: tr`자동화`, status: 'manual', before: tr`없음`, after, note }), action: null })
    if (!spec.bot) return manual(tr`프로젝트 자동화는 대상 프로젝트가 컴퓨터마다 달라 Orca에서 직접 만드세요.`)
    // 0.9.0 담당 봇은 고른 대상으로 이어짐(이름이 달라도)
    const target = mapped(spec.bot)
    if (!target.name) return manual(target.why)
    const bot = local.bots.find((b) => b.name === target.name)
    if (!bot) return manual(tr`담당 봇 「${target.name}」이 이 컴퓨터에 없습니다. 봇을 먼저 만든 뒤 다시 복원하세요.`)
    if (spec.eventOnly || !spec.rrule) return manual(tr`이벤트로 도는 자동화는 커넥터 연결이 먼저라 Orca에서 직접 만드세요.`)
    const runsIn = spec.runsIn && spec.runsIn.startsWith('chat:') ? 'chat' : (spec.runsIn ?? 'new')
    const agent = runsIn === 'new' && spec.agent && spec.agent !== bot.agent ? spec.agent : null
    const notes = [tr`두 컴퓨터에서 같은 일이 두 번 돌지 않게 꺼진 상태로 만듭니다. 켤지는 사용자가 정합니다.`]
    const others = [...new Set(local.automations.filter((a) => a.name === spec.name).map((a) => botOf(a) ?? tr`프로젝트`))]
    if (others.length > 0) notes.push(tr`이름이 같은 자동화가 이미 있습니다(담당: ${others.join(', ')}). 담당을 옮긴 것이면 고르지 마세요.`)
    if (runsIn !== spec.runsIn) notes.push(tr`특정 채팅에서 돌던 자동화라 봇의 채팅(chat)에서 돌게 만듭니다.`)
    return {
      item: item({ key, group: '자동화', name: spec.name, what: tr`자동화`, status: 'new', before: tr`없음`, after: tr`${after} · 꺼짐`, diff: textDiff('', spec.prompt), note: notes.join(' ') + removedNote(removed) }),
      action: { type: 'automation', spec: { ...spec, bot: bot.name }, runsIn, agent }
    }
  })
}

const slashes = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')

/** 백업에서 홈 폴더 밖에 있던 프로젝트들의 바로 위 폴더(적힌 순서, 겹치지 않게) */
export function outsideFolders(projects: { home: string | null; path: string | null }[]): string[] {
  return [...new Set(projects.flatMap(({ home, path }) => (home || !path ? [] : [path.replace(/[\\/]+$/, '').replace(/(?<=[\\/])[^\\/]*$/, '')])))]
}

/** 짝지은 폴더로 옮겨 본 경로. 맞는 짝이 없으면 null. 백업한 컴퓨터가 Windows일 수 있어 대소문자와 빗금은 가리지 않는다 */
export function movedPath(path: string, folders: FolderPair[], platform: string): string | null {
  const from = slashes(path)
  // 겹치는 짝이면 더 안쪽 폴더의 것
  const pair = folders
    .filter((one) => one.from && one.to && `${from}/`.toLowerCase().startsWith(`${slashes(one.from)}/`.toLowerCase()))
    .sort((a, b) => slashes(b.from).length - slashes(a.from).length)[0]
  if (!pair) return null
  const rest = from.slice(slashes(pair.from).length).split('/').filter(Boolean)
  if (rest.includes('..')) return null
  const mark = platform === 'win32' ? '\\' : '/'
  return [pair.to.replace(/[\\/]+$/, ''), ...rest].join(mark)
}

async function planProjects(bundle: ReadBundle, local: LocalState, fs: Fs, folders: FolderPair[]): Promise<Planned[]> {
  const out: Planned[] = []
  for (const p of bundle.office.projects) {
    const key = `project:${p.home ?? p.path}`
    const manual = (note: string, after: string = p.kind) => ({
      item: item({ key, group: '프로젝트', name: p.name, what: p.home ?? p.path ?? p.name, status: 'manual' as const, before: tr`등록 안 됨`, after, note }),
      action: null
    })
    const what = p.home ?? p.path ?? p.name
    const path = p.home ? fromHomePath(p.home, local.home, local.platform) : movedPath(p.path ?? '', folders, local.platform)
    if (!path) {
      out.push(manual(p.home ? tr`경로를 이 컴퓨터 경로로 바꾸지 못했습니다.` : tr`홈 폴더 밖 경로라 컴퓨터마다 다릅니다. 위 「홈 폴더 밖 프로젝트」에서 이 컴퓨터의 폴더를 적으면 등록할 수 있습니다.`))
      continue
    }
    const at = pathKey(path, local.home)
    const repo = local.repos.find((r) => pathKey(r.path, local.home) === at)
    if (repo) {
      const hidden = Boolean(repo.hiddenAt)
      out.push({
        item: item({
          key,
          group: '프로젝트',
          name: p.name,
          what,
          status: hidden === p.hidden ? 'same' : 'changed',
          before: tr`등록됨 · ${hidden ? tr`숨김` : tr`보임`}`,
          after: tr`등록됨 · ${p.hidden ? tr`숨김` : tr`보임`}`
        }),
        action: hidden === p.hidden ? null : { type: 'hidden', repoId: repo.id, name: repo.displayName, hidden: p.hidden }
      })
      continue
    }
    if ((await fs.real(path)) === null) {
      out.push(
        manual(
          p.remote
            ? tr`폴더가 없습니다. 받으려면: git clone ${p.remote} "${path}" 뒤 다시 복원하세요(받기는 이 플러그인이 하지 않음).`
            : tr`폴더가 없고 원격 주소도 없어 손으로 옮겨야 합니다.`,
          `${p.kind}${p.hidden ? tr` · 숨김` : ''}`
        )
      )
      continue
    }
    out.push({
      item: item({
        key,
        group: '프로젝트',
        name: p.name,
        what,
        status: 'new',
        before: tr`등록 안 됨`,
        after: tr`등록(${p.kind === 'git' ? 'git' : tr`폴더`})${p.hidden ? tr` · 숨김` : ''}`,
        note: tr`같은 종류로 등록합니다. 이미 있는 기록이면 그대로 씁니다.`
      }),
      action: { type: 'register', path, home: p.home ?? path, name: p.name, kind: p.kind, hidden: p.hidden }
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
        before: here ? `v${here.version}` : tr`없음`,
        after: `v${p.version}`,
        note: same ? '' : here ? tr`업데이트: orca plugin update ${p.key} (승인은 Orca 화면에서)` : tr`설치: orca plugin install ${p.source} (승인은 Orca 화면에서)`
      }),
      action: null
    })
  }
  for (const raw of bundle.office.tools) {
    // 0.9.0 봇 도구는 고른 대상 봇의 것과 견줌. 복구하지 않는 봇의 도구는 빼지 않고 원래 이름으로 보임
    // 0.9.47까지의 백업에는 도구의 비밀값이 남아 있을 수 있어 보이기 전에 다시 거름
    const { tool } = cleanTool(raw)
    const t = tool.bot ? { ...tool, bot: mapped(tool.bot).name ?? tool.bot } : tool
    const here = local.tools.find((x) => x.bot === t.bot && x.name === t.name)
    const where = t.url ?? t.command ?? ''
    out.push({
      item: item({
        key: `tool:${t.bot ?? ''}:${t.name}`,
        group: '도구',
        name: t.bot ? `${t.bot} · ${t.name}` : t.name,
        what: t.bot ? tr`봇 도구` : tr`MCP 서버`,
        status: here ? 'same' : 'manual',
        before: here ? tr`있음` : tr`없음`,
        after: where,
        note: here
          ? ''
          : t.bot
            ? tr`봇 채팅에서: orca bot tools add ${where} --name ${t.name} (키·헤더는 다시 넣음)`
            : tr`Orca 설정의 MCP 서버에서 다시 추가: ${where} (env·headers 값은 담지 않았습니다)`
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
        what: tr`커넥터`,
        status: missing.length === 0 && (!c.connected || here?.connected) ? 'same' : 'manual',
        before: here ? `${here.connected ? tr`연결됨` : tr`안 됨`} ${here.accounts.join(', ')}` : tr`없음`,
        after: `${c.connected ? tr`연결됨` : tr`안 됨`} ${c.accounts.join(', ')}`,
        note: missing.length > 0 || (c.connected && !here?.connected) ? tr`다시 연결: orca google connect (계정 ${missing.join(', ') || c.accounts.join(', ')})` : ''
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
    if (!c) return { name: null, why: tr`담당 봇 「${source}」이 백업에 없습니다.` }
    if ((c.mode === 'append' || c.mode === 'overwrite') && c.target) return { name: c.target, why: '' }
    if (c.mode === 'new') return { name: null, why: tr`담당 봇을 새 봇 「${c.newName ?? ''}」으로 만들기로 했습니다. 봇을 만든 뒤 다시 복원하세요.` }
    return { name: null, why: tr`담당 봇 「${source}」은 복구하지 않기로 했습니다.` }
  }
}

/**
 * 백업과 이 컴퓨터를 비교한 항목 목록. 읽기만 함.
 * 0.9.0: 봇은 이름으로 짝짓지 않고 주인이 고른 choices(이어쓰기·덮어쓰기·새 봇·복구 안 함)를 따름
 */
export async function planRestore(bundle: ReadBundle, local: LocalState, fs: Fs, choices: BotChoice[], folders: FolderPair[] = []): Promise<Planned[]> {
  const mapped = botMap(choices)
  const out: Planned[] = [...planSettings(bundle.office.settings, local)]
  for (const bot of bundle.office.bots) {
    const c = choices.find((x) => x.source === bot.name) ?? { source: bot.name, mode: 'skip' as const, target: null, newName: null }
    out.push(...(await planBot(bundle, c, local, fs)))
  }
  out.push(...planAutomations(bundle, local, mapped))
  out.push(...(await planProjects(bundle, local, fs, folders)))
  out.push(...planLists(bundle, local, mapped))
  out.push(...(await planGuides(bundle, local, fs)))
  // 비교 화면에는 비밀값 줄을 가려서 보임(쓰는 내용은 그대로)
  return out.map((p) => ({ ...p, item: { ...p.item, diff: p.item.diff.map((d) => ({ ...d, text: cleanText(d.text, true).text })) } }))
}

/** guides.json: 백업에 있으면 이 컴퓨터의 파일과 견줌. JSON이 아니면 쓰지 않음 */
async function planGuides(bundle: ReadBundle, local: LocalState, fs: Fs): Promise<Planned[]> {
  const data = bundle.files.get(GUIDES_REL)
  if (!data) return []
  const now = await fs.read(local.guidesPath)
  const base = { key: 'guides', group: '설정' as const, name: 'guides.json', what: tr`지침 문안·조직 정책` }
  try {
    JSON.parse(toText(data))
  } catch {
    return [{ item: item({ ...base, status: 'manual', note: tr`백업의 guides.json이 JSON이 아니라 쓰지 않습니다.` }), action: null }]
  }
  const removed = removedIn(bundle, GUIDES_REL)
  const same = now !== null && (hashBytes(now) === hashBytes(data) || (removed > 0 && cleanJson(toText(now)).text === toText(data)))
  if (removed > 0 && now !== null && !same) {
    return [{ item: item({ ...base, status: 'manual', before: tr`내용이 다름`, after: tr`쓰지 않음`, diff: compactDiff(diffLines(toText(now), toText(data))), note: tr`온전하지 않은 문안이라 지금 파일을 저절로 덮지 않습니다.${removedNote(removed)}` }), action: null }]
  }
  return [
    {
      item: item({
        ...base,
        status: same ? 'same' : now === null ? 'new' : 'changed',
        before: now === null ? tr`없음` : tr`${now.length}바이트`,
        after: tr`${data.length}바이트`,
        diff: same || now === null ? [] : compactDiff(diffLines(toText(now), toText(data))),
        note: tr`이 컴퓨터의 ${local.guidesPath}에 씁니다. 바꾸기 전 파일은 복구 지점에 남깁니다.${removedNote(removed)}`
      }),
      action: same ? null : { type: 'guides', data, beforeHash: hashOf(now) }
    }
  ]
}

// ── 적용 ────────────────────────────────────────────────────

type ApplyContext = {
  run: Run
  fs: Fs
  botsDir: string
  botIds: Set<string>
  /** 바꾸기 전 원본을 남길 복구 지점 폴더 */
  pointDir: string
  setSetting: (key: string, value: SettingValue) => Promise<void>
  knownRepoIds: Set<string>
  guidesPath: string
  /** 봇 이름 → Orca 명령의 --bot 값(org.ts botRef) */
  botRef: (name: string) => string
  /** 그 봇의 적용 전 HOM 기록값(모르면 null) */
  botRecord: (bot: string) => { model: string | null; effort: string | null } | null
}

export type Applied = { name: string; ok: boolean; message: string; steps: RestoreStep[] }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function guardedWrite(ctx: Pick<ApplyContext, 'fs' | 'botsDir' | 'botIds'>, path: string, data: Uint8Array, executable = false): Promise<void> {
  const why = await botFileRefusal(ctx.fs, path, ctx.botsDir, ctx.botIds)
  if (why) throw new Error(why)
  await ctx.fs.write(path, data, executable)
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
  const name = `${say(p.item.group)} · ${p.item.name} · ${p.item.what}`
  const steps: RestoreStep[] = []
  if (!a) return { name, ok: false, message: tr`적용할 것이 없는 항목입니다.`, steps }
  try {
    if (a.type === 'setting') {
      await ctx.setSetting(a.key, a.value)
      steps.push({ type: 'setting', key: a.key, before: a.before, after: a.value })
      return { name, ok: true, message: tr`설정을 바꿨습니다.`, steps }
    }
    if (a.type === 'bot-model') {
      // 비어 있으면 Orca 기본값이다. 보내지 않으면 지금 값이 남는다
      await ctx.run(botSetArgs(ctx.botRef(a.bot), { model: a.model ?? RESET, effort: a.effort ?? RESET }), { purpose: 'bot' })
      steps.push({ type: 'bot-model', bot: a.bot, before: ctx.botRecord(a.bot), after: { model: a.model, effort: a.effort } })
      return { name, ok: true, message: tr`모델·강도를 ${choice(a.model, a.effort)}(으)로 바꿨습니다.`, steps }
    }
    if (a.type === 'files') {
      // 미리보기 뒤 바뀐 파일이 하나라도 있으면 아무것도 쓰지 않음
      for (const f of a.files) {
        const now = await ctx.fs.read(join(a.home, ...f.rel.split('/')))
        if (hashOf(now) !== f.beforeHash) throw new Error(tr`미리보기 뒤 바뀌어 쓰지 않습니다: ${f.rel}`)
      }
      for (const f of a.files) {
        const path = join(a.home, ...f.rel.split('/'))
        const now = await ctx.fs.read(path)
        let original: string | null = null
        if (now) {
          original = `originals/${Date.now().toString(36)}-${(originalSeq++).toString(36)}`
          await ctx.fs.write(join(ctx.pointDir, ...original.split('/')), now)
        }
        await guardedWrite(ctx, path, f.data, f.executable)
        steps.push({ type: 'file', bot: a.bot, path, rel: f.rel, existed: now !== null, beforeHash: hashOf(now), afterHash: hashBytes(f.data), original })
      }
      return { name, ok: true, message: tr`파일 ${a.files.length}개를 썼습니다.`, steps }
    }
    if (a.type === 'lines') {
      const path = join(a.home, ...a.rel.split('/'))
      const now = await ctx.fs.read(path)
      if (hashOf(now) !== a.beforeHash) throw new Error(tr`미리보기 뒤 ${a.rel}이 바뀌었습니다. 다시 미리보기 해 주세요.`)
      const next = toBytes(appendLines(now ? toText(now) : '', a.lines))
      await guardedWrite(ctx, path, next)
      steps.push({ type: 'lines', bot: a.bot, path, rel: a.rel, lines: a.lines, beforeHash: a.beforeHash, afterHash: hashBytes(next) })
      return { name, ok: true, message: tr`${a.rel} 끝에 ${a.lines.length}줄을 더했습니다.`, steps }
    }
    if (a.type === 'memory') {
      const path = join(a.home, 'MEMORY.md')
      const now = await ctx.fs.read(path)
      if (hashOf(now) !== a.beforeHash) throw new Error(tr`미리보기 뒤 MEMORY.md가 바뀌었습니다. 다시 미리보기 해 주세요.`)
      const original = `originals/${Date.now().toString(36)}-${(originalSeq++).toString(36)}`
      await ctx.fs.write(join(ctx.pointDir, ...original.split('/')), now as Uint8Array)
      // 빼는 줄은 Orca 명령으로만(파일에서 그냥 지우면 Orca가 되살림)
      const removed: string[] = []
      for (const line of a.remove) {
        const result = (await ctx.run(['bot', 'memory', 'forget', '--bot', ctx.botRef(a.bot), '--fact', line], { purpose: 'memory' })) as { forgot?: boolean } | null
        if (result?.forgot === true) removed.push(line)
      }
      const left = a.remove.length - removed.length
      const after = await ctx.fs.read(path)
      const add = missingLines(after ? toText(after) : '', a.add.join('\n'))
      const next = toBytes(appendLines(after ? toText(after) : '', add))
      if (add.length > 0) await guardedWrite(ctx, path, next)
      steps.push({ type: 'memory', bot: a.bot, path, added: add, removed, afterHash: hashBytes(add.length > 0 ? next : (after ?? next)), original })
      const counts = tr`${add.length}줄 더함, ${removed.length}줄 뺌`
      if (left > 0) return { name, ok: false, message: tr`MEMORY.md에서 ${left}줄을 Orca가 빼지 못해 남아 있습니다(${counts}).`, steps }
      return { name, ok: true, message: tr`MEMORY.md를 백업 내용으로 맞췄습니다(${counts}).`, steps }
    }
    if (a.type === 'automation') {
      const result = (await ctx.run(automationCreateArgs({ ...a, spec: { ...a.spec, bot: a.spec.bot && ctx.botRef(a.spec.bot) } }), { purpose: 'restore' })) as { automation?: { id?: string } } | null
      steps.push({ type: 'automation', name: a.spec.name, id: result?.automation?.id ?? '' })
      return { name, ok: true, message: tr`꺼진 상태로 만들었습니다. 켤지는 Orca 자동화 화면에서 정하세요.`, steps }
    }
    if (a.type === 'guides') {
      const now = await ctx.fs.read(ctx.guidesPath)
      if (hashOf(now) !== a.beforeHash) throw new Error(tr`미리보기 뒤 guides.json이 바뀌어 쓰지 않습니다.`)
      let original: string | null = null
      if (now) {
        original = `originals/${Date.now().toString(36)}-${(originalSeq++).toString(36)}`
        await ctx.fs.write(join(ctx.pointDir, ...original.split('/')), now)
      }
      await ctx.fs.write(ctx.guidesPath, a.data)
      steps.push({ type: 'guides', path: ctx.guidesPath, existed: now !== null, afterHash: hashBytes(a.data), original })
      return { name, ok: true, message: tr`guides.json을 썼습니다. 지침 문안과 조직 정책은 다음 읽기부터 바뀝니다.`, steps }
    }
    if (a.type === 'register') {
      const { repo } = (await ctx.run(['repo', 'add', '--path', a.path, '--kind', a.kind], { purpose: 'register' })) as { repo: { id: string } }
      const reused = ctx.knownRepoIds.has(repo.id)
      steps.push({ type: 'register', repoId: repo.id, name: a.name, path: a.path, home: a.home, kind: a.kind, reused })
      if (a.hidden) {
        await ctx.run(['repo', 'hide', '--repo', `id:${repo.id}`])
        steps.push({ type: 'hidden', repoId: repo.id, name: a.name, before: false, after: true })
      }
      return { name, ok: true, message: reused ? tr`이미 있던 기록을 그대로 썼습니다.` : tr`등록했습니다${a.hidden ? tr`(숨김)` : ''}.`, steps }
    }
    await ctx.run(['repo', a.hidden ? 'hide' : 'unhide', '--repo', `id:${a.repoId}`])
    steps.push({ type: 'hidden', repoId: a.repoId, name: a.name, before: !a.hidden, after: a.hidden })
    return { name, ok: true, message: a.hidden ? tr`숨겼습니다.` : tr`다시 보이게 했습니다.`, steps }
  } catch (error) {
    return { name, ok: false, message: errorText(error), steps }
  }
}

