// 봇 SOUL.md의 사무실 지침 관리 구간. 구간 밖 주인 글은 한 글자도 바꾸지 않는다.
// 파일 쓰기는 이 파일의 writeSoul 한 곳에서만 하고, 봇 홈의 SOUL.md가 아니면 거부한다.
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { DiffLine, GuideRole, SoulRole } from './protocol'
import type { GuideSection } from './profile'
import { utf8Text } from './backupfs'
import { replaceFile } from './safewrite'
import { say, tr } from '../../panel/i18n.js'

/** 구간 표시(0.8.9~). 쓸 때는 늘 이것 */
export const START = '<!-- 사무실 지침 시작 -->'
export const END = '<!-- 사무실 지침 끝 -->'
/** 0.8.8까지(따로 쓰던 HOM 때부터) 쓴 표시. 읽을 때만 알아봄 */
export const OLD_START = '<!-- HOM 지침 시작 -->'
export const OLD_END = '<!-- HOM 지침 끝 -->'
const STARTS = [START, OLD_START]
const ENDS = [END, OLD_END]

/** 구간 첫 줄 안내(0.9.6부터 화면 이름 Hossam OrcaBoard) */
export const NOTICE = '<!-- 이 구간은 Hossam OrcaBoard가 관리합니다. 고치려면 Hossam OrcaBoard 조직 탭에서 봇을 눌러 바꾸세요. -->'
/** 옛 안내. 따로 쓰던 HOM이 넣은 것(0.5.0까지, 0.6.0)과 0.9.5까지 넣은 것 */
export const OLD_NOTICES = [
  '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 지침 탭에서 반영하세요. -->',
  '<!-- 이 구간은 Hossam Office Manager가 관리합니다. 고치려면 HOM 사무실 관리의 봇 상세 화면에서 바꾸세요. -->',
  '<!-- 이 구간은 hossam-orcaboard가 관리합니다. 고치려면 hossam-orcaboard 조직 탭에서 봇을 눌러 바꾸세요. -->'
]

/** 옛 안내·옛 구간 표시를 새 것으로. 이것만 다른 것은 바뀐 것으로 치지 않고, SOUL.md를 다른 까닭으로 쓸 때(저장) 함께 바꿈 */
export const refreshNotice = (text: string): string =>
  OLD_NOTICES.reduce((out, old) => out.split(old).join(NOTICE), text).split(OLD_START).join(START).split(OLD_END).join(END)

/**
 * 옛 구간 표시 두 줄만 새 표시로 바꾼 글(0.8.9 첫 실행 때 한 번). 표시 밖·구간 안 글은 한 글자도 바꾸지 않음.
 * 옛 표시가 없거나, 표시가 한 쌍이 아니거나(새·옛 표시를 함께 셈), 끝이 시작보다 앞이면 바꾸지 않고 까닭을 줌
 */
export function renameMarkers(text: string): { next: string } | { skip: string } {
  const oldCount = count(text, OLD_START) + count(text, OLD_END)
  if (oldCount === 0) return { skip: tr`옛 표시가 없습니다.` }
  let found: SoulBlock
  try {
    found = findBlock(text)
  } catch (error) {
    return { skip: error instanceof Error ? error.message : String(error) }
  }
  if (!found) return { skip: tr`옛 표시가 없습니다.` }
  return { next: text.split(OLD_START).join(START).split(OLD_END).join(END) }
}

export type SoulBlock = { start: number; end: number } | null

/** 관리 구간 위치(START 줄 앞 ~ END 줄 끝). 표시가 깨졌으면 까닭을 던짐 */
export function findBlock(text: string): SoulBlock {
  // 새 표시와 옛 표시를 함께 셈. 둘을 섞어 한 쌍이어도 구간으로 봄
  const starts = STARTS.reduce((n, m) => n + count(text, m), 0)
  const ends = ENDS.reduce((n, m) => n + count(text, m), 0)
  if (starts === 0 && ends === 0) return null
  if (starts !== 1 || ends !== 1) throw new Error(tr`봇 지침 구간 표시가 깨졌습니다(시작 ${starts}개, 끝 ${ends}개). SOUL.md에서 직접 정리해 주세요.`)
  const startMark = STARTS.find((m) => text.includes(m))!
  const endMark = ENDS.find((m) => text.includes(m))!
  const start = text.indexOf(startMark)
  const endAt = text.indexOf(endMark)
  if (endAt < start) throw new Error(tr`봇 지침 구간의 끝 표시가 시작 표시보다 앞에 있습니다. SOUL.md에서 직접 정리해 주세요.`)
  return { start, end: endAt + endMark.length }
}

/** 관리 구간 글. 구간이 없으면 ''. 표시가 깨졌으면 까닭을 던짐 */
export function blockText(text: string): string {
  const found = findBlock(text)
  return found ? text.slice(found.start, found.end).replace(/\r\n/g, '\n') : ''
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1
}

/** 구간을 바꾸거나(있으면) 끝에 더한 새 글. 구간 밖은 그대로 */
export function applyBlock(text: string, block: string): { next: string; mode: 'insert' | 'replace' | 'same' } {
  const found = findBlock(text)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = block.replace(/\n/g, eol)
  if (found) {
    const next = text.slice(0, found.start) + lines + text.slice(found.end)
    return { next, mode: next === refreshNotice(text) ? 'same' : 'replace' }
  }
  const body = text.length === 0 ? '' : text.endsWith('\n') ? text + eol : text + eol + eol
  return { next: body + lines + eol, mode: 'insert' }
}

/** 구간 밖 글(앞·뒤)이 같은지. 반영 직후 확인용 */
export function outside(text: string): string {
  const found = findBlock(text)
  return found ? text.slice(0, found.start) + text.slice(found.end) : text
}

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

/** 줄 단위 차이(LCS). SOUL.md는 짧아 O(n·m)로 충분 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/)
  const b = after.split(/\r?\n/)
  const n = a.length
  const m = b.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: ' ', text: a[i++] })
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ op: '-', text: a[i++] })
    else out.push({ op: '+', text: b[j++] })
  }
  while (i < n) out.push({ op: '-', text: a[i++] })
  while (j < m) out.push({ op: '+', text: b[j++] })
  return out
}

/** 바뀐 줄 앞뒤 2줄만 남기고 나머지 같은 줄은 「…」 한 줄로 */
export function compactDiff(lines: DiffLine[], context = 2): DiffLine[] {
  const keep = lines.map(() => false)
  lines.forEach((line, i) => {
    if (line.op === ' ') return
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true
  })
  const out: DiffLine[] = []
  lines.forEach((line, i) => {
    if (keep[i]) out.push(line)
    else if (out.at(-1)?.text !== '…') out.push({ op: ' ', text: '…' })
  })
  return out
}

// ── 봇 홈 찾기와 쓰기 허용 ─────────────────────────────────────

/** 봇 폴더 이름(bot-9 등)은 id와 상관이 없어 bot.json의 id로 찾음 */
export async function findBotHome(botsDir: string, botId: string): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(botsDir)
  } catch {
    return null
  }
  for (const name of names) {
    if (name.startsWith('.')) continue
    try {
      const json = JSON.parse(await readFile(join(botsDir, name, 'bot.json'), 'utf8')) as { id?: string }
      if (json.id === botId) return join(botsDir, name)
    } catch {}
  }
  return null
}

/**
 * 쓰기 허용 검사. `<botsDir>/<폴더 하나>/SOUL.md`이고, 실제 경로(심볼릭 링크를 따라간 곳)도
 * 그 자리이며, bot.json의 id가 지금 Orca 봇 목록에 있는 봇일 때만 null
 */
export async function soulRefusal(path: string, botsDir: string, botIds: Set<string>): Promise<string | null> {
  // 윈도우 경로(\\)도 같은 규칙으로 보도록 비교할 때만 /로 맞춘다.
  const slash = (p: string) => p.replace(/\\/g, '/')
  const prefix = slash(botsDir).replace(/\/+$/, '') + '/'
  const target = slash(path)
  if (!target.startsWith(prefix) || !target.endsWith('/SOUL.md')) return tr`봇 홈의 SOUL.md만 쓸 수 있습니다.`
  const folder = target.slice(prefix.length, -'/SOUL.md'.length)
  if (!folder || folder.includes('/') || folder.includes('\\') || folder === '.' || folder === '..') return tr`봇 홈의 SOUL.md만 쓸 수 있습니다.`
  try {
    const realDir = await realpath(prefix + folder)
    const realBots = await realpath(botsDir)
    if (realDir !== join(realBots, folder)) return tr`심볼릭 링크로 연결된 봇 폴더에는 쓰지 않습니다.`
    const real = await realpath(path).catch(() => path)
    if (real !== join(realBots, folder, 'SOUL.md')) return tr`심볼릭 링크로 연결된 SOUL.md에는 쓰지 않습니다.`
    const json = JSON.parse(await readFile(join(prefix + folder, 'bot.json'), 'utf8')) as { id?: string }
    if (!json.id || !botIds.has(json.id)) return tr`Orca 봇 목록에 없는 봇 폴더입니다.`
  } catch (error) {
    return tr`봇 폴더를 확인하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`
  }
  return null
}

/** 파일이 없으면 빈 글. 읽지 못했거나 UTF-8이 아니면 던진다(빈 글이나 깨진 글로 보고 덮어쓰지 않게) */
export async function readSoul(path: string): Promise<string> {
  let data: Uint8Array
  try {
    data = await readFile(path)
  } catch (error) {
    const { code } = error as { code?: string }
    if (code === 'ENOENT') return ''
    throw new Error(tr`SOUL.md를 읽지 못했습니다(${code ?? tr`까닭 모름`}). 파일 권한이나 다른 앱이 열고 있는지 봐 주세요.`)
  }
  const text = utf8Text(data)
  if (text === null) throw new Error(tr`SOUL.md가 UTF-8 글이 아니라 읽지 않았습니다. 편집기에서 UTF-8로 다시 저장해 주세요.`)
  return text
}

/** SOUL.md 쓰기. 허용 검사를 통과해야만 씀 */
export async function writeSoul(path: string, text: string, guard: { botsDir: string; botIds: Set<string> }): Promise<void> {
  const why = await soulRefusal(path, guard.botsDir, guard.botIds)
  if (why) throw new Error(why)
  await replaceFile(path, new TextEncoder().encode(text))
}

// ── 지침 문안 ───────────────────────────────────────────────

/** 지침에 넣는 설정값. sections는 사용자 파일(guides.json)의 문안이고, 없으면 아래 일반 예시 */
export type GuideNumbers = { warn5h: number; warnWeekly: number; workerLimit: number; sections?: GuideSection[] | null; /** 문안 파일이 없을 때 예시 문안에 더할 것의 id */ extras?: string[] }

type Section = GuideSection

/** 사용자 파일이 없을 때 쓰는 일반 예시 문안. 이 앱이 일을 읽는 데 필요한 것만 두고(0.9.55), 일하는 방식은 GUIDE_EXTRAS에서 고르게 한다. 사람마다 다른 실제 지침은 guides.json에 둔다 */
/** 「[항목 #N에 이어서]」로 시작하는 사용자 글을 받는 법(0.9.8). 표시 모양은 src/reply.ts의 replyHead(답글 아이콘이 붙이는 머리말)와 같아야 한다 */
export const FOLLOW_UP_LINE =
  '`[항목 #N에 이어서]`로 시작하는 사용자 글은 새 항목을 만들지 않고 항목 N에 이어서 함. 단계는 그 항목에 더하고, 끝난 항목이면 다시 열지 말고 먼저 사용자에게 물음'

/** 일을 넘기고 받는 두 봇이 메시지 번호를 항목 기록에 남기는 법. 작업 현황의 대표 카드(src/represent.ts)가 이 번호로 두 항목을 잇는다 */
export const HANDOFF_LINE =
  '다른 봇에게 일을 넘긴 봇은 전달 항목을 완료하기 전에 보낸 메시지 번호(`msg_…`)를 자기 전달 항목의 기록에 적음. 일을 받은 봇은 받은 메시지 번호를 해당 실행 항목의 기록에 적음. 양쪽 모두 실제 번호 전체를 그대로 적음'

export const EXAMPLE_SECTIONS: GuideSection[] = [
  {
    // 넘기는 봇과 받는 봇 모두에게 해당하므로 두 역할에 같은 줄을 둔다
    title: '보고',
    chief: ['맡길 일은 담당 팀원에게 직접 지시하고, 지시한 사실을 사용자에게 알림', HANDOFF_LINE],
    member: ['진행 상황과 결과는 사용자에게 직접 보고함', HANDOFF_LINE]
  },
  {
    title: '사용자에게 묻는 방법',
    chief: ['채팅에서 답을 받으면 다른 일보다 먼저 항목 상태를 진행 중으로 되돌리고 답 내용을 기록에 남김'],
    member: ['채팅에서 답을 받으면 다른 일보다 먼저 항목 상태를 진행 중으로 되돌리고 답 내용을 기록에 남김']
  },
  {
    // 작업 현황 카드의 답글 아이콘이 붙이는 머리말과 짝(0.9.8에 생김). 채팅 선택 창의 답은 위 절의 줄이 이미 다룬다
    title: '이어서 지시',
    chief: [FOLLOW_UP_LINE],
    member: [FOLLOW_UP_LINE]
  }
]

/** 예시 문안에 골라 더하는 것. 맨 위 「설정」에서 고른다 */
export const GUIDE_EXTRAS: { id: string; label: string; section: GuideSection }[] = [
  {
    id: 'roles',
    label: '팀원은 다른 봇에게 지시하지 않고, 담당 밖의 일은 총괄 팀장에게 넘김',
    section: { title: '역할 나누기', chief: [], member: ['다른 봇에게 업무를 지시하지 않음', '담당 밖의 일과 업무지침 관련 지시는 총괄 팀장에게 넘김'] }
  },
  {
    id: 'workers',
    label: '실무는 워커가 하고, 동시에 일하는 워커 수를 지킴',
    section: { title: '워커', chief: [], member: ['실무는 등록 프로젝트의 워커가 함', '동시에 일하는 워커는 {workerLimit}개를 넘기지 않음'] }
  },
  {
    id: 'usage',
    label: '일을 시작하기 전에 AI 사용량을 확인함',
    section: {
      title: '사용량 확인',
      chief: ['큰 일을 맡기기 전에 사용량을 확인함'],
      member: ['워커를 시작하기 전에 사용량을 확인하고, 5시간 {warn5h}% 이상이거나 주간 {warnWeekly}% 이상이면 사용자에게 알림']
    }
  },
  {
    id: 'tests',
    label: '같은 시험은 최대 3번까지만 실행함',
    section: { title: '같은 시험 최대 3번', chief: [], member: ['같은 시험은 최대 3번까지만 실행하고, 3번 안에 결론이 나지 않으면 멈추고 사용자에게 보고함'] }
  }
]

/** 문안의 자리표시를 지금 설정값으로 */
const fill = (line: string, n: GuideNumbers) =>
  line.replace(/\{(warn5h|warnWeekly|workerLimit)\}/g, (_all, key: 'warn5h' | 'warnWeekly' | 'workerLimit') => String(n[key]))

/** 워커 기준이 0(제한 없음, 0.8.6)이면 {workerLimit}이 든 줄은 지침에 넣지 않는다. 「0개를 넘기지 않음」이 되기 때문이다 */
const lines = (list: string[], n: GuideNumbers) =>
  list.filter((l) => n.workerLimit > 0 || !l.includes('{workerLimit}')).map((l) => fill(l, n))

export function sections(n: GuideNumbers): Section[] {
  // 예시 문안만 언어를 따른다. guides.json의 문안은 적힌 그대로 쓴다
  const example = () =>
    [...EXAMPLE_SECTIONS, ...GUIDE_EXTRAS.filter(({ id }) => n.extras?.includes(id)).map(({ section }) => section)].map(({ title, chief, member }) => ({ title: say(title), chief: chief.map((line) => say(line)), member: member.map((line) => say(line)) }))
  return (n.sections ?? example()).map((s) => ({ title: s.title, chief: lines(s.chief, n), member: lines(s.member, n) }))
}

/** 새로 지정할 수 있는 역할. 옛 「팀장」「비서실장」 구간은 읽기만 함 */
export const GUIDE_ROLES: readonly GuideRole[] = ['총괄 팀장', '팀원']

/** 역할에 맞는 지침 본문(마크다운). 구간 표시는 붙이지 않음. 패널이 보낸 값이 옛 역할이면 거절 */
export function guideText(role: GuideRole, n: GuideNumbers): string {
  if (!GUIDE_ROLES.includes(role)) throw new Error(tr`「${say(role)}」 지침은 새로 지정할 수 없습니다. 총괄 팀장 또는 팀원을 골라 주세요.`)
  const pick = (s: Section) => (role === '총괄 팀장' ? s.chief : s.member)
  const parts = [`## 사무실 지침(${role})`]
  for (const s of sections(n)) {
    const lines = pick(s)
    if (lines.length === 0) continue
    parts.push('', `### ${s.title}`, '', ...lines.map((line) => `- ${line}`))
  }
  return parts.join('\n')
}

/** SOUL.md에 넣을 관리 구간 전체 */
export function soulBlock(role: GuideRole, n: GuideNumbers): string {
  return [START, NOTICE, '', guideText(role, n), '', END].join('\n')
}

// ── 0.3.0 봇 설정: 하는 일 문단과 지침 구간 ───────────────────

/** SOUL.md의 하는 일: 맨 위 `# 제목` 다음 첫 문단(bot list의 specialty와 같음) */
export function soulPurpose(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  while (i < lines.length && (lines[i].trim() === '' || lines[i].startsWith('# '))) i++
  const out: string[] = []
  while (i < lines.length && lines[i].trim() !== '' && !lines[i].startsWith('#') && !lines[i].startsWith('<!--')) out.push(lines[i++].trim())
  return out.join(' ')
}

/** 하는 일 문단만 바꾼 새 글. 문단이 없으면 제목 다음에 넣음. 나머지는 그대로 */
export function setSoulPurpose(text: string, purpose: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  // 메모장이 넣은 BOM은 떼고 보고, 쓸 때 돌려놓는다
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const lines = text.slice(bom.length).replace(/\r\n?/g, '\n').split('\n')
  const p = purpose.replace(/\s*\n\s*/g, ' ').trim()
  let i = 0
  while (i < lines.length && lines[i].trim() === '') i++
  const titled = i < lines.length && lines[i].startsWith('# ')
  if (titled) i++
  while (i < lines.length && lines[i].trim() === '') i++
  let j = i
  const isPara = (l: string) => l.trim() !== '' && !l.startsWith('#') && !l.startsWith('<!--')
  while (j < lines.length && isPara(lines[j])) j++
  const next =
    j > i
      ? [...lines.slice(0, i), p, ...lines.slice(j)]
      : titled
        ? [...lines.slice(0, i), p, '', ...lines.slice(i)]
        : [p, '', ...lines]
  return bom + next.join(eol)
}

/** SOUL.md 안 사무실 지침 구간의 역할. 구간이 없으면 null, 표시가 깨졌으면 'broken'. 옛 제목(비서실장·팀장)은 그대로 돌려줌 */
export function guideRoleOf(text: string): SoulRole | 'broken' | null {
  let found: SoulBlock
  try {
    found = findBlock(text)
  } catch {
    return 'broken'
  }
  if (!found) return null
  const block = text.slice(found.start, found.end)
  const role = ([...GUIDE_ROLES, '비서실장', '팀장'] as const).find((r) => block.includes(`사무실 지침(${r})`))
  return role ?? null
  return null
}

/**
 * 「지침 다시 적용」(조직 탭): 구간에 저장된 역할 그대로 지금 문안으로 구간만 다시 쓴 글. 구간 밖은 그대로.
 * next가 null이면 이미 같은 문안이라 쓸 것이 없음. 구간 표시가 없거나 깨졌거나 새로 지정할 수 없는 역할이면 skip에 까닭
 */
export function reapplyBlock(text: string, n: GuideNumbers): { role: GuideRole; next: string | null } | { role: SoulRole | null; skip: string } {
  let found: SoulBlock
  try {
    found = findBlock(text)
  } catch (error) {
    return { role: null, skip: error instanceof Error ? error.message : String(error) }
  }
  if (!found) return { role: null, skip: tr`봇 지침 구간 표시가 없습니다.` }
  const role = guideRoleOf(text) as SoulRole | null
  if (role === null) return { role, skip: tr`봇 지침 구간에 역할이 적혀 있지 않습니다.` }
  if (role !== '총괄 팀장' && role !== '팀원') return { role, skip: tr`옛 역할(${say(role)}) 구간이라 다시 적용하지 않습니다. 「봇 지침」 드롭다운에서 역할을 골라 저장해 주세요.` }
  const { next, mode } = applyBlock(text, soulBlock(role, n))
  return { role, next: mode === 'same' ? null : next }
}

/** 사무실 지침 구간과 그 앞 빈 줄 하나를 뺀 글. 구간 밖 글은 그대로 */
export function removeBlock(text: string): string {
  const found = findBlock(text)
  if (!found) return text
  let start = found.start
  let end = found.end
  const before = text.slice(0, start)
  const trimmed = before.replace(/(\r?\n)(\r?\n)$/, '$1')
  start = trimmed.length
  if (text.slice(end).startsWith('\r\n')) end += 2
  else if (text.slice(end).startsWith('\n')) end += 1
  return text.slice(0, start) + text.slice(end)
}
