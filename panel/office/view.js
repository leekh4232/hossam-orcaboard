// 패널이 쓰는 순수 계산. DOM을 만지지 않아 단위 시험으로 확인한다.
import { flowLoose, isIdle, stepPercent } from '../format.js'
import { say, tr } from '../i18n.js'
// 타입 표기만 한다. 패널이 워커에서 받는 자료(src/office/protocol.ts)는 그대로 넘겨받아 any로 둔다
/** @typedef {{ value: string, label: string }} Option */
/** @typedef {Option & { current: boolean }} Choice */
/** @typedef {{ model: string, effort: string, guide: string, soul: string, forget: string[], add: string, lost?: string }} Edit */

export const KEEP = '__keep__'

export const TABS = [
  { id: 'org', label: tr`조직` },
  { id: 'projects', label: say('프로젝트', '탭') },
  { id: 'workers', label: tr`워커` },
  { id: 'backup', label: tr`백업·복원` }
]

export const GUIDES = [
  { value: 'keep', label: tr`그대로` },
  { value: '총괄 팀장', label: tr`총괄 팀장 지침` },
  { value: '팀원', label: tr`팀원 지침` },
  { value: 'none', label: tr`지침 빼기` }
]

export const STATUS_LABEL = { new: tr`새로 만듦`, changed: tr`바뀜`, same: tr`같음`, manual: tr`손으로 해야 함` }

/** 아바타 대신 보일 이름 첫 글자 */
/** @param {unknown} name */
export const initial = (name) => [...String(name ?? '')][0] ?? '?'

/** @param {string | null | undefined} v */
export const orNull = (v) => (v && v !== KEEP ? v : null)

/**
 * 모델 고르기: 맨 앞은 「바꾸지 않음」
 * @param {any} catalog @param {string | null} agent @param {string} keepLabel @returns {Option[]}
 */
export function modelOptions(catalog, agent, keepLabel) {
  const list = (agent && catalog?.agents?.[agent]?.models) || []
  return [{ value: KEEP, label: keepLabel }, ...list.map((/** @type {any} */ m) => ({ value: m.id, label: `${m.label}${m.isDefault ? tr` (기본)` : ''}` }))]
}

/**
 * 강도 고르기: 모델을 골랐으면 그 모델이 받는 강도만
 * @param {any} catalog @param {string | null} agent @param {string | null} model @param {string} keepLabel @returns {Option[]}
 */
export function effortOptions(catalog, agent, model, keepLabel) {
  /** @type {any[]} */
  const list = (agent && catalog?.agents?.[agent]?.models) || []
  const picked = list.find((m) => m.id === model)
  /** @type {string[]} */
  const efforts = picked ? picked.efforts : [...new Set(list.flatMap((m) => m.efforts))]
  return [{ value: KEEP, label: keepLabel }, ...efforts.map((e) => ({ value: e, label: e }))]
}

/** 카드 아래 한 줄: AI와 모델·강도. null은 Orca 기본값 @param {{ agent: string, model: string | null, effort: string | null }} bot */
export function modelLine(bot) {
  return `${bot.agent} · ${bot.model ?? tr`Orca 기본값`} / ${bot.effort ?? tr`기본`}`
}

// ── 0.5.0 봇 상세의 드롭다운 세 개 ──────────────────────────
// 「그대로」 항목이 없다. 지금 값이 기본 선택이고 목록에서 ✓로 보인다. ''는 Orca 기본값

/**
 * 목록에 지금 값이 없으면 맨 앞에 넣고, 지금 값에 current 표시
 * @param {Option[]} list @param {string} current @param {(value: string) => string} label @returns {Choice[]}
 */
function withCurrent(list, current, label) {
  const out = list.some((o) => o.value === current) ? list : [{ value: current, label: label(current) }, ...list]
  return out.map((o) => ({ ...o, current: o.value === current }))
}

/** @param {any} catalog @param {string | null} agent @param {string | null} current */
export function modelChoices(catalog, agent, current) {
  const list = ((agent && catalog?.agents?.[agent]?.models) || []).map((/** @type {any} */ m) => ({ value: m.id, label: `${m.label}${m.isDefault ? tr` (기본)` : ''}` }))
  return withCurrent([{ value: '', label: tr`Orca 기본값` }, ...list], current ?? '', (v) => v)
}

/**
 * 고른 모델이 받는 강도. 지금 값은 고른 모델이 지금 모델일 때만 ✓
 * @param {any} catalog @param {string | null} agent @param {string | null} model @param {string | null} current @param {string | null} currentModel
 * @returns {Choice[]}
 */
export function effortChoices(catalog, agent, model, current, currentModel) {
  /** @type {any[]} */
  const models = (agent && catalog?.agents?.[agent]?.models) || []
  const picked = models.find((m) => m.id === model)
  /** @type {string[]} */
  const efforts = picked ? picked.efforts : [...new Set(models.flatMap((m) => m.efforts))]
  const list = [{ value: '', label: tr`기본` }, ...efforts.map((e) => ({ value: e, label: e }))]
  if ((model ?? '') !== (currentModel ?? '')) return list.map((o) => ({ ...o, current: false }))
  return withCurrent(list, current ?? '', (v) => v)
}

/** 옛 지침 구간(SOUL.md에서 읽기만 함)의 이름. 고를 수는 없고 지금 값일 때만 보임 */
/** @type {Record<string, string>} */
const OLD_GUIDES = { 비서실장: tr`총괄 팀장 지침(옛 문안)`, 팀장: tr`팀장 지침(옛 문안)` }

/** @param {string | null} current */
export function guideChoices(current) {
  const list = [
    { value: '총괄 팀장', label: tr`총괄 팀장 지침` },
    { value: '팀원', label: tr`팀원 지침` },
    { value: 'none', label: tr`없음` }
  ]
  return withCurrent(list, current === null ? 'none' : current, (v) => OLD_GUIDES[v] ?? tr`표시 깨짐`)
}

// SOUL.md의 사무실 지침 구간 표시(src/office/soul.ts의 START·END·OLD_START·OLD_END와 같은 글). 표식 글은 바꾸지 않는다.
// 0.8.9부터 새 표시를 쓰고, 0.8.8까지의 옛 표시(HOM)도 읽음
const BLOCK_STARTS = ['<!-- 사무실 지침 시작 -->', '<!-- HOM 지침 시작 -->']
const BLOCK_ENDS = ['<!-- 사무실 지침 끝 -->', '<!-- HOM 지침 끝 -->']

/** 표시 목록 가운데 글에 든 것 하나의 자리. 모두 합쳐 정확히 한 번이 아니면 null @param {string} text @param {string[]} marks */
function onlyMark(text, marks) {
  /** @type {{ at: number, len: number }[]} */
  const found = []
  for (const m of marks) for (let at = text.indexOf(m); at >= 0; at = text.indexOf(m, at + 1)) found.push({ at, len: m.length })
  return found.length === 1 ? found[0] : null
}

/**
 * SOUL.md를 구간 앞 · 사무실 지침 구간 · 구간 뒤로 나눔. 구간은 봇 상세에서 읽기만 한다.
 * 표시가 없거나 깨졌으면(시작·끝이 하나씩이 아님) block은 ''이고 글 전체가 before
 * @param {string} text
 */
export function splitSoul(text) {
  const s = onlyMark(text, BLOCK_STARTS)
  const e = onlyMark(text, BLOCK_ENDS)
  if (!s || !e || e.at < s.at) return { before: text, block: '', after: '' }
  const end = e.at + e.len
  return { before: text.slice(0, s.at), block: text.slice(s.at, end), after: text.slice(end) }
}

/** 입력 칸은 줄바꿈을 모두 \\n으로 바꾸므로, 원래 파일이 쓰던 줄바꿈으로 되돌린다 @param {string} text @param {string} original */
export const keepEol = (text, original) => (original.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text)

/** MEMORY.md의 줄(빈 줄 빼고, 줄 전체 글). 지우기는 이 글을 그대로 bot memory forget --fact에 넘김 */
/** @param {string | null | undefined} memory @returns {string[]} */
export function memoryLines(memory) {
  return (memory ?? '').split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '')
}

/** 더할 줄 칸의 글 → 줄 목록 @param {string} text */
function addLines(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l !== '')
}

/** 저장 요청: 지금 값과 다른 것만 보냄. 해시는 화면에 띄운 파일의 것(그 뒤 밖에서 바뀌었으면 워커가 쓰지 않음) @param {any} detail @param {Edit} edit */
export function saveRequest(detail, edit) {
  const guideNow = detail.guide === null ? 'none' : detail.guide
  const modelChanged = edit.model !== (detail.model ?? '')
  const effortChanged = edit.effort !== (detail.effort ?? '')
  return {
    bot: detail.name,
    // default는 Orca 기본값으로 되돌리라는 뜻(src/office/changes.ts의 RESET)
    model: modelChanged ? edit.model || 'default' : null,
    effort: modelChanged || effortChanged ? edit.effort || 'default' : null,
    purpose: null,
    guide: edit.guide !== guideNow && edit.guide !== 'broken' ? edit.guide : 'keep',
    soul: edit.soul !== detail.soul ? edit.soul : null,
    soulHash: detail.soulHash,
    forget: edit.forget,
    add: addLines(edit.add),
    memoryHash: detail.memoryHash
  }
}

// ── 0.6.0 봇 상세의 하단 저장 줄 ────────────────────────────

/** 상세에서 편집 칸 값. forget = 지울 MEMORY.md 줄, add = 더할 줄 칸의 글 @param {any} detail @returns {Edit} */
export function editOf(detail) {
  return { model: detail.model ?? '', effort: detail.effort ?? '', guide: detail.guide === null ? 'none' : detail.guide, soul: detail.soul, forget: [], add: '' }
}

/** 저장 줄에 보일 바뀐 항목. 보내는 것과 같은 기준(saveRequest) @param {any} detail @param {Edit} edit */
export function changedLabels(detail, edit) {
  const req = saveRequest(detail, edit)
  const out = []
  if (req.model !== null) out.push(tr`모델`)
  if (req.effort !== null && edit.effort !== (detail.effort ?? '')) out.push(tr`추론 강도`)
  if (req.guide !== 'keep') out.push(tr`지침`)
  if (req.soul !== null) out.push('SOUL.md')
  if (req.forget.length > 0 || req.add.length > 0) out.push('MEMORY.md')
  return out
}

/**
 * 저장 뒤 편집 값: 워커가 돌려준 저장 뒤 상세가 기준(성공한 것은 새 값, 실패한 것은 저장 전 값).
 * SOUL.md 쓰기가 실패하면 지침은 되돌리되 손으로 쓴 글은 남겨 다시 저장할 수 있게 함.
 * 밖에서 바뀐 파일(result.changed)은 새로 읽은 글을 보이고, 주인이 고친 SOUL.md 글은 lost에 따로 남김
 * @param {Edit} edit @param {{ detail: any, failed: string[], changed?: string[] }} result @returns {Edit}
 */
export function afterSave(edit, result) {
  if (!result.detail) return edit
  const next = editOf(result.detail)
  const changed = result.changed ?? []
  if (changed.includes('soul')) {
    if (edit.soul !== result.detail.soul) next.lost = edit.soul
  } else if (result.failed.includes('soul')) next.soul = edit.soul
  if (result.failed.includes('memory')) {
    const lines = new Set(memoryLines(result.detail.memory))
    next.forget = edit.forget.filter((l) => lines.has(l))
    next.add = edit.add
  }
  return next
}

/**
 * 패널이 닫혀도(사이드바 탭을 바꿈) 저장하지 않은 편집을 남기는 초안. 띄운 파일의 해시를 함께 둔다.
 * 다시 열었을 때 파일이 그대로면 편집을 되살리고, 밖에서 바뀌었으면 고친 SOUL.md 글만 lost로 남긴다
 * @param {any} detail @param {Edit} edit
 */
export function draftOf(detail, edit) {
  return { bot: detail.name, soulHash: detail.soulHash, memoryHash: detail.memoryHash, edit }
}

/** @param {any} detail @param {any} draft @returns {{ edit: Edit, note: string }} */
export function restoreDraft(detail, draft) {
  const fresh = editOf(detail)
  if (!draft || draft.bot !== detail.name || !draft.edit) return { edit: fresh, note: '' }
  const same = draft.soulHash === detail.soulHash && draft.memoryHash === detail.memoryHash
  if (same) return { edit: { ...fresh, ...draft.edit }, note: tr`저장하지 않은 편집을 되살렸습니다.` }
  if (draft.edit.soul !== undefined && draft.edit.soul !== detail.soul) fresh.lost = draft.edit.soul
  return { edit: fresh, note: tr`저장하지 않은 편집이 있었지만 그 뒤 파일이 밖에서 바뀌어 새로 읽은 글을 띄웠습니다.` }
}

/** 봇 목록 카드에도 저장 뒤 값을 바로 넣음 @param {any[]} bots @param {any} detail */
export function patchBots(bots, detail) {
  return bots.map((b) => (b.name === detail.name ? { ...b, model: detail.model, effort: detail.effort, purpose: detail.purpose } : b))
}

/** 프로젝트 둘째 줄: 경로 · 종류 · 마지막 사용 @param {any} row @param {number} now */
export function projectMeta(row, now) {
  const kind = row.kind === 'folder' ? tr`폴더` : 'git'
  const used = row.lastUsedAt ? agoText(now - row.lastUsedAt) : tr`쓴 적 없음`
  return `${row.home || row.path} · ${kind} · ${used}`
}

/** 프로젝트 첫 줄의 상태 표시. 숨김은 섹션으로 나뉘어 적지 않는다(0.9.59) @param {any} row */
export function projectTags(row) {
  const tags = []
  if (row.candidate) tags.push(tr`${Math.floor(row.idleHours)}시간 안 씀`)
  if (row.protections.length) tags.push(tr`보호`)
  else if (row.unregisterBlocks.length) tags.push(tr`삭제 불가`)
  return tags
}

/** 0.9.59 프로젝트 이름 앞의 이모지와 그 뜻 @param {any} row */
export function projectMarks(row) {
  const reasons = row.protections.length ? row.protections : row.unregisterBlocks
  const marks = []
  if (row.missing) marks.push({ mark: '⚠️', text: tr`폴더를 찾을 수 없음` })
  if (reasons.length) marks.push({ mark: '🚫', text: tr`삭제할 수 없음: ${reasons.join(', ')}` })
  return marks
}

/** @param {number} ms */
export function agoText(ms) {
  const m = Math.max(0, Math.floor(ms / 60_000))
  if (m < 60) return tr`${m}분 전`
  const h = Math.floor(m / 60)
  if (h < 48) return tr`${h}시간 전`
  return tr`${Math.floor(h / 24)}일 전`
}

/** @param {string} role */
export const roleText = (role) => (role === '그 밖' ? tr`봇` : role === '팀장' ? tr`팀장(옛 지침)` : say(role))

/** 프로젝트 줄의 상태 칸 @param {any} row */
export function projectState(row) {
  return `${row.hidden ? tr`숨김` : tr`보임`}${row.candidate ? tr` · ${Math.floor(row.idleHours)}시간 안 씀` : ''}`
}

/** 프로젝트 줄의 「못 하는 까닭」 @param {any} row */
export function projectGuard(row) {
  if (row.protections.length > 0) return row.protections.join(', ')
  if (row.unregisterBlocks.length > 0) return tr`삭제 불가: ${row.unregisterBlocks.join(', ')}`
  return ''
}

/** 결과 목록이 모두 성공인지와 보일 줄 @param {any} list */
export function resultLines(list) {
  const items = Array.isArray(list) ? list : [list]
  return { ok: items.every((o) => o.ok), lines: items.map((o) => `${o.name}: ${o.message}`) }
}

/** 다른 컴퓨터에 보낸 요청이 실패한 까닭. 결과를 기다림(sent), 처리함(done), 더 새 요청이 있어 건너뜀(older)은 실패가 아니다 @type {Record<string, string>} */
const ASK_FAILED = {
  off: tr`받기 꺼짐`,
  expired: tr`시간 초과`,
  invalid: tr`요청을 온전히 받지 못함`,
  timeout: tr`시간 초과(30분 넘게 결과 없음)`
}

/**
 * 0.9.59 아직 알리지 않은 실패(list)와 지금 있는 실패의 열쇠(told). 보낸 요청은 worker가 다시 켜지면 비지만
 * 자동 다시 적용의 최근 결과(auto)는 저장소에 남으므로, 적어 둔 열쇠가 없는 첫 번째에는 옛 실패로 보고 알리지 않는다
 * @param {any[]} asks 지침 다시 적용과 조직 설정 요청 @param {any} auto @param {string[] | null} told
 */
export function newFailures(asks, auto, told) {
  const found = asks.map((a) => ({
    key: `${a.id}:${a.state}`,
    list: ASK_FAILED[a.state]
      ? [{ name: `${a.computer} · ${a.bot ?? tr`지침 다시 적용`}`, ok: false, message: ASK_FAILED[a.state] }]
      : a.outcomes.filter((/** @type {any} */ o) => !o.ok).map((/** @type {any} */ o) => ({ ...o, name: `${a.computer} · ${o.name}` }))
  }))
  const autoKey = `auto:${auto?.at}`
  found.push({ key: autoKey, list: (auto?.rows ?? []).filter((/** @type {any} */ r) => r.status === 'failed').map((/** @type {any} */ r) => ({ name: r.name, ok: false, message: r.reason })) })
  const failed = found.filter((f) => f.list.length > 0)
  const known = told ?? [autoKey]
  return { told: failed.map((f) => f.key), list: failed.filter((f) => !known.includes(f.key)).flatMap((f) => f.list) }
}

/** 내보내기 미리보기 요약 @param {any} plan */
export function exportSummary(plan) {
  const kb = Math.round(plan.bytes / 1024)
  return tr`봇 ${plan.bots} · 자동화 ${plan.automations} · 프로젝트 ${plan.projects} · 플러그인 ${plan.plugins} · 도구 ${plan.tools} · 파일 ${plan.files}개(${kb}KB)`
}

/** 체크 목록 토글 @param {string[]} list @param {string} key @param {boolean} on */
export function toggle(list, key, on) {
  return on ? [...new Set([...list, key])] : list.filter((k) => k !== key)
}

/** 일하는 워커 계기판의 글과 넘침 여부. 기준 0은 제한 없음(0.8.6)이라 수만 적는다 @param {number} workers @param {number} limit */
export function workerCount(workers, limit) {
  if (!(limit > 0)) return { text: tr`${workers}개`, warn: false }
  return { text: tr`${workers}개 / 기준 ${limit}개`, warn: workers > limit }
}

// ── 조직 탭 봇 카드 정렬(0.9.2). 화면 순서만 바꾸고 봇의 이름·설정은 건드리지 않는다 ──

/**
 * 정렬 기준(0.9.5). 이름·작업 상태마다 오름차순 ↑과 내림차순 ↓. short는 단추에 보일 짧은 이름
 * 팀순·직책순·기존 순서는 뺐고, 0.9.4까지의 작업 상태순은 바쁨·보통·한가함 순으로 놓음.
 * 작업 상태 정렬일 때는 0.9.4처럼 카드에 「작업 중」·「답 대기」 같은 배지(botStates)도 보임
 */
export const ORG_SORTS = [
  { value: 'name-asc', label: tr`이름 ↑ 오름차순`, short: tr`이름 ↑` },
  { value: 'name-desc', label: tr`이름 ↓ 내림차순`, short: tr`이름 ↓` },
  { value: 'load-asc', label: tr`작업 상태 ↑ 바쁨부터`, short: tr`작업 상태 ↑` },
  { value: 'load-desc', label: tr`작업 상태 ↓ 한가함부터`, short: tr`작업 상태 ↓` }
]

/** 0.9.4까지 저장된 값. 팀순·이름순·직책순은 이름 오름차순, 작업 상태순은 작업 상태 오름차순 */
/** @type {Record<string, string>} */
const OLD_SORTS = { team: 'name-asc', name: 'name-asc', role: 'name-asc', status: 'load-asc' }

/** 고른 적이 없거나 기존 순서(given)·모르는 값이면 이름 ↑ @param {string} value */
export const orgSortOf = (value) => OLD_SORTS[value] ?? (ORG_SORTS.some((s) => s.value === value) ? value : 'name-asc')

/** 작업 상태. 이 순서로 놓는다 */
export const BOT_STATES = [
  { value: 'working', label: tr`작업 중` },
  { value: 'asking', label: tr`답 대기` },
  { value: 'waiting', label: tr`선행 대기` },
  { value: 'planned', label: tr`시작 전` },
  { value: 'idle', label: tr`쉬는 중` },
  { value: 'paused', label: tr`멈춤` },
  { value: 'unknown', label: tr`상태 모름` }
]

/**
 * 작업 현황 자료(board.read)에서 봇 id마다 작업 상태. 자료가 없으면 모두 「상태 모름」
 * - 한 봇에 일이 여럿이면 작업 중 > 답 대기 > 선행 대기 > 시작 전
 * - 일이 없으면 쉬는 중(멈춘 봇은 멈춤). 그 컴퓨터가 연결되지 않았거나 대화를 다 읽지 못했으면 상태 모름
 * @param {{ open: { status: string, labels: { botId: string | null } }[], waitingChats: { labels: { botId: string | null } }[], workingChats: { labels: { botId: string | null } }[], offline: { name: string }[], chatsUnread: string[] } | null} board
 * @param {{ id: string, paused: boolean, computer?: string | null }[]} bots
 * @returns {Map<string, string>}
 */
export function botStates(board, bots) {
  const states = new Map()
  if (!board) {
    for (const b of bots) states.set(b.id, 'unknown')
    return states
  }
  const rank = (/** @type {string} */ value) => BOT_STATES.findIndex((s) => s.value === value)
  const found = new Map()
  const mark = (/** @type {string | null | undefined} */ id, /** @type {string} */ value) => {
    if (id && (!found.has(id) || rank(value) < rank(found.get(id)))) found.set(id, value)
  }
  /** @type {Record<string, string>} */
  const BY_STATUS = { in_progress: 'working', needs_you: 'asking', waiting: 'waiting', planned: 'planned' }
  // 0.9.6 「답했음」으로 내린 답 대기 항목은 봇이 처리 중인 일로 본다
  // 대표 카드는 묶인 실행 항목마다 그 봇의 상태로 센다. 닫힌 대표 항목(closed)의 봇은 그 카드로 세지 않는다
  for (const task of unfold(board.open)) mark(task.labels?.botId, task.answered ? 'working' : (BY_STATUS[task.status] ?? 'planned'))
  for (const chat of board.workingChats ?? []) mark(chat.labels?.botId, 'working')
  for (const chat of board.waitingChats ?? []) mark(chat.labels?.botId, 'asking')
  const offline = new Set((board.offline ?? []).map((o) => o.name))
  const unread = new Set(board.chatsUnread ?? [])
  for (const b of bots) {
    if (found.has(b.id)) states.set(b.id, found.get(b.id))
    else if ((b.computer && offline.has(b.computer)) || unread.has(b.computer ?? tr`이 컴퓨터`)) states.set(b.id, 'unknown')
    else states.set(b.id, b.paused ? 'paused' : 'idle')
  }
  return states
}


/**
 * 대표 카드를 펼친 남은 항목. 대표 항목 자신(닫혔으면 뺌)과 묶인 실행 항목 가운데 열린 것. 대표 카드의 상태·단계는 화면용 계산이라
 * 봇마다의 상태는 실제 항목으로 센다. 답을 기다려 따로 나온 실행 항목(rep)은 대표 카드 안에서 세므로 뺀다
 * @param {any[] | undefined} open @returns {any[]}
 */
export function unfold(open) {
  return (open ?? []).flatMap((task) => {
    if (task.rep) return []
    const members = (task.members ?? []).filter((/** @type {any} */ member) => member.closedAt === null).map((/** @type {any} */ member) => member.task)
    if (!members.length && !(task.members ?? []).length) return [task]
    const own = task.closed ? [] : [{ ...task, status: task.ownStatus ?? task.status, workers: task.workers }]
    return [...own, ...members]
  })
}

/** 열린 항목이 하나도 없는 봇인지. 항목이 있는 봇은 항목으로만 센다(같은 일을 두 번 세지 않게) @param {any} board */
function withoutItems(board) {
  const itemed = new Set(unfold(board.open).map((task) => task.labels?.botId))
  return (/** @type {{ labels?: { botId?: string | null } }} */ { labels }) => !!labels?.botId && !itemed.has(labels.botId)
}

/** 열린 항목이 없는 봇의, 항목 없이 도는 대화와 워커(흐름 보기의 카드와 같음) @param {any} board */
export function looseTasks(board) {
  const mine = withoutItems(board)
  return flowLoose({ ...board, waitingChats: (board.waitingChats ?? []).filter(mine), workingChats: (board.workingChats ?? []).filter(mine) })
}

/** 조직도 봇 카드 왼쪽 위 라벨(0.9.5) */
export const BOT_LOADS = [
  { value: 'busy', label: tr`바쁨` },
  { value: 'normal', label: tr`보통` },
  { value: 'idle', label: tr`한가함` }
]

/**
 * 봇 id마다 바쁨·보통·한가함. 판단은 여기에만 둔다
 * - 그 봇의 남은 항목에 일하는 워커(outcome running)가 하나라도 있으면 바쁨
 * - 일하는 워커는 없고 진행 중(in_progress) 항목만 있으면 보통
 * - 둘 다 없으면 한가함(주인 확인 필요·기다림·시작 전 항목만 있어도 한가함)
 * - 열린 항목이 하나도 없는 봇은 항목 없는 일로 본다: 맡긴 워커가 일하면 바쁨, 대화만 일하면 보통
 * 작업 현황 자료가 없거나 그 봇의 컴퓨터가 연결되지 않아 읽지 못했으면 그 봇은 넣지 않는다(라벨을 그리지 않음)
 * @param {{ open: { status: string, labels: { botId: string | null }, workers?: { outcome: string }[] }[], workingChats?: any[], offline: { name: string }[] } | null} board
 * @param {{ id: string, computer?: string | null }[]} bots
 * @returns {Map<string, string>}
 */
export function botLoads(board, bots) {
  const loads = new Map()
  if (!board) return loads
  const working = new Set()
  const going = new Set()
  for (const task of unfold(board.open)) {
    const id = task.labels?.botId
    if (!id) continue
    if ((task.workers ?? []).some((/** @type {any} */ w) => w.outcome === 'running')) working.add(id)
    if (task.status === 'in_progress') going.add(id)
  }
  for (const { labels, worker } of (board.workingChats ?? []).filter(withoutItems(board))) {
    if (worker && !isIdle(worker)) working.add(labels.botId)
    else if (!worker || worker.chatBusy) going.add(labels.botId)
  }
  for (const b of bots.filter(readOn(board))) loads.set(b.id, working.has(b.id) ? 'busy' : going.has(b.id) ? 'normal' : 'idle')
  return loads
}

/** 작업 현황이 그 봇의 컴퓨터를 읽었는지. 연결되지 않은(offline) 컴퓨터의 봇은 거짓 @param {any} board */
function readOn(board) {
  const offline = new Set((board.offline ?? []).map((/** @type {any} */ o) => o.name))
  return (/** @type {{ computer?: string | null }} */ b) => !(b.computer && offline.has(b.computer))
}

/**
 * 조직 탭 봇 카드의 맡은 일. 봇 id마다 그 봇의 열린 항목(시작 전·진행 중·기다림·주인 확인 필요) 제목과 진행률(%, 단계가 없으면 null).
 * 대표 카드는 botLoads처럼 펼쳐 묶인 실행 항목을 각 봇에 넣고, 대표 항목 자신은 작업 현황 카드와 같은 진행률로 넣는다.
 * 열린 항목이 없는 봇은 항목 없는 대화와 워커를 넣고 loose를 붙인다. 작업 현황 자료가 없거나 그 봇의 컴퓨터를 읽지 못했으면 그 봇은 넣지 않는다(목록을 그리지 않음)
 * @param {{ open: { title: string, labels: { botId: string | null }, steps: { state: string }[] }[], offline: { name: string }[] } | null} board
 * @param {{ id: string, computer?: string | null }[]} bots
 * @returns {Map<string, { title: string, percent: number | null, loose?: boolean }[]>}
 */
export function botWork(board, bots) {
  const work = new Map()
  if (!board) return work
  for (const b of bots.filter(readOn(board))) work.set(b.id, [])
  for (const task of unfold(board.open)) work.get(task.labels?.botId)?.push({ title: task.title, percent: stepPercent(task.steps ?? []) })
  for (const { title, labels } of looseTasks(board)) work.get(labels.botId)?.push({ title, percent: null, loose: true })
  return work
}

/**
 * 정렬한 새 목록
 * - 이름은 봇 이름 전체 문자열을 그대로 비교한다. 같으면 id 순이라 누를 때마다 흔들리지 않는다
 * - 작업 상태는 글자가 아니라 BOT_LOADS 순서(바쁨·보통·한가함)로 놓는다. 내림차순은 그 반대
 * - 라벨이 없는 봇(상태를 읽지 못함)은 어느 방향이든 맨 뒤, 상태가 같으면 이름 오름차순
 * @template {{ id: string, name: string }} T
 * @param {T[]} bots @param {string} sort @param {Map<string, string>} loads botLoads의 값
 * @returns {T[]}
 */
export function sortBots(bots, sort, loads = new Map()) {
  sort = orgSortOf(sort)
  const byName = (/** @type {T} */ a, /** @type {T} */ b) => a.name.localeCompare(b.name, 'ko') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  if (sort === 'name-asc') return [...bots].sort(byName)
  if (sort === 'name-desc') return [...bots].sort((a, b) => byName(b, a))
  const down = sort === 'load-desc'
  const rank = (/** @type {T} */ b) => {
    const at = BOT_LOADS.findIndex((s) => s.value === loads.get(b.id))
    if (at < 0) return Infinity
    return down ? BOT_LOADS.length - 1 - at : at
  }
  return [...bots].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    return ra === rb ? byName(a, b) : ra < rb ? -1 : 1
  })
}
