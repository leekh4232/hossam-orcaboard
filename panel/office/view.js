// 패널이 쓰는 순수 계산. DOM을 만지지 않아 단위 시험으로 확인한다.

export const KEEP = '__keep__'

export const TABS = [
  { id: 'org', label: '조직' },
  { id: 'projects', label: '프로젝트' },
  { id: 'workers', label: '워커' },
  { id: 'sync', label: '동기화' },
  { id: 'backup', label: '백업·복원' }
]

export const GUIDES = [
  { value: 'keep', label: '그대로' },
  { value: '팀장', label: '팀장 지침' },
  { value: '비서실장', label: '비서실장 지침' },
  { value: 'none', label: '지침 빼기' }
]

export const STATUS_LABEL = { new: '새로 만듦', changed: '바뀜', same: '같음', manual: '손으로 해야 함' }

export const JOURNAL_LABEL = {
  hide: '숨김',
  unhide: '숨김 해제',
  unregister: '삭제(등록 해제)',
  reregister: '다시 등록',
  register: '새 폴더 등록',
  'bot-set': '봇 모델·강도',
  'automation-edit': '자동화 AI',
  'soul-apply': 'SOUL.md',
  'soul-restore': 'SOUL.md 되돌림',
  restore: '백업 복원',
  'restore-undo': '복원 되돌림',
  'backup-export': '내보내기',
  'worker-cleanup': '워커 정리',
  'worker-cleanup-undo': '워커 정리 되돌림',
  'bot-copy': '봇 설정 복사',
  'memory-edit': 'MEMORY.md',
  'look-around': '둘러보기',
  'tool-add': '봇 도구 더함',
  'tool-rm': '봇 도구 뺌',
  'soul-markers': 'SOUL.md 구간 표시',
  'data-move': '자료 폴더',
  'plugin-update': '플러그인 업데이트',
  sync: '동기화'
}

/** 아바타 대신 보일 이름 첫 글자 */
export const initial = (name) => [...String(name ?? '')][0] ?? '?'

export const orNull = (v) => (v && v !== KEEP ? v : null)

/** 모델 고르기: 맨 앞은 「바꾸지 않음」 */
export function modelOptions(catalog, agent, keepLabel) {
  const list = (agent && catalog?.agents?.[agent]?.models) || []
  return [{ value: KEEP, label: keepLabel }, ...list.map((m) => ({ value: m.id, label: `${m.label}${m.isDefault ? ' (기본)' : ''}` }))]
}

/** 강도 고르기: 모델을 골랐으면 그 모델이 받는 강도만 */
export function effortOptions(catalog, agent, model, keepLabel) {
  const list = (agent && catalog?.agents?.[agent]?.models) || []
  const picked = list.find((m) => m.id === model)
  const efforts = picked ? picked.efforts : [...new Set(list.flatMap((m) => m.efforts))]
  return [{ value: KEEP, label: keepLabel }, ...efforts.map((e) => ({ value: e, label: e }))]
}

/** 카드 아래 한 줄: AI와 모델·강도. null은 Orca 기본값 */
export function modelLine(bot) {
  return `${bot.agent} · ${bot.model ?? 'Orca 기본값'} / ${bot.effort ?? '기본'}`
}

// ── 0.5.0 봇 상세의 드롭다운 세 개 ──────────────────────────
// 「그대로」 항목이 없다. 지금 값이 기본 선택이고 목록에서 ✓로 보인다. ''는 Orca 기본값

/** 목록에 지금 값이 없으면 맨 앞에 넣고, 지금 값에 current 표시 */
function withCurrent(list, current, label) {
  const out = list.some((o) => o.value === current) ? list : [{ value: current, label: label(current) }, ...list]
  return out.map((o) => ({ ...o, current: o.value === current }))
}

export function modelChoices(catalog, agent, current) {
  const list = ((agent && catalog?.agents?.[agent]?.models) || []).map((m) => ({ value: m.id, label: `${m.label}${m.isDefault ? ' (기본)' : ''}` }))
  return withCurrent(list, current ?? '', (v) => (v ? v : 'Orca 기본값'))
}

/** 고른 모델이 받는 강도. 지금 값은 고른 모델이 지금 모델일 때만 ✓ */
export function effortChoices(catalog, agent, model, current, currentModel) {
  const models = (agent && catalog?.agents?.[agent]?.models) || []
  const picked = models.find((m) => m.id === model)
  const efforts = picked ? picked.efforts : [...new Set(models.flatMap((m) => m.efforts))]
  const list = efforts.map((e) => ({ value: e, label: e }))
  if ((model ?? '') !== (currentModel ?? '')) return list.map((o) => ({ ...o, current: false }))
  return withCurrent(list, current ?? '', (v) => (v ? v : '기본'))
}

export function guideChoices(current) {
  const list = [
    { value: '팀장', label: '팀장 지침' },
    { value: '비서실장', label: '비서실장 지침' },
    { value: 'none', label: '없음' }
  ]
  return withCurrent(list, current === null ? 'none' : current, () => '표시 깨짐')
}

// SOUL.md의 사무실 지침 구간 표시(src/office/soul.ts의 START·END·OLD_START·OLD_END와 같은 글). 표식 글은 바꾸지 않는다.
// 0.8.9부터 새 표시를 쓰고, 0.8.8까지의 옛 표시(HOM)도 읽음
const BLOCK_STARTS = ['<!-- 사무실 지침 시작 -->', '<!-- HOM 지침 시작 -->']
const BLOCK_ENDS = ['<!-- 사무실 지침 끝 -->', '<!-- HOM 지침 끝 -->']

/** 표시 목록 가운데 글에 든 것 하나의 자리. 모두 합쳐 정확히 한 번이 아니면 null */
function onlyMark(text, marks) {
  const found = []
  for (const m of marks) for (let at = text.indexOf(m); at >= 0; at = text.indexOf(m, at + 1)) found.push({ at, len: m.length })
  return found.length === 1 ? found[0] : null
}

/**
 * SOUL.md를 구간 앞 · 사무실 지침 구간 · 구간 뒤로 나눔. 구간은 봇 상세에서 읽기만 한다.
 * 표시가 없거나 깨졌으면(시작·끝이 하나씩이 아님) block은 ''이고 글 전체가 before
 */
export function splitSoul(text) {
  const s = onlyMark(text, BLOCK_STARTS)
  const e = onlyMark(text, BLOCK_ENDS)
  if (!s || !e || e.at < s.at) return { before: text, block: '', after: '' }
  const end = e.at + e.len
  return { before: text.slice(0, s.at), block: text.slice(s.at, end), after: text.slice(end) }
}

/** MEMORY.md의 줄(빈 줄 빼고, 줄 전체 글). 지우기는 이 글을 그대로 bot memory forget --fact에 넘김 */
export function memoryLines(memory) {
  return (memory ?? '').split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '')
}

/** 더할 줄 칸의 글 → 줄 목록 */
function addLines(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l !== '')
}

/** 저장 요청: 지금 값과 다른 것만 보냄. 해시는 화면에 띄운 파일의 것(그 뒤 밖에서 바뀌었으면 워커가 쓰지 않음) */
export function saveRequest(detail, edit) {
  const guideNow = detail.guide === null ? 'none' : detail.guide
  const modelChanged = edit.model !== (detail.model ?? '')
  const effortChanged = edit.effort !== (detail.effort ?? '')
  return {
    bot: detail.name,
    model: modelChanged && edit.model ? edit.model : null,
    effort: (modelChanged || effortChanged) && edit.effort ? edit.effort : null,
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

/** 상세에서 편집 칸 값. forget = 지울 MEMORY.md 줄, add = 더할 줄 칸의 글 */
export function editOf(detail) {
  return { model: detail.model ?? '', effort: detail.effort ?? '', guide: detail.guide === null ? 'none' : detail.guide, soul: detail.soul, forget: [], add: '' }
}

/** 저장 줄에 보일 바뀐 항목. 보내는 것과 같은 기준(saveRequest) */
export function changedLabels(detail, edit) {
  const req = saveRequest(detail, edit)
  const out = []
  if (req.model !== null) out.push('모델')
  if (req.effort !== null && edit.effort !== (detail.effort ?? '')) out.push('추론 강도')
  if (req.guide !== 'keep') out.push('지침')
  if (req.soul !== null) out.push('SOUL.md')
  if (req.forget.length > 0 || req.add.length > 0) out.push('MEMORY.md')
  return out
}

/**
 * 저장 뒤 편집 값: 워커가 돌려준 저장 뒤 상세가 기준(성공한 것은 새 값, 실패한 것은 저장 전 값).
 * SOUL.md 쓰기가 실패하면 지침은 되돌리되 손으로 쓴 글은 남겨 다시 저장할 수 있게 함.
 * 밖에서 바뀐 파일(result.changed)은 새로 읽은 글을 보이고, 주인이 고친 SOUL.md 글은 lost에 따로 남김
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
 */
export function draftOf(detail, edit) {
  return { bot: detail.name, soulHash: detail.soulHash, memoryHash: detail.memoryHash, edit }
}

export function restoreDraft(detail, draft) {
  const fresh = editOf(detail)
  if (!draft || draft.bot !== detail.name || !draft.edit) return { edit: fresh, note: '' }
  const same = draft.soulHash === detail.soulHash && draft.memoryHash === detail.memoryHash
  if (same) return { edit: { ...fresh, ...draft.edit }, note: '저장하지 않은 편집을 되살렸습니다.' }
  if (draft.edit.soul !== undefined && draft.edit.soul !== detail.soul) fresh.lost = draft.edit.soul
  return { edit: fresh, note: '저장하지 않은 편집이 있었지만 그 뒤 파일이 밖에서 바뀌어 새로 읽은 글을 띄웠습니다.' }
}

/** 봇 목록 카드에도 저장 뒤 값을 바로 넣음 */
export function patchBots(bots, detail) {
  return bots.map((b) => (b.name === detail.name ? { ...b, model: detail.model, effort: detail.effort, purpose: detail.purpose } : b))
}

/** 프로젝트 둘째 줄: 경로 · 종류 · 마지막 사용 */
export function projectMeta(row, now) {
  const kind = row.kind === 'folder' ? '폴더' : 'git'
  const used = row.lastUsedAt ? agoText(now - row.lastUsedAt) : '쓴 적 없음'
  return `${row.home || row.path} · ${kind} · ${used}`
}

/** 프로젝트 첫 줄의 상태 표시 */
export function projectTags(row) {
  const tags = []
  if (row.hidden) tags.push('숨김')
  if (row.candidate) tags.push(`${Math.floor(row.idleHours)}시간 안 씀`)
  if (row.protections.length) tags.push('보호')
  else if (row.unregisterBlocks.length) tags.push('삭제 불가')
  return tags
}

export function agoText(ms) {
  const m = Math.max(0, Math.floor(ms / 60_000))
  if (m < 60) return `${m}분 전`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}시간 전`
  return `${Math.floor(h / 24)}일 전`
}

export const roleText = (role) => (role === '그 밖' ? '봇' : role)

/** 프로젝트 줄의 상태 칸 */
export function projectState(row) {
  return `${row.hidden ? '숨김' : '보임'}${row.candidate ? ` · ${Math.floor(row.idleHours)}시간 안 씀` : ''}`
}

/** 프로젝트 줄의 「못 하는 까닭」 */
export function projectGuard(row) {
  if (row.protections.length > 0) return row.protections.join(', ')
  if (row.unregisterBlocks.length > 0) return `삭제 불가: ${row.unregisterBlocks.join(', ')}`
  return ''
}

/** 결과 목록이 모두 성공인지와 보일 줄 */
export function resultLines(list) {
  const items = Array.isArray(list) ? list : [list]
  return { ok: items.every((o) => o.ok), lines: items.map((o) => `${o.name}: ${o.message}`) }
}

/** 내보내기 미리보기 요약 */
export function exportSummary(plan) {
  const kb = Math.round(plan.bytes / 1024)
  return `봇 ${plan.bots} · 자동화 ${plan.automations} · 프로젝트 ${plan.projects} · 플러그인 ${plan.plugins} · 도구 ${plan.tools} · 파일 ${plan.files}개(${kb}KB)`
}

/** 체크 목록 토글 */
export function toggle(list, key, on) {
  return on ? [...new Set([...list, key])] : list.filter((k) => k !== key)
}

export function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 일하는 워커 계기판의 글과 넘침 여부. 기준 0은 제한 없음(0.8.6)이라 수만 적는다 */
export function workerCount(workers, limit) {
  if (!(limit > 0)) return { text: `${workers}개`, warn: false }
  return { text: `${workers}개 / 기준 ${limit}개`, warn: workers > limit }
}

// ── 조직 탭 봇 카드 정렬(0.9.2). 화면 순서만 바꾸고 봇의 이름·설정은 건드리지 않는다 ──

/** 정렬 기준. short는 단추에 보일 짧은 이름 */
export const ORG_SORTS = [
  { value: 'given', label: '기존 순서', short: '기존 순서' },
  { value: 'team', label: '팀순', short: '팀순' },
  { value: 'name', label: '이름순', short: '이름순' },
  { value: 'role', label: '직책순', short: '직책순' },
  { value: 'status', label: '작업 상태순', short: '상태순' }
]

/** 작업 상태. 이 순서로 놓는다 */
export const BOT_STATES = [
  { value: 'working', label: '작업 중' },
  { value: 'asking', label: '답 대기' },
  { value: 'waiting', label: '선행 대기' },
  { value: 'planned', label: '시작 전' },
  { value: 'idle', label: '쉬는 중' },
  { value: 'paused', label: '멈춤' },
  { value: 'unknown', label: '상태 모름' }
]

/** 저장된 값이 모르는 것이면 기존 순서 */
export const orgSortOf = (value) => (ORG_SORTS.some((s) => s.value === value) ? value : 'given')

const TEAM = /^\[(\d+)팀\]/
/** 이름 앞 말머리([1팀], [본부] 등)를 뺀 이름 */
export const bareName = (name) => String(name).replace(/^\[[^\]]*\]\s*/, '')
const ROLE_RANK = { 비서실장: 0, 팀장: 1 }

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
  const rank = (value) => BOT_STATES.findIndex((s) => s.value === value)
  const found = new Map()
  const mark = (id, value) => {
    if (id && (!found.has(id) || rank(value) < rank(found.get(id)))) found.set(id, value)
  }
  const BY_STATUS = { in_progress: 'working', needs_you: 'asking', waiting: 'waiting', planned: 'planned' }
  for (const task of board.open ?? []) mark(task.labels?.botId, BY_STATUS[task.status] ?? 'planned')
  for (const chat of board.workingChats ?? []) mark(chat.labels?.botId, 'working')
  for (const chat of board.waitingChats ?? []) mark(chat.labels?.botId, 'asking')
  const offline = new Set((board.offline ?? []).map((o) => o.name))
  const unread = new Set(board.chatsUnread ?? [])
  for (const b of bots) {
    if (found.has(b.id)) states.set(b.id, found.get(b.id))
    else if ((b.computer && offline.has(b.computer)) || unread.has(b.computer ?? '이 컴퓨터')) states.set(b.id, 'unknown')
    else states.set(b.id, b.paused ? 'paused' : 'idle')
  }
  return states
}

/**
 * 정렬한 새 목록. 순위가 같으면 말머리 뺀 이름, 전체 이름, id 순이라 누를 때마다 흔들리지 않는다
 * @template {{ id: string, name: string, role: string }} T
 * @param {T[]} bots @param {string} sort @param {Map<string, string>} states
 * @returns {T[]}
 */
export function sortBots(bots, sort, states = new Map()) {
  if (orgSortOf(sort) === 'given') return [...bots]
  const team = (b) => {
    const m = TEAM.exec(b.name)
    return m ? Number(m[1]) : Infinity
  }
  const key = {
    team,
    name: () => 0,
    role: (b) => ROLE_RANK[b.role] ?? 2,
    status: (b) => {
      const at = BOT_STATES.findIndex((s) => s.value === (states.get(b.id) ?? 'unknown'))
      return at < 0 ? BOT_STATES.length : at
    }
  }[sort]
  const byName = (a, b) => bareName(a.name).localeCompare(bareName(b.name), 'ko') || a.name.localeCompare(b.name, 'ko') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return [...bots].sort((a, b) => key(a) - key(b) || byName(a, b))
}
