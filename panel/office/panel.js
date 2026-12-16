// 사무실 관리 탭(옛 Hossam Office Manager 0.6.0). 탭 줄: 작업 현황 / 조직 / 프로젝트 / 워커 / 백업·복원. 한 화면에 한 가지 일.
// 탭 줄은 이 파일이 그린다. 「작업 현황」 탭은 ../panel.js가 그리는 #board-root를 보이기만 한다.
// 자료는 모두 워커에 물어서 받는다. 바꾼 것은 「변경 기록」(모든 탭 오른쪽 위)에 남고 거기서 되돌린다.
// 화면은 상태가 바뀔 때 #main을 통째로 다시 그린다. 글 입력은 상태만 바꾸고 다시 그리지 않아 초점을 잃지 않는다.
import {
  workerCount,
  afterSave,
  changedLabels,
  draftOf,
  editOf,
  memoryLines,
  restoreDraft,
  botStates,
  BOT_STATES,
  ORG_SORTS,
  orgSortOf,
  sortBots,
  splitSoul,
  patchBots,
  effortChoices,
  effortOptions,
  guideChoices,
  modelChoices,
  projectMeta,
  projectTags,
  saveRequest,
  errorText,
  exportSummary,
  GUIDES,
  initial,
  JOURNAL_LABEL,
  KEEP,
  modelLine,
  modelOptions,
  orNull,
  projectGuard,
  resultLines,
  roleText,
  STATUS_LABEL,
  TABS,
  toggle
} from './view.js'
import { avatarStore, AVATAR_EVERY_MS } from '../format.js'

/** 일하는 워커 계기판. 기준이 0이면 수만 보이고 넘침 표시를 하지 않는다 @param {number} workers @param {number} limit */
function workerMeter(workers, limit) {
  const { text, warn } = workerCount(workers, limit)
  return el('div', { class: `meter${warn ? ' warn' : ''}` }, el('span', {}, '일하는 워커'), el('span', {}, text))
}

/** 자동화에 고를 수 있는 AI(automations edit --agent). 알파벳 순이고 어느 것도 먼저 고르지 않는다 */
const AGENTS = ['claude', 'codex']

const NAMES = { org: '조직', models: '모델 목록', projects: '프로젝트', usage: '사용량', cleanup: '워커 정리 목록', journal: '변경 기록', dataInfo: '자료 폴더', backup: '백업', sync: '동기화' }
const LONG = { timeoutMs: 120_000 }
const MID = { timeoutMs: 60_000 }

/** 첫 탭은 작업 현황(../panel.js) */
const ALL_TABS = [{ id: 'board', label: '작업 현황' }, ...TABS]

const state = {
  tab: 'board',
  /** 탭 안의 화면: org(list|bot|add|autos), 모든 탭(journal = 변경 기록) */
  view: 'list',
  busy: false,
  error: '',
  org: null,
  models: null,
  projects: null,
  usage: null,
  cleanup: null,
  journal: null,
  /** 자료 폴더와 알림(data.info, 0.8.9) */
  dataInfo: null,
  backup: null,
  detail: null,
  /** 조직 탭 봇 카드의 정렬 기준(0.9.2). 플러그인 저장소 orgSort에 둠 */
  orgSort: 'given',
  /** 작업 상태순 정렬에 쓰는 작업 현황 자료와 받은 시각. 작업 현황 탭이 읽은 것을 함께 쓴다 */
  board: null,
  boardAt: 0,
  edit: { model: '', effort: '', guide: 'none', soul: '', forget: [], add: '' },
  /** 저장하지 않은 편집을 되살렸거나 버린 까닭(봇 상세 위에 한 줄) */
  draftNote: '',
  /** 봇 상세: 더할 도구 칸, 빼기 확인 중인 도구, 둘러보기 고르기 */
  tool: { source: '', name: '' },
  toolConfirm: null,
  look: { on: 'keep', every: '', days: 'keep', focusMode: 'keep', focus: '' },
  /** 봇 상세 저장 줄의 마지막 결과 { ok, lines }. 값을 다시 바꾸면 지움 */
  saveResult: null,
  /** 저장하지 않고 나가려 할 때 미뤄 둔 이동(저장 줄에 경고) */
  leaving: null,
  /** 펼친 드롭다운(model|effort|guide) */
  menu: null,
  /** 백업·복원 화면에서 펼친 쪽(export|import) */
  backupMode: null,
  /** 0.9.0 동기화: 화면 자료(undefined: 읽는 중), 저장 위치 입력 초안, 처음 맞추기에서 고른 것 */
  sync: undefined,
  syncDraft: null,
  syncReview: {},
  form: null,
  formSkills: [],
  autoSel: [],
  /** 자동화 AI 바꾸기. 어느 AI도 먼저 고르지 않는다('' = 아직 안 고름) */
  auto: { agent: '', model: KEEP, effort: KEEP },
  changePlan: null,
  picked: [],
  confirmDelete: false,
  cleanupSel: [],
  dir: '',
  exportPlan: null,
  importPath: '',
  /** 「찾아보기」: { target: export|import, data: BrowseResult|null }. 닫혀 있으면 null */
  browse: null,
  restorePlan: null,
  restoreSel: [],
  focus: ''
}

const tabs = document.getElementById('tabs')
const boardRoot = document.getElementById('board-root')
const officeRoot = document.getElementById('office-root')
const result = document.getElementById('result')
const main = document.getElementById('main')

// ── 그리기 도구 ───────────────────────────────────────────

function el(tag, attrs, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue
    if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'class') node.className = value
    else if (key === 'value') node.value = value
    else if (key === 'checked') node.checked = true
    else node.setAttribute(key, value === true ? '' : value)
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : String(child))
  }
  return node
}

const button = (label, onClick, extra = {}) => el('button', { type: 'button', onClick, disabled: state.busy || extra.disabled, class: extra.class, title: extra.title }, label)

function select(options, value, onChange, label) {
  return el(
    'select',
    { 'aria-label': label, onChange: (e) => onChange(e.target.value) },
    options.map((o) => el('option', { value: o.value, selected: o.value === value }, o.label))
  )
}

function field(label, control) {
  return el('label', { class: 'field' }, el('span', {}, label), control)
}

/** 봇 이름의 id(조직 목록). 그림은 id로 찾는다(0.9.1) */
const botIdOf = (name) => state.org?.bots.find((b) => b.name === name)?.id ?? null

/** 아바타: 그림이 오면 그림, 이모지면 글자, 없으면 이름 첫 글자. id가 있으면 id로 찾는다 */
function avatar(name, size, id = botIdOf(name)) {
  const node = el('span', { class: `avatar ${size}`, 'aria-hidden': 'true' })
  const got = avatars.get(id ?? name)
  if (got && 'image' in got) {
    const img = el('img', { alt: '', src: got.image })
    img.addEventListener('error', () => node.replaceChildren(initial(name)))
    node.append(img)
  } else node.append(got && 'emoji' in got ? got.emoji : initial(name))
  return node
}

/** 봇 id마다 물은 그림. 30초마다 다시 물어 바뀌면 다시 그린다(0.9.2). 묻는 이름은 그때의 조직 목록에서 찾는다 */
const avatars = avatarStore((id) => orca.plugin.request('office.avatar.read', { bot: state.org?.bots.find((b) => b.id === id)?.name ?? '', id }))

/** 처음 보는 봇과 물은 지 30초가 지난 봇의 그림을 묻는다 @param {{ id: string, name: string }[]} bots */
async function loadAvatars(bots) {
  // 봇 상세·추가 화면은 입력 중일 수 있어 다시 그리지 않는다. 바뀐 그림은 다음에 그릴 때 보인다
  if ((await avatars.load(bots.map((b) => b.id))) && state.view === 'list') draw()
}

// 조직 탭 목록을 보는 동안 30초마다. 다른 탭·화면이거나 패널이 가려졌으면 묻지 않는다
setInterval(() => {
  if (state.tab === 'org' && state.view === 'list' && state.org && !document.hidden) {
    void loadAvatars(state.org.bots)
    if (state.orgSort === 'status') void loadBoard()
  }
}, AVATAR_EVERY_MS)

function table(columns, rows, opts = {}) {
  const head = el(
    'tr',
    {},
    opts.select ? el('th', { class: 'check' }) : null,
    columns.map((c) => el('th', {}, c.label))
  )
  const body = rows.map((r) =>
    el(
      'tr',
      { class: r.disabled ? 'off' : undefined, onClick: opts.onRow ? () => opts.onRow(r.key) : undefined },
      opts.select
        ? el(
            'td',
            { class: 'check' },
            el('input', {
              type: 'checkbox',
              'aria-label': `${r.cells[columns[0].key]} 고르기`,
              checked: opts.select.picked.includes(r.key),
              disabled: r.disabled,
              onClick: (e) => e.stopPropagation(),
              onChange: (e) => opts.select.onChange(toggle(opts.select.picked, r.key, e.target.checked))
            })
          )
        : null,
      columns.map((c) => el('td', {}, r.cells[c.key] ?? ''))
    )
  )
  if (rows.length === 0) return el('p', { class: 'muted' }, opts.empty ?? '없습니다')
  return el('table', { 'aria-label': opts.label }, el('thead', {}, head), el('tbody', {}, body))
}

// ── 결과와 오류 ───────────────────────────────────────────

function showResult(title, list) {
  const { ok, lines } = resultLines(list)
  result.className = ok ? 'ok' : 'fail'
  result.replaceChildren(el('strong', {}, title), ...lines.map((l) => el('p', { class: 'small' }, l)), button('닫기', () => (result.hidden = true), { class: 'link' }))
  result.hidden = false
}

/** 워커에 일을 맡기고 결과를 위 상자에 보임 */
async function act(title, ask, after) {
  state.busy = true
  result.hidden = true
  draw()
  try {
    showResult(title, await ask())
    await after?.()
  } catch (error) {
    showResult(title, { name: title, ok: false, message: errorText(error) })
  }
  state.busy = false
  draw()
}

/** 읽기. 실패하면 화면 위에 까닭을 보임 */
async function load(key, ask) {
  try {
    state[key] = await ask()
    state.error = ''
  } catch (error) {
    state.error = `${NAMES[key] ?? key} 읽기 실패: ${errorText(error)}`
  }
  draw()
}

const loaders = {
  // 작업 현황은 ../panel.js가 스스로 읽는다. 보이게 되면 board:shown으로 알린다.
  board: async () => window.dispatchEvent(new Event('board:shown')),
  org: async () => {
    await Promise.all([load('org', () => orca.plugin.request('org.read')), state.models ? null : load('models', () => orca.plugin.request('models.read', { refresh: false }, LONG))])
    if (state.org) void loadAvatars(state.org.bots)
    if (state.orgSort === 'status') void loadBoard()
  },
  projects: () => load('projects', () => orca.plugin.request('projects.read', undefined, MID)),
  workers: () => Promise.all([load('usage', () => orca.plugin.request('office.usage.read')), load('cleanup', () => orca.plugin.request('cleanup.read', undefined, MID))]),
  backup: () => load('backup', () => orca.plugin.request('backup.read', undefined, MID)),
  sync: () => load('sync', () => orca.plugin.request('sync.read', undefined, MID)),
  journal: () => Promise.all([load('journal', () => orca.plugin.request('journal.read')), load('dataInfo', () => orca.plugin.request('data.info'))])
}

/** 지금 보는 화면을 다시 읽음 */
const reload = () => (state.view === 'journal' ? loaders.journal() : loaders[state.tab]())

/** 봇 상세에서 저장하지 않은 값이 있으면 바로 나가지 않고 저장 줄에 경고를 띄움 */
function unsaved() {
  return state.view === 'bot' && state.detail ? changedLabels(state.detail, state.edit) : []
}

// 패널은 숨으면 닫힌다(whenHidden: close). 봇 상세의 저장하지 않은 편집은 storage의 초안으로 남겨 다시 열 때 되살림
let draftTimer = null
function keepDraft() {
  if (state.view !== 'bot' || !state.detail) return
  clearTimeout(draftTimer)
  const value = unsaved().length > 0 ? draftOf(state.detail, state.edit) : null
  draftTimer = setTimeout(() => orca.storage.set('draft', value).catch(() => undefined), 300)
}
function clearDraft() {
  clearTimeout(draftTimer)
  orca.storage.set('draft', null).catch(() => undefined)
}

function leave(go) {
  if (unsaved().length === 0 || state.busy) return go()
  state.leaving = go
  state.menu = null
  draw()
}

function openTab(id) {
  clearDraft()
  state.tab = id
  state.view = 'list'
  state.menu = null
  result.hidden = true
  orca.storage.set('tab', id).catch(() => undefined)
  draw()
  void loaders[id]()
}

// ── 조직 ─────────────────────────────────────────────────

const stateText = (value) => BOT_STATES.find((s) => s.value === value)?.label ?? '상태 모름'

/** 「정렬」 단추와 기준 목록. 단추에 지금 기준이 보인다(0.9.2) */
function sortMenu() {
  const open = state.menu === 'orgSort'
  const picked = ORG_SORTS.find((s) => s.value === state.orgSort) ?? ORG_SORTS[0]
  return el(
    'div',
    { class: 'sort' },
    el(
      'button',
      { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': String(open), title: '봇 카드 정렬', onClick: (ev) => { ev.stopPropagation(); state.menu = open ? null : 'orgSort'; draw() } },
      `정렬: ${picked.short} ▾`
    ),
    open
      ? el(
          'ul',
          { class: 'dd-list', role: 'listbox', 'aria-label': '봇 카드 정렬' },
          ORG_SORTS.map((s) =>
            el(
              'li',
              { role: 'option', 'aria-selected': String(s.value === state.orgSort), class: s.value === state.orgSort ? 'on' : undefined, onClick: (ev) => { ev.stopPropagation(); state.menu = null; pickSort(s.value) } },
              el('span', { class: 'tick' }, s.value === state.orgSort ? '✓' : ''),
              s.label
            )
          )
        )
      : null
  )
}

/** 기준을 고르면 저장하고 다시 그림. 봇의 이름·설정은 바꾸지 않는다 */
function pickSort(value) {
  state.orgSort = orgSortOf(value)
  orca.storage.set('orgSort', state.orgSort).catch(() => undefined)
  draw()
  if (state.orgSort === 'status') void loadBoard()
}

/** 작업 상태순일 때만 작업 현황을 읽는다. 1분 안에 받은 것이 있으면 그것을 씀. 읽지 못하면 앞의 것을 두고, 없으면 모두 「상태 모름」 */
let boardLoading = false
async function loadBoard() {
  if (boardLoading || Date.now() - state.boardAt < 60_000) return
  boardLoading = true
  try {
    state.board = await orca.plugin.request('board.read', null, MID)
    state.boardAt = Date.now()
  } catch {}
  boardLoading = false
  if (state.tab === 'org' && state.view === 'list') draw()
}
// 작업 현황 탭(../panel.js)이 읽은 자료도 받는다
window.addEventListener('board:read', (ev) => {
  state.board = /** @type {CustomEvent} */ (ev).detail
  state.boardAt = Date.now()
})

function orgList() {
  const org = state.org
  if (!org) return el('p', { class: 'muted' }, '읽는 중')
  const states = botStates(state.board, org.bots)
  return el(
    'div',
    {},
    el('div', { class: 'head' }, el('h2', {}, `봇 ${org.bots.length}개`), el('div', { class: 'head-actions' }, sortMenu(), button('봇 추가', () => go('add')))),
    el(
      'div',
      { class: 'cards' },
      sortBots(org.bots, state.orgSort, states).map((b) =>
        el(
          'button',
          { type: 'button', class: 'card', onClick: () => openBot(b.name), 'aria-label': `${b.name} 설정` },
          avatar(b.name, 'lg', b.id),
          el('span', { class: 'name' }, b.paused ? `${b.name} (멈춤)` : b.name),
          el('span', { class: 'badges' }, el('span', { class: 'badge' }, roleText(b.role)), state.orgSort === 'status' ? el('span', { class: `badge state-${states.get(b.id)}` }, stateText(states.get(b.id))) : null),
          b.purpose ? el('span', { class: 'purpose' }, b.purpose) : null,
          el('span', { class: 'small muted' }, modelLine(b))
        )
      )
    ),
    el('p', {}, button(`자동화 ${org.automations.length}개 ›`, () => go('autos'), { class: 'link' }))
  )
}

function go(view) {
  state.view = view
  state.changePlan = null
  result.hidden = true
  if (view === 'add') {
    state.form = null
    state.formSkills = []
  }
  draw()
}

async function openBot(name) {
  state.view = 'bot'
  state.detail = null
  state.saveResult = null
  state.leaving = null
  state.draftNote = ''
  state.toolConfirm = null
  state.tool = { source: '', name: '' }
  state.look = { on: 'keep', every: '', days: 'keep', focusMode: 'keep', focus: '' }
  result.hidden = true
  draw()
  try {
    const [d, draft] = await Promise.all([orca.plugin.request('bot.read', { bot: name }, MID), orca.storage.get('draft').catch(() => null)])
    state.detail = d
    const restored = restoreDraft(d, draft)
    state.edit = restored.edit
    state.draftNote = restored.note
    state.menu = null
  } catch (error) {
    state.error = errorText(error)
  }
  draw()
}

const back = (label = '← 봇 목록') => el('p', {}, button(label, () => leave(() => { clearDraft(); state.view = 'list'; state.menu = null; result.hidden = true; draw(); void loaders[state.tab]() }), { class: 'link' }))

/** 펼치는 목록. 지금 값 왼쪽에 ✓, 고른 값은 단추에 보임. 네이티브 select는 ✓ 자리를 못 그려서 직접 그림 */
function dropdown(key, label, choices, value, onPick) {
  const picked = choices.find((c) => c.value === value) ?? choices[0]
  const open = state.menu === key
  return el(
    'div',
    { class: 'dd' },
    el('span', { class: 'dd-label' }, label),
    el(
      'button',
      { type: 'button', class: 'dd-button', 'aria-haspopup': 'listbox', 'aria-expanded': String(open), disabled: state.busy, onClick: (ev) => { ev.stopPropagation(); state.menu = open ? null : key; draw() } },
      el('span', {}, picked?.label ?? '-'),
      el('span', { class: 'muted' }, '▾')
    ),
    open
      ? el(
          'ul',
          { class: 'dd-list', role: 'listbox', 'aria-label': label },
          choices.map((c) =>
            el(
              'li',
              { role: 'option', 'aria-selected': String(c.value === value), class: c.value === value ? 'on' : undefined, onClick: (ev) => { ev.stopPropagation(); state.menu = null; onPick(c.value); draw() } },
              el('span', { class: 'tick' }, c.current ? '✓' : ''),
              c.label
            )
          )
        )
      : null
  )
}

/** Orca의 봇 화면 열기. 봇 설정만 여는 주소가 Orca에 없어 그 봇의 Home 대화를 앞에 띄움 */
function openInOrca(d) {
  return act('Orca에서 열기', () => orca.plugin.request('bot.open', { bot: d.name }, MID))
}

/** SOUL.md 편집: 사무실 지침 구간은 읽기만 하고 그 앞뒤 글만 고침. 구간은 「사무실 지침」 드롭다운으로 바꿈 */
function soulEditor(e, touched) {
  const parts = splitSoul(e.soul)
  const area = (value, label, rows, put) =>
    el('textarea', { class: 'soul', rows, 'aria-label': label, spellcheck: 'false', onInput: (ev) => { touched(); put(ev.target.value); drawBar() } }, value)
  if (!parts.block) return [area(e.soul, 'SOUL.md', 16, (v) => (e.soul = v))]
  return [
    area(parts.before, 'SOUL.md 지침 구간 앞', 8, (v) => { const p = splitSoul(e.soul); e.soul = v + p.block + p.after }),
    el('div', { class: 'soul-block', 'aria-label': '사무실 지침 구간(읽기 전용)' }, el('p', { class: 'small muted' }, '사무실 지침 구간 · 읽기 전용. 위 「사무실 지침」 드롭다운으로만 바꿉니다.'), el('pre', {}, parts.block)),
    area(parts.after, 'SOUL.md 지침 구간 뒤', 6, (v) => { const p = splitSoul(e.soul); e.soul = p.before + p.block + v })
  ]
}

/** 밖에서 바뀌어 저장하지 못한 내 SOUL.md 글 */
function lostBox(e) {
  if (!e.lost) return null
  return el(
    'details',
    { class: 'box warn small', open: true },
    el('summary', {}, '저장하지 못한 내 SOUL.md 글'),
    el('pre', {}, e.lost),
    el(
      'div',
      { class: 'row' },
      button('내 글로 다시 쓰기', () => { const mine = splitSoul(e.lost); const now = splitSoul(e.soul); e.soul = mine.before + now.block + (now.block ? mine.after : ''); e.lost = undefined; state.saveResult = null; draw() }, { title: '사무실 지침 구간은 지금 파일의 것을 그대로 둡니다' }),
      button('버리기', () => { e.lost = undefined; draw() })
    )
  )
}

/** MEMORY.md: 줄마다 지우기·고치기(지우고 고친 글을 더할 줄 칸에 넣음), 더할 줄 칸. 저장 줄로 함께 저장 */
function memoryEditor(d, e, touched) {
  const lines = memoryLines(d.memory)
  const mark = (line, on) => { touched(); e.forget = toggle(e.forget, line, on); draw() }
  return el(
    'div',
    { class: 'memory' },
    lines.length === 0
      ? el('p', { class: 'small muted' }, '줄이 없습니다.')
      : el(
          'ul',
          { class: 'plain compact' },
          lines.map((line) => {
            const gone = e.forget.includes(line)
            return el(
              'li',
              { class: gone ? 'gone' : undefined },
              el('span', { class: 'small', style: gone ? 'text-decoration:line-through' : undefined }, line),
              el(
                'span',
                { class: 'row' },
                gone
                  ? button('되살리기', () => mark(line, false), { class: 'link' })
                  : [
                      button('고치기', () => { e.add = e.add.trim() ? `${e.add.replace(/\s+$/, '')}\n${line}` : line; mark(line, true) }, { class: 'link', title: '이 줄을 지우고 아래 칸에 넣습니다' }),
                      button('지우기', () => mark(line, true), { class: 'link' })
                    ]
              )
            )
          })
        ),
    el('textarea', { rows: 3, 'aria-label': 'MEMORY.md에 더할 줄', placeholder: '더할 줄(한 줄에 하나)', spellcheck: 'false', onInput: (ev) => { touched(); e.add = ev.target.value; drawBar() } }, e.add),
    el('p', { class: 'small muted' }, '줄 지우기는 Orca 명령(bot memory forget)으로 합니다. 「변경 저장」을 눌러야 적용되고, 되돌리기는 없습니다.')
  )
}

/** 봇 도구(봇 자신의 MCP 서버). 더하기·빼기는 누르면 바로 적용(저장 줄과 따로) */
function toolsPart(d) {
  if (!d.tools) return null
  const t = state.tool
  const refresh = async () => {
    const next = await orca.plugin.request('bot.read', { bot: d.name }, MID)
    // 저장 줄의 해시가 바뀌지 않게 도구 목록만 바꿈
    if (state.detail?.name === d.name) state.detail = { ...state.detail, tools: next.tools }
  }
  return info(
    '도구',
    d.tools.own.length === 0
      ? null
      : el(
          'ul',
          { class: 'plain compact' },
          d.tools.own.map((tool) =>
            el(
              'li',
              {},
              el('span', {}, tool.name, tool.detail ? el('span', { class: 'small muted' }, ` ${tool.detail}`) : null),
              state.toolConfirm === tool.name
                ? el('span', { class: 'row' }, button('정말 빼기', () => { state.toolConfirm = null; void act('도구 빼기', () => orca.plugin.request('bot.tools.rm', { bot: d.name, name: tool.name }, MID), refresh) }, { class: 'link' }), button('취소', () => { state.toolConfirm = null; draw() }, { class: 'link' }))
                : button('빼기', () => { state.toolConfirm = tool.name; draw() }, { class: 'link' })
            )
          )
        ),
    el('p', { class: 'small muted' }, `AI 설정에서 받은 도구 ${d.tools.inherited}개`),
    el(
      'div',
      { class: 'row' },
      el('input', { type: 'text', 'aria-label': '더할 도구 주소나 명령', placeholder: 'https://… 또는 명령', value: t.source, onInput: (ev) => { t.source = ev.target.value } }),
      el('input', { type: 'text', 'aria-label': '도구 이름(비우면 Orca가 정함)', placeholder: '이름(선택)', value: t.name, onInput: (ev) => { t.name = ev.target.value } }),
      button('더하기', () => { if (!t.source.trim()) return; const ask = { bot: d.name, source: t.source, name: t.name.trim() || null }; state.tool = { source: '', name: '' }; void act('도구 더하기', () => orca.plugin.request('bot.tools.add', ask, MID), refresh) })
    )
  )
}

/** 둘러보기 바꾸기. 지금 값을 읽는 공식 방법이 없어 고른 것만 바로 바꿈(저장 줄과 따로) */
function lookPart(d) {
  const l = state.look
  const pick = (key) => (v) => { l[key] = v; draw() }
  const ask = {
    bot: d.name,
    on: l.on === 'keep' ? null : l.on === 'on',
    every: l.every || null,
    weekdaysOnly: l.days === 'keep' ? null : l.days === 'weekdays',
    focus: l.focusMode === 'keep' ? null : l.focusMode === 'clear' ? '' : l.focus
  }
  const none = ask.on === null && ask.every === null && ask.weekdaysOnly === null && ask.focus === null
  return info(
    '둘러보기',
    el(
      'div',
      { class: 'row' },
      select([{ value: 'keep', label: '켬·끔 그대로' }, { value: 'on', label: '켬' }, { value: 'off', label: '끔' }], l.on, pick('on'), '둘러보기 켬·끔'),
      select([{ value: '', label: '주기 그대로' }, { value: 'every-4h', label: '4시간마다' }, { value: 'every-2h', label: '2시간마다' }, { value: 'twice-daily', label: '하루 두 번' }, { value: 'mornings', label: '아침마다' }], l.every, pick('every'), '둘러보기 주기'),
      select([{ value: 'keep', label: '요일 그대로' }, { value: 'weekdays', label: '평일만' }, { value: 'every', label: '매일' }], l.days, pick('days'), '둘러보기 요일'),
      select([{ value: 'keep', label: '볼 것 그대로' }, { value: 'set', label: '볼 것 바꾸기' }, { value: 'clear', label: '볼 것 지우기' }], l.focusMode, pick('focusMode'), '둘러보기 볼 것')
    ),
    l.focusMode === 'set' ? el('input', { type: 'text', 'aria-label': '볼 것', placeholder: '둘러볼 때 볼 것', value: l.focus, onInput: (ev) => { l.focus = ev.target.value } }) : null,
    el(
      'div',
      { class: 'row' },
      button('둘러보기 바꾸기', () => { state.look = { on: 'keep', every: '', days: 'keep', focusMode: 'keep', focus: '' }; void act('둘러보기', () => orca.plugin.request('bot.lookAround', ask, MID)) }, { disabled: none }),
      el('span', { class: 'small muted' }, '지금 값은 Orca의 봇 설정(일정)에서 확인하세요.')
    )
  )
}

function info(label, ...value) {
  return el('div', { class: 'info' }, el('span', { class: 'muted' }, label), el('div', {}, ...value))
}

function botView() {
  const d = state.detail
  if (!d) return el('div', {}, back(), el('p', { class: 'muted' }, '읽는 중'))
  const e = state.edit
  const efforts = effortChoices(state.models, d.agent, e.model, d.effort, d.model)
  const touched = () => {
    state.saveResult = null
    state.leaving = null
  }
  const pickModel = (v) => {
    touched()
    e.model = v
    const next = effortChoices(state.models, d.agent, v, d.effort, d.model)
    if (!next.some((c) => c.value === e.effort)) e.effort = next[0]?.value ?? ''
  }
  return el(
    'div',
    { class: 'has-bar' },
    back(),
    el(
      'div',
      { class: 'profile' },
      avatar(d.name, 'xl', d.id),
      el(
        'div',
        { style: 'flex:1;min-width:0' },
        el('div', { class: 'name' }, d.name),
        el('div', { class: 'row small' }, el('span', { class: 'badge' }, roleText(d.role)), el('span', { class: 'badge' }, d.agent), d.paused ? el('span', { class: 'badge warn' }, '일시 정지') : null)
      ),
      button('Orca에서 열기 ↗', () => openInOrca(d), { title: 'Orca에서 이 봇의 Home 대화를 엽니다. 봇 설정은 그 화면의 봇 메뉴에 있습니다' })
    ),
    el(
      'div',
      { class: 'dds' },
      dropdown('model', '모델', modelChoices(state.models, d.agent, d.model), e.model, pickModel),
      dropdown('effort', '추론 강도', efforts, e.effort, (v) => { touched(); e.effort = v }),
      dropdown('guide', '사무실 지침', guideChoices(d.guide), e.guide, (v) => { touched(); e.guide = v })
    ),
    d.modelRead ? null : el('p', { class: 'small warn' }, 'Orca 저장소를 읽지 못해 이 플러그인이 기록해 둔 값을 보입니다.'),
    state.draftNote ? el('p', { class: 'small muted' }, state.draftNote) : null,
    el('h3', { style: 'margin:14px 0 4px' }, 'SOUL.md'),
    lostBox(e),
    ...soulEditor(e, touched),
    el('h3', { style: 'margin:14px 0 4px' }, 'MEMORY.md'),
    memoryEditor(d, e, touched),
    el(
      'div',
      { class: 'infos' },
      // 알 수 없거나 비어 있는 칸은 자리 채움 글 없이 뺀다(0.8.2)
      d.purpose ? info('하는 일', d.purpose) : null,
      d.openItems === null ? null : info('진행 중 항목', `${d.openItems}개`),
      d.automations.length === 0
        ? null
        : info(
        '맡은 자동화',
        el(
              'ul',
              { class: 'plain compact' },
              d.automations.map((a) => el('li', {}, el('span', {}, `${a.name}${a.enabled ? '' : ' (꺼짐)'}`), el('span', { class: 'small muted' }, `${a.agent ?? d.agent} · ${a.model ?? '기본'} · ${a.schedule}`)))
            ),
        button('자동화 화면 ›', () => leave(() => go('autos')), { class: 'link' })
      ),
      d.skills.length ? info('skills', d.skills.join(', ')) : null,
      d.connectors.length ? info('연결된 서비스', d.connectors.join(', ')) : null,
      toolsPart(d),
      lookPart(d)
    ),
    saveBar()
  )
}

/** 봇 상세 화면 아래에 붙은 저장 줄. 바뀐 것이 있거나 저장 결과가 있을 때만 보임 */
function saveBar() {
  const d = state.detail
  const labels = changedLabels(d, state.edit)
  const r = state.saveResult
  if (labels.length === 0 && !r && !state.busy) return el('div', { id: 'savebar', hidden: true })
  if (state.leaving) {
    return el(
      'div',
      { id: 'savebar', class: 'savebar fail', role: 'alert' },
      el('p', { class: 'small' }, `저장하지 않은 변경(${labels.join(', ')})이 사라집니다.`),
      el(
        'div',
        { class: 'row' },
        button('저장 안 하고 나가기', () => { const go = state.leaving; state.leaving = null; state.edit = editOf(d); clearDraft(); go() }),
        button('머무르기', () => { state.leaving = null; draw() }, { class: 'primary' })
      )
    )
  }
  const text = state.busy ? '저장하는 중' : labels.length ? `${labels.join(', ')} 바뀜` : ''
  return el(
    'div',
    { id: 'savebar', class: `savebar${r ? (r.ok ? ' ok' : ' fail') : ''}`, role: 'status' },
    r ? el('div', { class: 'small' }, el('strong', {}, r.ok ? '저장했습니다' : '일부를 저장하지 못했습니다'), r.lines.map((l) => el('p', {}, l))) : null,
    el(
      'div',
      { class: 'row' },
      el('span', { class: 'small', style: 'flex:1' }, text),
      button('취소', () => { state.edit = editOf(d); state.saveResult = null; clearDraft(); draw() }, { disabled: labels.length === 0, title: '저장 전 값으로 돌립니다' }),
      button('변경 저장', saveBot, { class: 'primary', disabled: labels.length === 0 })
    ),
    r || labels.length === 0 ? null : el('p', { class: 'small muted' }, '바꾼 것만 적용하고 「변경 기록」에서 되돌릴 수 있습니다.')
  )
}

/** SOUL.md 입력 중에는 화면 전체를 다시 그리지 않고 저장 줄만 바꿈(초점 유지) */
function drawBar() {
  main.querySelector('#savebar')?.replaceWith(saveBar())
  keepDraft()
}

/** 저장 결과의 저장 뒤 상세를 바로 씀. 다시 읽지 않아 Orca 저장소가 늦게 따라와도 옛 값으로 돌아가지 않음 */
async function saveBot() {
  const d = state.detail
  const e = state.edit
  state.busy = true
  state.saveResult = null
  state.menu = null
  draw()
  try {
    const res = await orca.plugin.request('bot.save', saveRequest(d, e), LONG)
    const { ok, lines } = resultLines(res.outcomes)
    state.saveResult = { ok, lines }
    if (res.detail) {
      state.edit = afterSave(e, res)
      state.detail = res.detail
      if (state.org) state.org = { ...state.org, bots: patchBots(state.org.bots, res.detail) }
    }
  } catch (error) {
    state.saveResult = { ok: false, lines: [errorText(error)] }
  }
  state.busy = false
  draw()
}

function addView() {
  const org = state.org
  const f = state.form
  const pick = select(
    [{ value: '', label: '본뜰 봇 고르기' }, ...(org?.bots ?? []).map((b) => ({ value: b.name, label: b.name }))],
    f?.source ?? '',
    async (v) => {
      if (!v) return
      try {
        const next = await orca.plugin.request('bot.template', { source: v }, MID)
        state.formSkills = next.skills
        state.form = next
      } catch (error) {
        showResult('본뜨기', { name: v, ok: false, message: errorText(error) })
      }
      draw()
    },
    '본뜰 봇'
  )
  const parts = [back(), el('h2', {}, '봇 추가'), field('본뜰 봇', pick)]
  if (f) {
    parts.push(
      el('div', { class: 'profile' }, avatar(f.source, 'lg'), el('div', { class: 'muted small' }, `${f.source}의 설정으로 채웠습니다. 그림은 Orca에서 봇을 만들 때 고릅니다.`)),
      field('새 봇 이름', el('input', { value: f.name, placeholder: '예: 디자인팀장', onInput: (ev) => (f.name = ev.target.value) })),
      field('하는 일', el('textarea', { rows: 2, onInput: (ev) => (f.purpose = ev.target.value) }, f.purpose)),
      el(
        'div',
        { class: 'row' },
        field('모델', select(modelOptions(state.models, f.agent, '그 AI의 기본값'), f.model ?? KEEP, (v) => { f.model = orNull(v); f.effort = null; draw() }, '모델')),
        field('추론 강도', select(effortOptions(state.models, f.agent, f.model ?? KEEP, '그 AI의 기본값'), f.effort ?? KEEP, (v) => (f.effort = orNull(v)), '추론 강도'))
      ),
      field('사무실 지침', select(GUIDES, f.guide, (v) => (f.guide = v), '사무실 지침')),
      state.formSkills.length
        ? field(
            'skills',
            el(
              'div',
              {},
              state.formSkills.map((s) =>
                el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: f.skills.includes(s), onChange: (ev) => (f.skills = toggle(f.skills, s, ev.target.checked)) }), s)
              )
            )
          )
        : null,
      el('details', {}, el('summary', { class: 'small muted' }, 'SOUL.md 고치기'), el('textarea', { rows: 10, onInput: (ev) => (f.soul = ev.target.value) }, f.soul)),
      el('div', { class: 'box small' }, el('p', {}, `1. Orca 봇 목록에서 같은 이름의 봇을 ${f.agent}로 만듭니다(봇은 Orca에서만 만듦).`), el('p', {}, '2. 「설정 복사」로 SOUL.md·skills·모델을 씁니다.')),
      el('p', {}, button('설정 복사', () => (f.name.trim() ? act(`${f.name} 설정 복사`, () => orca.plugin.request('bot.copy', { ...f }, LONG)) : showResult('설정 복사', { name: '이름', ok: false, message: '새 봇 이름을 적어 주세요.' })), { class: 'primary' }))
    )
  }
  return el('div', {}, parts)
}

function autosView() {
  const org = state.org
  if (!org) return back()
  const a = state.auto
  const plan = state.changePlan
  const preview = async (ask) => {
    try {
      state.changePlan = await ask()
    } catch (error) {
      showResult('미리보기', { name: '자동화', ok: false, message: errorText(error) })
    }
    draw()
  }
  return el(
    'div',
    {},
    back(),
    el('h2', {}, '자동화 AI'),
    table(
      [
        { key: 'name', label: '이름' },
        { key: 'bot', label: '담당' },
        { key: 'agent', label: 'AI' },
        { key: 'enabled', label: '켜짐' }
      ],
      org.automations.map((x) => ({
        key: x.id,
        disabled: Boolean(x.locked),
        cells: { name: x.name, bot: x.bot ?? '', agent: [x.agent, x.model].filter(Boolean).join(' · '), enabled: x.enabled ? '켜짐' : '꺼짐' }
      })),
      { label: '자동화', empty: '자동화가 없습니다', select: { picked: state.autoSel, onChange: (k) => { state.autoSel = k; draw() } } }
    ),
    el(
      'div',
      { class: 'row' },
      field('AI', select([{ value: '', label: '고르기' }, ...AGENTS.map((v) => ({ value: v, label: v }))], a.agent, (v) => { a.agent = v; a.model = KEEP; a.effort = KEEP; draw() }, 'AI')),
      field('모델', select(modelOptions(state.models, a.agent, '기본값'), a.model, (v) => { a.model = v; a.effort = KEEP; draw() }, '모델')),
      field('추론 강도', select(effortOptions(state.models, a.agent, a.model, '기본값'), a.effort, (v) => (a.effort = v), '추론 강도'))
    ),
    el(
      'div',
      { class: 'row' },
      button('미리보기', () => preview(() => orca.plugin.request('automations.preview', { ids: state.autoSel, agent: a.agent, model: orNull(a.model), effort: orNull(a.effort) })), { disabled: state.autoSel.length === 0 || !a.agent })
    ),
    plan
      ? el(
          'div',
          { class: 'box' },
          el('strong', {}, plan.title),
          table(
            [
              { key: 'name', label: '대상' },
              { key: 'before', label: '전' },
              { key: 'after', label: '후' },
              { key: 'reason', label: '못 하는 까닭' }
            ],
            plan.rows.map((r) => ({ key: r.key, disabled: !r.ok, cells: { name: r.name, before: r.before, after: r.after, reason: r.ok ? '' : r.reason } }))
          ),
          el(
            'div',
            { class: 'row' },
            button(`${plan.rows.filter((r) => r.ok).length}개 적용`, () => act('자동화 AI 적용', () => orca.plugin.request('changes.apply', { planId: plan.id }, LONG), async () => { state.changePlan = null; state.autoSel = []; await loaders.org() }), { class: 'primary', disabled: !plan.rows.some((r) => r.ok) }),
            button('취소', () => { state.changePlan = null; draw() }, { class: 'link' })
          )
        )
      : null
  )
}

// ── 프로젝트 ─────────────────────────────────────────────

function projectsView() {
  const p = state.projects
  if (!p) return el('p', { class: 'muted' }, '읽는 중')
  const picked = state.picked
  const run = (action, title) =>
    act(title, () => orca.plugin.request('projects.act', { action, ids: picked }, LONG), async () => {
      state.picked = []
      state.confirmDelete = false
      await loaders.projects()
    })
  const none = picked.length === 0
  return el(
    'div',
    {},
    el(
      'div',
      { class: 'row' },
      button('숨김', () => run('hide', '숨김'), { disabled: none }),
      button('숨김 해제', () => run('unhide', '숨김 해제'), { disabled: none }),
      button('삭제', () => { state.confirmDelete = true; draw() }, { class: 'danger', disabled: none || !p.unregisterEnabled, title: 'Orca 등록만 풀고 폴더와 파일은 그대로 둡니다' })
    ),
    state.confirmDelete
      ? el(
          'div',
          { class: 'box warn' },
          el('strong', {}, `${picked.length}개를 Orca에서 삭제(등록 해제)`),
          el('p', { class: 'small' }, '폴더와 파일은 그대로 둡니다. 워크스페이스 이름·메모·연결은 사라지고, 기록에서 다시 등록할 수 있습니다.'),
          el('div', { class: 'row' }, button('삭제(파일은 그대로 둠)', () => run('unregister', '삭제(등록 해제)'), { class: 'danger' }), button('취소', () => { state.confirmDelete = false; draw() }, { class: 'link' }))
        )
      : null,
    p.rows.length === 0
      ? el('p', { class: 'muted' }, '등록된 프로젝트가 없습니다')
      : el(
          'ul',
          { class: 'plist', 'aria-label': '등록 프로젝트' },
          p.rows.map((r) => {
            const guard = projectGuard(r)
            return el(
              'li',
              {},
              el('input', {
                type: 'checkbox',
                'aria-label': `${r.name} 고르기`,
                checked: picked.includes(r.id),
                onChange: (ev) => { state.picked = toggle(picked, r.id, ev.target.checked); state.confirmDelete = false; draw() }
              }),
              el(
                'div',
                { class: 'pbody' },
                el('div', { class: 'pline' }, el('span', { class: 'pname' }, r.name), ...projectTags(r).map((t) => el('span', { class: `badge${t === '보호' || t === '삭제 불가' ? ' warn' : ''}`, title: guard || undefined }, t))),
                el('div', { class: 'pmeta small muted', title: `${r.path}${guard ? `\n${guard}` : ''}` }, projectMeta(r, Date.now()))
              )
            )
          })
        )
  )
}

// ── 워커 ─────────────────────────────────────────────────

function workersView() {
  const u = state.usage
  const rows = state.cleanup ?? []
  return el(
    'div',
    {},
    u
      ? el(
          'div',
          {},
          u.warnings.length ? el('div', { class: 'box warn' }, el('strong', {}, `경고 ${u.warnings.length}건`), el('p', { class: 'small' }, u.warnings.join(' · '))) : el('p', { class: 'muted' }, '기준을 넘은 사용량과 워커가 없습니다'),
          // 0.9.0 AI 이름 옆에 사용량을 읽은 계정. 좁으면 줄임표, 마우스를 올리면 전체
          (u.accounts ?? []).map((a) => el('div', { class: 'account-line' }, el('span', { class: 'agent' }, a.agent), el('span', { class: 'account', title: a.email }, a.email))),
          u.meters.map((m) => el('div', { class: `meter${m.warn ? ' warn' : ''}` }, el('span', {}, `${m.agent} ${m.window}`), el('span', {}, `${m.usedPercent}%`))),
          workerMeter(u.workers, u.workerLimit)
        )
      : el('p', { class: 'muted' }, '읽는 중'),
    el('div', { class: 'head', style: 'margin-top:16px' }, el('h2', {}, '끝난 워커 정리'), button(`고른 ${state.cleanupSel.length}개 정리`, () => act('워커 정리', () => orca.plugin.request('cleanup.apply', { ids: state.cleanupSel }, LONG), async () => { state.cleanupSel = []; await loaders.workers() }), { disabled: state.cleanupSel.length === 0 })),
    table(
      [
        { key: 'name', label: '워크스페이스' },
        { key: 'state', label: '상태' },
        { key: 'reason', label: '못 하는 까닭' }
      ],
      rows.map((r) => ({ key: r.id, disabled: !r.ok, cells: { name: r.name, state: [r.status, `터미널 ${r.unreleased.length}개`].filter(Boolean).join(' · '), reason: r.reason } })),
      { label: '끝난 워커가 있던 워크스페이스', empty: '정리할 워크스페이스가 없습니다', select: { picked: state.cleanupSel, onChange: (k) => { state.cleanupSel = k; draw() } } }
    ),
    el('p', { class: 'small muted' }, '워커 터미널을 놓아주고 상태를 completed로 바꿉니다. 파일은 지우지 않습니다.')
  )
}

// ── 기록·백업 ─────────────────────────────────────────────

function journalView() {
  const list = state.journal ?? []
  return el(
    'div',
    {},
    back('← 돌아가기'),
    el('h2', {}, '변경 기록'),
    // 제목 옆에 두면 좁은 폭에서 잘려 제목 아래 줄로 둠(0.8.7)
    el('p', { class: 'small muted' }, '사무실 관리 탭에서 바꾼 것을 최근 순으로 보입니다. 되돌리기는 바꾸기 전 값으로 돌립니다.'),
    list.length === 0
      ? el('p', { class: 'muted' }, state.journal ? '아직 바꾼 것이 없습니다' : '읽는 중')
      : el(
          'ul',
          { class: 'plain', 'aria-label': '변경 기록' },
          list.slice(0, 100).map((e) =>
            el(
              'li',
              {},
              el(
                'div',
                {},
                el('div', {}, `${JOURNAL_LABEL[e.action] ?? e.action} · ${e.target.name}${e.ok ? '' : ' (실패)'}`),
                el('div', { class: 'small muted' }, `${new Date(e.at).toLocaleString('ko-KR')} · ${e.source === 'auto' ? '자동' : e.source === 'undo' ? '되돌리기' : '패널'} · ${e.message}`)
              ),
              e.undoable ? button('되돌리기', () => act('되돌리기', () => orca.plugin.request('journal.undo', { id: e.id }, LONG), () => loaders.journal()), { class: 'nowrap' }) : e.undoneBy ? el('span', { class: 'badge' }, '되돌림') : null
            )
          )
        ),
    // 자료 폴더는 워커가 알려 줌(0.8.9에 ~/.orca/hossam-orcaboard로 옮김). 옛 폴더가 남았거나 옮기지 못했으면 알림 상자
    state.dataInfo?.warning ? el('div', { class: 'box warn small', role: 'status' }, state.dataInfo.warning) : null,
    el('p', { class: 'small muted' }, `기록은 ${state.dataInfo?.dir ?? '~/.orca/hossam-orcaboard'}/journal/에도 남습니다.`)
  )
}

/** 0.9.0 복구할 때 백업의 봇마다 처리 방법과 대상 봇 고르기. 「봇 선택 확인」을 눌러야 미리보기를 다시 만들고 적용할 수 있음 */
const BOT_MODES = [
  { value: 'append', label: '이어쓰기' },
  { value: 'overwrite', label: '덮어쓰기' },
  { value: 'new', label: '새 봇 만들기' },
  { value: 'skip', label: '복구하지 않음' }
]
function botChoicePart(rp) {
  const choices = state.botChoices ?? []
  const change = (source, patch) => {
    state.botChoices = choices.map((c) => (c.source === source ? { ...c, ...patch } : c))
    state.botsDirty = true
    draw()
  }
  const confirm = async () => {
    state.busy = true
    draw()
    try {
      state.restorePlan = await orca.plugin.request('backup.bots', { planId: rp.id, choices: state.botChoices }, LONG)
      state.restoreSel = state.restorePlan.items.filter((i) => i.selectable).map((i) => i.key)
      state.botsDirty = false
    } catch (error) {
      showResult('봇 선택 확인', { name: '복구', ok: false, message: errorText(error) })
    }
    state.busy = false
    draw()
  }
  return el(
    'div',
    { class: 'box bot-choices' },
    el('strong', {}, '봇마다 처리 방법'),
    el('p', { class: 'small muted' }, '이어쓰기: 이 컴퓨터 봇의 이름·설정·SOUL.md는 두고 없는 기억 줄과 파일만 더함. 덮어쓰기: 이름은 두고 설정·SOUL.md·기억을 백업 내용으로 바꿈. 새 봇 만들기: Orca에서 봇을 만든 뒤 덮어쓰기로 이어 줌. 추천은 이름이 같거나 말머리를 뺀 이름이 같은 봇입니다.'),
    rp.bots.map((b) => {
      const c = choices.find((x) => x.source === b.source) ?? { mode: 'skip', target: null, newName: null }
      const needsTarget = c.mode === 'append' || c.mode === 'overwrite'
      return el(
        'div',
        { class: 'bot-choice' },
        el('span', { class: 'source', title: `${b.source} (${b.agent})` }, `${b.source}`),
        select(BOT_MODES, c.mode, (v) => change(b.source, { mode: v, target: v === 'append' || v === 'overwrite' ? (c.target ?? b.recommended) : c.target }), `${b.source} 처리 방법`),
        needsTarget
          ? select(
              [{ value: '', label: '대상 봇 고르기' }, ...rp.targets.map((t) => ({ value: t, label: t === b.recommended ? `${t} (추천)` : t }))],
              c.target ?? '',
              (v) => change(b.source, { target: v || null }),
              `${b.source} 대상 봇`
            )
          : null,
        c.mode === 'new'
          ? el('input', { class: 'new-name', value: c.newName ?? '', placeholder: '새 봇 이름', 'aria-label': `${b.source} 새 봇 이름`, onInput: (ev) => { c.newName = ev.target.value; state.botChoices = choices.map((x) => (x.source === b.source ? { ...x, newName: ev.target.value } : x)); state.botsDirty = true } })
          : null
      )
    }),
    rp.choiceProblems.length ? el('div', { class: 'box warn small' }, rp.choiceProblems.join(' ')) : null,
    el(
      'div',
      { class: 'row' },
      button('봇 선택 확인', confirm, { class: rp.confirmed && !state.botsDirty ? undefined : 'primary' }),
      el('span', { class: 'small muted' }, rp.confirmed && !state.botsDirty ? '확인함. 아래 미리보기가 고른 대로입니다.' : '확인을 눌러야 아래 미리보기가 고른 대로 바뀌고 적용할 수 있습니다.')
    )
  )
}

function backupView() {
  const info = state.backup
  const intro = el('p', { class: 'lead' }, '이 컴퓨터의 봇·자동화·프로젝트·사무실 설정을 zip 파일 하나로 저장하고, 다른 컴퓨터에서 그 파일로 똑같이 맞춥니다.')
  if (!info) return el('div', {}, intro, el('p', { class: 'muted' }, '읽는 중'))
  const mode = state.backupMode
  const pickMode = (m) => { state.backupMode = mode === m ? null : m; state.browse = null; draw() }
  const plan = state.exportPlan
  const rp = state.restorePlan
  const focus = rp?.items.find((i) => i.key === state.focus)
  const run = async (ask, keyName) => {
    state.busy = true
    draw()
    try {
      state[keyName] = await ask()
      if (keyName === 'restorePlan') {
        state.restoreSel = state.restorePlan.items.filter((i) => i.selectable).map((i) => i.key)
        // 0.9.0 봇마다 처리 방법(추천으로 미리 채운 값). 바꾸면 「봇 선택 확인」을 다시 눌러야 적용할 수 있음
        state.botChoices = state.restorePlan.bots.map((b) => ({ source: b.source, mode: b.mode, target: b.target, newName: b.newName }))
        state.botsDirty = false
      }
    } catch (error) {
      showResult(keyName === 'exportPlan' ? '내보내기 미리보기' : '비교', { name: '백업', ok: false, message: errorText(error) })
    }
    state.busy = false
    draw()
  }
  return el(
    'div',
    {},
    intro,
    el(
      'div',
      { class: 'bigs' },
      el('button', { type: 'button', class: `big${mode === 'export' ? ' on' : ''}`, 'aria-expanded': String(mode === 'export'), onClick: () => pickMode('export') }, el('strong', {}, '내보내기'), el('span', { class: 'small muted' }, '이 컴퓨터 → zip 파일')),
      el('button', { type: 'button', class: `big${mode === 'import' ? ' on' : ''}`, 'aria-expanded': String(mode === 'import'), onClick: () => pickMode('import') }, el('strong', {}, '가져오기'), el('span', { class: 'small muted' }, 'zip 파일 → 이 컴퓨터'))
    ),
    info.error ? el('div', { class: 'box warn small' }, info.error) : null,
    mode === 'export' ? exportPart(info, plan, run) : null,
    mode === 'import' ? importPart(info, rp, focus, run) : null,
    mode === null ? el('p', { class: 'small muted' }, `자동 내보내기 ${info.autoHours > 0 ? `${info.autoHours}시간마다${info.lastAuto ? `(마지막 ${new Date(info.lastAuto).toLocaleString('ko-KR')})` : ''}` : '꺼짐'} · 찾은 백업 ${info.backups.length}개`) : null
  )
}

// 「찾아보기」: Orca 플러그인 API에 폴더 선택 창이 없어 탭 안에서 폴더를 따라 들어가며 고른다(워커가 목록을 읽음)

/** @param {'export'|'import'} target @param {string} start 경로 칸의 지금 값. 비면 홈 */
function openBrowse(target, start) {
  if (state.browse?.target === target) {
    state.browse = null
    return draw()
  }
  state.browse = { target, data: null }
  void browseTo(start)
}

async function browseTo(path) {
  const b = state.browse
  if (!b) return
  b.loading = true
  draw()
  try {
    const data = await orca.plugin.request('backup.browse', { path: path || null }, MID)
    // 읽는 사이 닫았거나 다른 칸의 찾아보기로 바꿨으면 버림
    if (state.browse !== b) return
    b.data = data
  } catch (error) {
    if (state.browse !== b) return
    b.data = { path, parent: null, home: '', roots: [], folders: [], zips: [], hidden: 0, error: errorText(error) }
  }
  b.loading = false
  draw()
}

/** @param {string} [file] 가져오기에서 누른 zip 파일 경로. 없으면 지금 폴더 */
function pickBrowsed(file) {
  const b = state.browse
  if (!b?.data || b.data.error) return
  if (b.target === 'export') state.dir = b.data.path
  else state.importPath = typeof file === 'string' ? file : b.data.path
  state.browse = null
  draw()
}

function browsePart() {
  const b = state.browse
  const d = b.data
  if (!d) return el('div', { class: 'box browse' }, el('p', { class: 'muted' }, '읽는 중'))
  const busy = Boolean(b.loading)
  return el(
    'div',
    { class: 'box browse', role: 'group', 'aria-label': '폴더 찾아보기' },
    el('p', { class: 'small muted' }, '지금 폴더'),
    el('p', { class: 'path' }, d.path),
    el(
      'div',
      { class: 'row' },
      button('상위 폴더로', () => browseTo(d.parent), { disabled: busy || !d.parent }),
      button('홈으로', () => browseTo(''), { disabled: busy }),
      // 윈도우에서 다른 드라이브로 옮길 때. 드라이브가 하나뿐이면 보이지 않음
      ...(d.roots.length > 1 ? d.roots.map((r) => button(r, () => browseTo(r), { class: 'link', disabled: busy })) : [])
    ),
    d.error ? el('div', { class: 'box warn small', role: 'alert' }, d.error) : null,
    d.error
      ? null
      : d.folders.length
        ? el('ul', { class: 'folders' }, d.folders.map((f) => el('li', {}, el('button', { type: 'button', class: 'folder', disabled: busy, onClick: () => browseTo(f.path) }, f.name))))
        : el('p', { class: 'small muted' }, '아래 폴더가 없습니다'),
    // 가져오기는 백업 zip 파일을 눌러 바로 고름(0.8.8). 옛 백업 폴더는 그 폴더에 들어가 「이 폴더 고르기」
    b.target === 'import' && !d.error && d.zips?.length
      ? el('div', {}, el('p', { class: 'small muted' }, 'zip 파일(눌러서 고르기)'), el('ul', { class: 'folders' }, d.zips.map((f) => el('li', {}, el('button', { type: 'button', class: 'folder zip', disabled: busy, onClick: () => pickBrowsed(f.path) }, f.name)))))
      : null,
    d.hidden > 0 ? el('p', { class: 'small muted' }, `숨김 폴더 ${d.hidden}개는 감췄습니다. 그 안을 고르려면 경로를 직접 적어 주세요.`) : null,
    el(
      'div',
      { class: 'row' },
      button('이 폴더 고르기', () => pickBrowsed(), { class: 'primary', disabled: busy || Boolean(d.error) }),
      button('취소', () => { state.browse = null; draw() }, { class: 'link' })
    )
  )
}

function exportPart(info, plan, run) {
  return el(
    'div',
    { class: 'box' },
    // 경로 칸은 한 줄을 다 쓰고 단추는 아래 줄에 둠. 좁은 패널에서도 긴 경로 끝(백업 폴더 이름)이 보이게(0.8.7)
    el('input', { class: 'path-input', value: state.dir || info.dir, placeholder: '백업 폴더(Dropbox 안 권장)', 'aria-label': '백업 폴더', onInput: (ev) => (state.dir = ev.target.value) }),
    el(
      'div',
      { class: 'row' },
      button('찾아보기', () => openBrowse('export', state.dir || info.dir)),
      button('미리보기', () => run(() => orca.plugin.request('backup.previewExport', { dir: state.dir || info.dir }, LONG), 'exportPlan'))
    ),
    state.browse?.target === 'export' ? browsePart() : null,
    plan
      ? el(
          'div',
          { class: 'box' },
          el('strong', {}, plan.folder),
          el('p', { class: 'small' }, exportSummary(plan)),
          el('p', { class: `small${plan.removed > 0 ? ' warn' : ''}` }, `비밀값처럼 보여 뺀 줄 ${plan.removed}개`),
          el('div', { class: 'row' }, button('내보내기', () => act('내보내기', () => orca.plugin.request('backup.export', { planId: plan.id }, LONG), async () => { state.exportPlan = null; await loaders.backup() }), { class: 'primary' }), button('취소', () => { state.exportPlan = null; draw() }, { class: 'link' }))
        )
      : null,
    el('p', { class: 'small muted' }, '이 폴더 안에 zip 파일 하나를 새로 만듭니다. 토큰·비밀번호·대화 기록은 담지 않습니다. 미리보기로 담길 것을 먼저 봅니다.')
  )
}

function importPart(info, rp, focus, run) {
  return el(
    'div',
    { class: 'box' },
    info.backups.length
      ? el(
          'div',
          { class: 'row pick-row' },
          select([{ value: '', label: '백업 고르기' }, ...info.backups.map((b) => ({ value: b.path, label: `${b.computer} · ${b.createdAt ? new Date(b.createdAt).toLocaleString('ko-KR') : b.name}` }))], state.importPath, (v) => { state.importPath = v; draw() }, '백업')
        )
      : null,
    el('input', { class: 'path-input', value: state.importPath, placeholder: '또는 백업 zip 파일 경로(옛 백업 폴더도 됨)', 'aria-label': '백업 zip 파일 경로', onInput: (ev) => (state.importPath = ev.target.value) }),
    el(
      'div',
      { class: 'row' },
      button('찾아보기', () => openBrowse('import', state.importPath || info.dir)),
      button('비교', () => run(() => orca.plugin.request('backup.inspect', { path: state.importPath }, LONG), 'restorePlan'))
    ),
    state.browse?.target === 'import' ? browsePart() : null,
    rp
      ? el(
          'div',
          {},
          rp.problems.length ? el('div', { class: 'box warn small' }, `해시 검사 실패라 적용하지 않습니다: ${rp.problems.join(', ')}`) : null,
          rp.versions.length ? el('div', { class: 'box warn small' }, rp.versions.join(' · ')) : null,
          el('p', { class: 'small muted' }, `${rp.computer}에서 만든 백업 · 뺀 비밀값 줄 ${rp.removed}개 · 줄을 누르면 자세히`),
          rp.bots.length ? botChoicePart(rp) : null,
          table(
            [
              { key: 'what', label: '항목' },
              { key: 'status', label: '판정' }
            ],
            rp.items.map((i) => ({ key: i.key, disabled: !i.selectable, cells: { what: `${i.group} · ${i.name}${i.what !== i.name ? ` · ${i.what}` : ''}`, status: STATUS_LABEL[i.status] } })),
            { label: '비교', select: { picked: state.restoreSel, onChange: (k) => { state.restoreSel = k; draw() } }, onRow: (k) => { state.focus = k; draw() } }
          ),
          focus
            ? el('div', { class: 'box small' }, el('p', {}, `전: ${focus.before || '-'} → 후: ${focus.after || '-'}`), focus.note ? el('p', { class: 'muted' }, focus.note) : null, focus.diff.length ? el('pre', {}, focus.diff.map((d) => `${d.op} ${d.text}`).join('\n')) : null)
            : null,
          el(
            'div',
            { class: 'row' },
            button(`고른 ${state.restoreSel.length}개 적용`, () => act('복원', () => orca.plugin.request('backup.apply', { planId: rp.id, keys: state.restoreSel }, LONG), async () => { state.restorePlan = null; await loaders.backup() }), {
              class: 'primary',
              disabled: state.restoreSel.length === 0 || rp.problems.length > 0 || (rp.bots.length > 0 && (!rp.confirmed || state.botsDirty)),
              title: rp.bots.length > 0 && (!rp.confirmed || state.botsDirty) ? '봇마다 처리 방법을 고르고 「봇 선택 확인」을 먼저 눌러 주세요' : undefined
            }),
            button('닫기', () => { state.restorePlan = null; draw() }, { class: 'link' })
          ),
          el('p', { class: 'small muted' }, '적용 직전 상태를 복구 지점으로 남기고 기록에서 되돌립니다. 새 자동화는 꺼진 채로 만듭니다.')
        )
      : null
  )
}

// ── 전체 ─────────────────────────────────────────────────

function openJournal() {
  state.view = 'journal'
  state.menu = null
  result.hidden = true
  draw()
  void loaders.journal()
}

// ── 동기화(0.9.0) ─────────────────────────────────────────

const SYNC_KINDS = [
  { value: 'dropbox', label: 'Dropbox' },
  { value: 'gdrive-folder', label: 'Google Drive(데스크톱 앱 폴더)' },
  { value: 'gdrive', label: 'Google Drive(Orca 연결)' },
  { value: 'github', label: 'GitHub 비공개 저장소' },
  { value: 'folder', label: '그 밖의 폴더' }
]
const SYNC_STATUS = { ok: '맞춤', offline: '연결 안 됨(다음에 다시)', refused: '쓸 수 없음', error: '실패', never: '아직 안 함' }
const REVIEW_CHOICES = [
  { value: 'merge', label: '합치기(양쪽 줄 모두)' },
  { value: 'mine', label: '이 컴퓨터 것' },
  { value: 'theirs', label: '저쪽 것' }
]

/** 저장 위치 입력 초안. 고른 값이 없으면 지금 설정이나 추천에서 채움 */
function syncDraft(v) {
  if (state.syncDraft) return state.syncDraft
  const kind = v.location?.kind ?? 'dropbox'
  const suggested = v.suggestions.find((x) => x.kind === kind)?.path ?? ''
  state.syncDraft = { kind, path: v.location?.path ?? suggested, repo: v.location?.repo ?? '' }
  return state.syncDraft
}

async function syncAct(title, ask) {
  state.busy = true
  result.hidden = true
  draw()
  try {
    state.sync = await ask()
    const r = state.sync?.last
    if (r && r.status !== 'never') showResult(title, { name: title, ok: r.status === 'ok' && r.failed.length === 0, message: syncSummary(state.sync) })
  } catch (error) {
    showResult(title, { name: title, ok: false, message: errorText(error) })
  }
  state.busy = false
  draw()
}

function syncSummary(v) {
  const r = v.last
  const parts = [`${SYNC_STATUS[r.status] ?? r.status}${r.message ? `: ${r.message}` : ''}`]
  if (r.applied.length) parts.push(`받아서 바꾼 파일 ${r.applied.length}개`)
  if (r.published) parts.push('이 컴퓨터 것을 올림')
  if (v.conflicts.length) parts.push(`충돌 ${v.conflicts.length}건`)
  if (v.reviews.length) parts.push(`처음 맞추기 확인 ${v.reviews.length}건`)
  return parts.join(' · ')
}

function diffPre(diff) {
  return diff.length ? el('pre', {}, diff.map((d) => `${d.op} ${d.text}`).join('\n')) : null
}

function syncView() {
  const v = state.sync
  const intro = el('p', { class: 'lead' }, '여러 컴퓨터의 봇 지침(SOUL.md·사무실 지침)·기억(MEMORY.md·memory/)·스킬(skills/)을 같게 맞춥니다. 저장 위치를 고르기 전에는 아무것도 하지 않습니다.')
  if (v === undefined) return el('div', {}, intro, el('p', { class: 'muted' }, '읽는 중'))
  if (v === null) return el('div', {}, intro, el('p', { class: 'muted' }, '이 실행에서는 동기화를 쓸 수 없습니다.'))
  const d = syncDraft(v)
  const note = v.suggestions.find((x) => x.kind === d.kind)?.note ?? ''
  const needsPath = d.kind === 'dropbox' || d.kind === 'gdrive-folder' || d.kind === 'folder'
  const place = el(
    'section',
    { class: 'box' },
    el('h3', {}, '저장 위치'),
    v.location ? el('p', { class: 'small' }, `지금: ${v.label}${v.location.path ? ` · ${v.location.path}` : ''}${v.location.repo ? ` · ${v.location.repo}` : ''}`) : el('p', { class: 'small muted' }, '아직 고르지 않았습니다. 고르기 전에는 동기화하지 않습니다.'),
    field('종류', select(SYNC_KINDS, d.kind, (value) => { const s = v.suggestions.find((x) => x.kind === value); state.syncDraft = { ...d, kind: value, path: s?.path ?? (value === v.location?.kind ? (v.location?.path ?? '') : '') }; draw() }, '저장 위치 종류')),
    needsPath ? field('폴더', el('input', { type: 'text', class: 'wide', value: d.path, placeholder: '예: ~/Dropbox', onInput: (e) => (d.path = e.target.value) })) : null,
    d.kind === 'github' ? field('저장소', el('input', { type: 'text', value: d.repo, placeholder: 'owner/name(비공개만)', onInput: (e) => (d.repo = e.target.value) })) : null,
    note ? el('p', { class: 'small muted' }, note) : null,
    needsPath ? el('p', { class: 'small muted' }, '고른 폴더 안에 orcaboard-sync 폴더를 만들어 씁니다. 모든 컴퓨터가 같은 곳을 골라야 합니다.') : null,
    el(
      'div',
      { class: 'row' },
      button('저장', () => void syncAct('저장 위치', () => orca.plugin.request('sync.setLocation', { location: { kind: d.kind, path: needsPath ? d.path : null, repo: d.kind === 'github' ? d.repo : null } }, MID))),
      v.location ? button('끄기', () => { state.syncDraft = null; void syncAct('동기화 끄기', () => orca.plugin.request('sync.setLocation', { location: null }, MID)) }, { class: 'link' }) : null
    )
  )
  const cats = [
    ['guides', '지침', 'SOUL.md·사무실 지침(guides.json)'],
    ['memory', '기억', 'MEMORY.md·memory/'],
    ['skills', '스킬', 'skills/']
  ]
  const what = el(
    'section',
    { class: 'box' },
    el('h3', {}, '맞출 것'),
    el(
      'div',
      { class: 'row' },
      cats.map(([key, label, hint]) =>
        el(
          'label',
          { class: 'check-line', title: hint },
          el('input', { type: 'checkbox', checked: v.categories[key], disabled: state.busy, onChange: (e) => void syncAct('맞출 것', () => orca.plugin.request('sync.setCategories', { categories: { ...v.categories, [key]: e.target.checked } }, MID)) }),
          ` ${label}`
        )
      )
    ),
    el('p', { class: 'small muted' }, '봇 이름·모델·강도, 프로젝트, 자동화, 계정, AGENTS.md·CLAUDE.md·bot.json, 대화 기록은 맞추지 않습니다. 봇을 만들거나 지우지 않습니다.')
  )
  const r = v.last
  const status = el(
    'section',
    { class: 'box' },
    el('h3', {}, '상태'),
    el('p', { class: 'small' }, `이 컴퓨터: ${v.computer.name} · 마지막: ${r.at ? new Date(r.at).toLocaleString('ko-KR') : '-'} · ${SYNC_STATUS[r.status] ?? r.status}${v.running ? ' · 동기화 중' : ''}`),
    r.message ? el('p', { class: `small${r.status === 'offline' ? ' muted' : ' warn'}` }, r.message) : null,
    el('p', { class: 'small' }, `연결된 컴퓨터: ${v.computers.length ? v.computers.map((c) => `${c.name}(v${c.plugin}, ${new Date(c.at).toLocaleString('ko-KR')})`).join(', ') : '없음'}`),
    v.partial.length ? el('p', { class: 'small warn' }, `덜 받은 컴퓨터(다음에 다시): ${v.partial.join(', ')}`) : null,
    v.secrets ? el('p', { class: 'small muted' }, `비밀값처럼 보이는 줄 ${v.secrets}개는 올리지 않고 이 컴퓨터에만 둡니다.`) : null,
    [...v.problems, ...v.oneSided, ...v.notes].map((t) => el('p', { class: 'small muted' }, t)),
    v.held.length
      ? el('div', { class: 'box warn small' }, v.held.map((t) => el('p', {}, t)), button('확인하고 빼기', () => void syncAct('지금 동기화', () => orca.plugin.request('sync.now', { massOk: true }, LONG))))
      : null,
    el('div', { class: 'row' }, button('지금 동기화', () => void syncAct('지금 동기화', () => orca.plugin.request('sync.now', {}, LONG)), { disabled: !v.location || v.running }))
  )
  // 처음 맞추기: 다른 줄마다 「이 컴퓨터만」을 고르고, 파일마다 합치기·이쪽·저쪽을 고른 뒤 확인
  const reviews = v.reviews.map((rv) => {
    const pick = (state.syncReview[rv.remoteId] ??= { choices: {}, localOnly: {} })
    return el(
      'section',
      { class: 'box warn' },
      el('h3', {}, `처음 맞추기: ${rv.remoteName}`),
      el('p', { class: 'small' }, rv.items.length ? '차이를 보고 파일마다 고른 뒤 「확인하고 맞추기」를 누르세요. 이 컴퓨터에만 둘 줄은 「이 컴퓨터만」에 표시하세요. 표시는 동기화 설정에만 남고 봇이 읽는 글은 바꾸지 않습니다.' : '차이가 없습니다. 확인하면 이 컴퓨터와 맞추기 시작합니다.'),
      rv.items.map((it) =>
        el(
          'div',
          { class: 'sync-item' },
          el('strong', {}, `${it.botName} · ${it.rel}`),
          it.mineMissing ? el('span', { class: 'small muted' }, ' (이 컴퓨터에 없음)') : it.theirsMissing ? el('span', { class: 'small muted' }, ' (저쪽에 없음)') : null,
          field('처리', select(REVIEW_CHOICES, pick.choices[it.key] ?? 'merge', (value) => { pick.choices[it.key] = value; draw() }, `${it.botName} ${it.rel} 처리`)),
          it.binary ? el('p', { class: 'small muted' }, '글이 아닌 파일이라 차이를 보이지 않습니다.') : diffPre(it.diff),
          it.onlyMine.length
            ? el(
                'div',
                { class: 'small' },
                el('p', { class: 'muted' }, '이 컴퓨터에만 있는 줄'),
                it.onlyMine.map((line) =>
                  el(
                    'label',
                    { class: 'check-line' },
                    el('input', { type: 'checkbox', checked: (pick.localOnly[it.key] ?? []).includes(line), onChange: (e) => { pick.localOnly[it.key] = toggle(pick.localOnly[it.key] ?? [], line, e.target.checked); draw() } }),
                    ` 이 컴퓨터만: ${line}`
                  )
                )
              )
            : null
        )
      ),
      button('확인하고 맞추기', () => void syncAct(`처음 맞추기: ${rv.remoteName}`, async () => { const out = await orca.plugin.request('sync.review', { remoteId: rv.remoteId, choices: pick.choices, localOnly: pick.localOnly }, LONG); delete state.syncReview[rv.remoteId]; return out }))
    )
  })
  const conflicts = v.conflicts.length
    ? el(
        'section',
        { class: 'box warn' },
        el('h3', {}, `충돌 ${v.conflicts.length}건`),
        el('p', { class: 'small' }, '양쪽이 같은 곳을 다르게 고쳤습니다. 고르기 전까지 양쪽 모두 그대로 둡니다. 직접 고친 뒤 「이 컴퓨터 것 유지」를 눌러도 됩니다.'),
        v.conflicts.map((c) =>
          el(
            'div',
            { class: 'sync-item' },
            el('strong', {}, `${c.botName} · ${c.rel} · ${c.remoteName}`),
            el('p', { class: 'small muted' }, '- 이 컴퓨터 / + 저쪽'),
            c.binary ? el('p', { class: 'small muted' }, '글이 아닌 파일입니다.') : diffPre(c.diff),
            el(
              'div',
              { class: 'row' },
              button('이 컴퓨터 것 유지', () => void syncAct('충돌 고르기', () => orca.plugin.request('sync.resolve', { key: c.key, remoteId: c.remoteId, choice: 'mine' }, LONG))),
              button('저쪽 것 가져오기', () => void syncAct('충돌 고르기', () => orca.plugin.request('sync.resolve', { key: c.key, remoteId: c.remoteId, choice: 'theirs' }, LONG)))
            )
          )
        )
      )
    : null
  // 봇 짝: 말머리를 뺀 이름으로 저절로 맞추고, 바꾸면 봇 id로 기억함(이름이 바뀌어도 이어짐)
  const pairs = el(
    'section',
    { class: 'box' },
    el('h3', {}, '봇 짝'),
    el('p', { class: 'small muted' }, '다른 컴퓨터의 같은 봇과 짝을 짓습니다. 저절로는 맨 앞 말머리 [...]를 뺀 이름으로 맞춥니다.'),
    table(
      [{ key: 'name', label: '이 컴퓨터 봇' }, { key: 'pair', label: '짝 이름' }],
      v.bots.map((b) => ({
        key: b.id,
        cells: {
          name: b.name,
          pair: select(
            [{ value: '__auto', label: `저절로${!b.chosen && b.pair ? `(${b.pair})` : ''}` }, ...v.pairOptions.map((p) => ({ value: p, label: p })), { value: '__none', label: '동기화하지 않음' }],
            !b.chosen ? '__auto' : b.pair === null ? '__none' : b.pair,
            (value) => void syncAct('봇 짝', () => orca.plugin.request('sync.setPair', { botId: b.id, pair: value === '__none' || value === '__auto' ? null : value, auto: value === '__auto' }, MID)),
            `${b.name} 짝`
          )
        }
      })),
      { label: '봇 짝', empty: '이 컴퓨터에 봇이 없습니다' }
    )
  )
  const only = v.localOnly.length
    ? el(
        'section',
        { class: 'box' },
        el('h3', {}, '이 컴퓨터만 쓰는 줄'),
        v.localOnly.map((o) =>
          el(
            'div',
            { class: 'sync-item small' },
            el('strong', {}, o.key.replace(/^bot:/, '').replace('\u001f', ' · ').replace(/^office:/, '사무실 · ')),
            o.lines.map((line) => el('div', { class: 'row' }, el('code', {}, line), button('빼기', () => void syncAct('이 컴퓨터만', () => orca.plugin.request('sync.setLocalOnly', { key: o.key, lines: o.lines.filter((l) => l !== line) }, MID)), { class: 'link' })))
          )
        )
      )
    : null
  return el('div', {}, intro, reviews, conflicts, status, place, what, pairs, only)
}

function draw() {
  tabs.replaceChildren(
    ...ALL_TABS.map((t) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(state.tab === t.id && state.view !== 'journal'), onClick: () => leave(() => openTab(t.id)) }, t.label)),
    el('button', { type: 'button', class: 'journal-link', 'aria-pressed': String(state.view === 'journal'), onClick: () => leave(openJournal), title: '사무실 관리 탭에서 바꾼 것 목록과 되돌리기' }, '변경 기록')
  )
  const onBoard = state.tab === 'board' && state.view !== 'journal'
  boardRoot.hidden = !onBoard
  officeRoot.hidden = onBoard
  if (onBoard) return main.replaceChildren()
  let body
  if (state.tab === 'org') body = state.view === 'bot' ? botView() : state.view === 'add' ? addView() : state.view === 'autos' ? autosView() : orgList()
  else if (state.tab === 'projects') body = projectsView()
  else if (state.tab === 'workers') body = workersView()
  else if (state.tab === 'sync') body = syncView()
  else body = backupView()
  if (state.view === 'journal') body = journalView()
  main.replaceChildren(state.error ? el('div', { class: 'box warn small', role: 'alert' }, state.error) : '', body)
  keepDraft()
}

// 다른 곳에서 바뀌면 지금 보는 목록을 다시 읽음(설정·양식 화면은 입력 중이라 건드리지 않음)
orca.plugin.on('office.changed', () => {
  if (state.view === 'journal' || (state.view === 'list' && state.tab !== 'board')) void reload()
})
// 「작업 현황 열기」·상태 표시줄 「사무실」로 패널을 열면 그 탭으로 옮김
orca.plugin.on('panel.tab', ({ tab }) => {
  if (ALL_TABS.some((t) => t.id === tab) && (tab !== state.tab || state.view === 'journal')) leave(() => openTab(tab))
})
// 드롭다운 밖을 누르면 닫음
document.addEventListener('click', () => {
  if (state.menu) {
    state.menu = null
    draw()
  }
})
orca.on('theme', (theme) => document.documentElement.classList.toggle('dark', theme?.colorScheme === 'dark'))

draw()
orca.storage
  .get('tab')
  .then((saved) => {
    if (typeof saved === 'string' && ALL_TABS.some((t) => t.id === saved) && saved !== state.tab) state.tab = saved
  })
  .catch(() => undefined)
  .finally(async () => {
    // 조직 탭 정렬 기준(0.9.2). 처음 그리기 전에 읽어 순서가 한 번 바뀌어 보이지 않게
    state.orgSort = orgSortOf(await orca.storage.get('orgSort').catch(() => null))
    draw()
    void loaders[state.tab]()
    // 저장하지 않은 봇 상세 편집이 있으면 그 봇을 다시 엶
    const draft = await orca.storage.get('draft').catch(() => null)
    if (state.tab === 'org' && state.view === 'list' && draft && typeof draft.bot === 'string') void openBot(draft.bot)
  })
