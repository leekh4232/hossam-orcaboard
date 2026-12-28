// 사무실 관리 탭(옛 Hossam Office Manager 0.6.0). 탭 줄: 작업 현황 / 조직 / 프로젝트 / 워커 / 백업·복원. 한 화면에 한 가지 일.
// 탭 줄은 이 파일이 그린다. 「작업 현황」 탭은 ../panel.js가 그리는 #board-root를 보이기만 한다.
// 자료는 모두 워커에 물어서 받는다.
// 화면은 상태가 바뀔 때 #main을 통째로 다시 그린다. 글 입력은 상태만 바꾸고 다시 그리지 않아 초점을 잃지 않는다.
import {
  workerCount,
  afterSave,
  changedLabels,
  draftOf,
  editOf,
  memoryLines,
  restoreDraft,
  botLoads,
  botWork,
  BOT_LOADS,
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
  keepEol,
  modelChoices,
  projectMeta,
  projectTags,
  saveRequest,
  exportSummary,
  GUIDES,
  initial,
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
import { avatarStore, AVATAR_EVERY_MS, mailMark, reportText } from '../format.js'
import { errorText, failText, holdFocus, isTyping, moveIn, settled, WRITE } from '../screen.js'
import { locale, say, tr } from '../i18n.js'

/** 일하는 워커 계기판. 기준이 0이면 수만 보이고 넘침 표시를 하지 않는다 @param {number} workers @param {number} limit */
function workerMeter(workers, limit) {
  const { text, warn } = workerCount(workers, limit)
  return el('div', { class: `meter${warn ? ' warn' : ''}` }, el('span', {}, tr`일하는 워커`), el('span', {}, text))
}

/** 자동화에 고를 수 있는 AI(automations edit --agent). 모델 목록을 읽은 AI를 알파벳 순으로 두고, 어느 것도 먼저 고르지 않는다 */
const agentsOf = (models) => [...new Set(['claude', 'codex', ...Object.keys(models?.agents ?? {})])].sort()

const NAMES = { org: tr`조직`, models: tr`모델 목록`, projects: say('프로젝트', '탭'), usage: tr`사용량`, cleanup: tr`워커 정리 목록`, backup: tr`백업` }
const LONG = { timeoutMs: 120_000 }
const MID = { timeoutMs: 60_000 }

/** 첫 탭은 작업 현황, 둘째 탭은 AI 사용량(0.9.15). 둘 다 ../panel.js가 그린다 */
const ALL_TABS = [{ id: 'board', label: tr`작업 현황` }, { id: 'usage', label: tr`AI 사용량` }, ...TABS]
/** ../panel.js가 그리는 탭과 그 화면 */
const PANEL_ROOTS = { board: 'board-root', usage: 'usage-root' }

const state = {
  tab: 'board',
  /** 탭 안의 화면: org(list|bot|remote|add|autos) */
  view: 'list',
  busy: false,
  /** 읽기·열기에 실패한 까닭. 열쇠는 자료 이름이고, 다시 읽히면 그것만 지운다 @type {Record<string, string>} */
  errors: {},
  org: null,
  models: null,
  projects: null,
  usage: null,
  cleanup: null,
  backup: null,
  detail: null,
  /** 봇 상세로 연 봇의 이름 */
  bot: '',
  /** 0.9.28 다른 컴퓨터 봇 화면 { bot, file, text, confirm, busy, result, role, plan }. role·plan은 0.9.40 역할 바꾸기에서 고른 값과 미리보기 */
  remote: null,
  /** 0.9.53 업무 보고 요청을 보내는 중인 봇의 id */
  reporting: '',
  /** 「지침 다시 적용」 확인 창 { bot, plan }. bot이 null이면 모든 봇(조직 탭 머리), 이름이면 그 봇 상세, `remote:<봇 id>`면 다른 컴퓨터 봇 화면 */
  reapply: null,
  /** 0.9.36 다른 컴퓨터에 보낸 「지침 다시 적용」 요청과 결과(guide.reapply.remote) */
  remoteAsks: [],
  /** 0.9.40 이 컴퓨터가 다른 컴퓨터에 보낸 조직 설정 요청과 결과(org.remote.asks). 총괄 팀장 봇이 명령으로 보낸 것도 들어감 */
  orgAsks: [],
  /** 0.9.37 지침이 바뀌어 스스로 다시 적용한 최근 결과(guide.reapply.auto). 없으면 null */
  autoReapply: null,
  /** 조직 탭 봇 카드의 정렬 기준(0.9.2). 플러그인 저장소 orgSort에 둠 */
  orgSort: 'name-asc',
  /** 작업 상태순 정렬에 쓰는 작업 현황 자료와 받은 시각. 작업 현황 탭이 읽은 것을 함께 쓴다 */
  board: null,
  boardAt: 0,
  edit: { model: '', effort: '', guide: 'none', soul: '', forget: [], add: '' },
  /** 저장하지 않은 편집을 되살렸거나 버린 까닭(봇 상세 위에 한 줄) */
  draftNote: '',
  /** 봇 상세: 더할 도구 칸, 빼기 확인 중인 도구 */
  tool: { source: '', name: '' },
  toolConfirm: null,
  /** 봇 상세 저장 줄의 마지막 결과 { ok, lines }. 값을 다시 바꾸면 지움 */
  saveResult: null,
  /** 저장하지 않고 나가려 할 때 미뤄 둔 이동(저장 줄에 경고) */
  leaving: null,
  /** 펼친 드롭다운(model|effort|guide) */
  menu: null,
  /** 백업·복원 화면에서 펼친 쪽(export|import) */
  backupMode: null,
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

const button = (label, onClick, extra = {}) => el('button', { type: 'button', onClick, disabled: state.busy || extra.disabled, class: extra.class, id: extra.id, title: extra.title }, label)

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

/** 0.9.36 다른 컴퓨터에 보낸 지침·조직 설정 요청의 결과를 묻는다. 결과를 기다리는 것이 있으면 worker가 그 컴퓨터의 기록을 다시 읽음 */
async function loadRemoteAsks() {
  try {
    const [remoteAsks, orgAsks] = await Promise.all([orca.plugin.request('guide.reapply.remote', null, MID), orca.plugin.request('org.remote.asks', null, MID)])
    const changed = JSON.stringify([remoteAsks, orgAsks]) !== JSON.stringify([state.remoteAsks, state.orgAsks])
    Object.assign(state, { remoteAsks, orgAsks })
    if (changed && state.tab === 'org' && state.view === 'list') draw()
  } catch {}
}

/** 0.9.37 최근 자동 다시 적용 결과. 곁들이는 자료라 읽지 못해도 오류를 띄우지 않음 */
async function loadAutoReapply() {
  try {
    state.autoReapply = await orca.plugin.request('guide.reapply.auto')
  } catch {}
}

// 0.9.36 결과를 기다리는 요청이 있으면 조직 탭 목록을 보는 동안 10초마다 묻는다
setInterval(() => {
  if (state.tab === 'org' && state.view === 'list' && !document.hidden && [...state.remoteAsks, ...state.orgAsks].some((a) => a.state === 'sent')) void loadRemoteAsks()
}, 10_000)

// 조직 탭 목록을 보는 동안 30초마다. 다른 탭·화면이거나 패널이 가려졌으면 묻지 않는다
setInterval(() => {
  if (state.tab === 'org' && state.view === 'list' && state.org && !document.hidden) {
    void loadAvatars(state.org.bots)
    void loadBoard()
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
              'aria-label': tr`${r.cells[columns[0].key]} 고르기`,
              checked: opts.select.picked.includes(r.key),
              disabled: r.disabled,
              onClick: (e) => e.stopPropagation(),
              onChange: (e) => opts.select.onChange(toggle(opts.select.picked, r.key, e.target.checked))
            })
          )
        : null,
      // 줄을 누르면 자세히 보이는 표는 첫 칸을 단추로 두어 키보드로도 연다(누름은 줄로 올라감)
      columns.map((c, at) => el('td', {}, opts.onRow && at === 0 ? el('button', { type: 'button', class: 'link row-open' }, r.cells[c.key] ?? '') : (r.cells[c.key] ?? '')))
    )
  )
  if (rows.length === 0) return el('p', { class: 'muted' }, opts.empty ?? tr`없습니다`)
  return el('table', { 'aria-label': opts.label }, el('thead', {}, head), el('tbody', {}, body))
}

// ── 결과와 오류 ───────────────────────────────────────────

function showResult(title, list) {
  const { ok, lines } = resultLines(list)
  result.className = ok ? 'ok' : 'fail'
  result.replaceChildren(el('strong', {}, title), ...lines.map((l) => el('p', { class: 'small' }, l)), button(tr`닫기`, () => (result.hidden = true), { class: 'link' }))
  result.hidden = false
}

/** 화면을 닫았거나 기다리다 그만둔 동안 끝난 일의 결과. 아직 도는 일이 있으면 그것을 알림 @param {boolean} [opening] 화면을 막 열었는지 */
async function showLate(opening) {
  const late = await orca.plugin.request('office.late', null, MID).catch(() => null)
  if (!late) return
  if (late.done.length) showResult(late.done.map((one) => one.title).join(', '), late.done.flatMap((one) => (one.outcomes.length ? one.outcomes : [{ name: one.title, ok: true, message: tr`끝났습니다.` }])))
  else if (opening && late.running.length) showResult(tr`진행 중`, { name: late.running.join(', '), ok: true, message: tr`앞에 시킨 일이 아직 끝나지 않았습니다. 끝나면 결과를 여기에 보입니다.` })
}

/** 맡긴 일의 답을 받았다고 알림. 알리지 않은 결과는 다음에 연 화면이 다시 보인다 */
const seen = () => void orca.plugin.request('office.seen').catch(() => undefined)

/** 워커에 일을 맡기고 결과를 위 상자에 보임 */
async function act(title, ask, after) {
  state.busy = true
  result.hidden = true
  draw()
  try {
    showResult(title, await ask().finally(seen))
    await after?.()
  } catch (error) {
    showResult(title, { name: title, ok: false, message: errorText(error) })
  }
  state.busy = false
  draw()
}

/** 읽기. 실패하면 화면 위에 까닭을 보임 */
async function load(key, ask) {
  const turn = (turns[key] = (turns[key] ?? 0) + 1)
  try {
    const got = await ask()
    // 뒤에 보낸 읽기가 있으면 늦게 온 앞의 답은 버린다
    if (turn !== turns[key]) return
    state[key] = got
    delete state.errors[key]
  } catch (error) {
    if (turn !== turns[key]) return
    state.errors[key] = tr`${NAMES[key] ?? key} 읽기 실패: ${errorText(error)}`
  }
  drawSoon()
}
/** 자료마다 마지막으로 보낸 읽기의 차례 @type {Record<string, number>} */
const turns = {}

/** 아직 받지 못한 자료의 자리. 실패했으면 위의 까닭과 함께 다시 읽을 단추를 둔다 */
function pending(key) {
  return state.errors[key] ? el('p', { class: 'muted' }, tr`읽지 못했습니다. `, button(tr`다시 읽기`, () => { delete state.errors[key]; draw(); void reload() }, { class: 'link' })) : el('p', { class: 'muted' }, tr`읽는 중`)
}

const loaders = {
  // 작업 현황은 ../panel.js가 스스로 읽는다. 보이게 되면 board:shown으로 알린다.
  board: async () => window.dispatchEvent(new Event('board:shown')),
  usage: async () => window.dispatchEvent(new Event('usage:shown')),
  org: async () => {
    await Promise.all([load('org', () => orca.plugin.request('org.read')), load('models', () => orca.plugin.request('models.read', { refresh: false }, LONG)), loadRemoteAsks(), loadAutoReapply()])
    if (state.org) void loadAvatars(state.org.bots)
    void loadBoard()
  },
  projects: () => load('projects', () => orca.plugin.request('projects.read', undefined, MID)),
  workers: () => Promise.all([load('usage', () => orca.plugin.request('office.usage.read')), load('cleanup', () => orca.plugin.request('cleanup.read', undefined, MID))]),
  backup: () => load('backup', () => orca.plugin.request('backup.read', undefined, MID))
}

/** 지금 보는 화면을 다시 읽음 */
const reload = () => loaders[state.tab]()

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
  state.errors = {}
  result.hidden = true
  orca.storage.set('tab', id).catch(() => undefined)
  draw()
  void loaders[id]()
}

// ── 조직 ─────────────────────────────────────────────────

const loadText = (value) => BOT_LOADS.find((s) => s.value === value)?.label ?? ''
const stateText = (value) => BOT_STATES.find((s) => s.value === value)?.label ?? tr`상태 모름`

/** 「정렬」 단추와 기준 목록. 단추에 지금 기준이 보인다(0.9.2) */
function sortMenu() {
  const open = state.menu === 'orgSort'
  const picked = ORG_SORTS.find((s) => s.value === state.orgSort) ?? ORG_SORTS[0]
  return el(
    'div',
    { class: 'sort' },
    el(
      'button',
      { type: 'button', 'data-focus': 'menu:orgSort', 'aria-haspopup': 'listbox', 'aria-expanded': String(open), title: tr`봇 카드 정렬`, onClick: (ev) => { ev.stopPropagation(); setMenu(open ? null : 'orgSort') } },
      tr`정렬: ${picked.short} ▾`
    ),
    open
      ? listbox('orgSort', tr`봇 카드 정렬`, ORG_SORTS.map((s) => ({ ...s, current: s.value === state.orgSort })), state.orgSort, pickSort)
      : null
  )
}

/** 기준을 고르면 저장하고 다시 그림. 봇의 이름·설정은 바꾸지 않는다 */
function pickSort(value) {
  state.orgSort = orgSortOf(value)
  orca.storage.set('orgSort', state.orgSort).catch(() => undefined)
  draw()
  if (state.orgSort.startsWith('load')) void loadBoard()
}

/** 봇 카드의 바쁨·보통·한가함(0.9.5)과 작업 상태순에 쓸 작업 현황을 읽는다. 1분 안에 받은 것이 있으면 그것을 씀. 읽지 못하면 앞의 것을 두고, 없으면 모두 「상태 모름」 */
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
  if (!org) return pending('org')
  const loads = botLoads(state.board, org.bots)
  const work = botWork(state.board, org.bots)
  // 작업 상태 정렬일 때만 0.9.4의 작업 상태 배지(작업 중·답 대기 …)를 함께 보임
  const states = state.orgSort.startsWith('load') ? botStates(state.board, org.bots) : null
  return el(
    'div',
    {},
    el('div', { class: 'head' }, el('h2', {}, tr`봇 ${org.bots.length}개`), el('div', { class: 'head-actions' }, sortMenu(), button(tr`봇 추가`, () => go('add')), button(tr`조직도`, openChart), button(tr`지침 다시 적용`, () => reapplyPreview(null), { title: tr`고친 지침 문안(guides.json)을 모든 봇의 지침 구간에 역할 그대로 다시 씁니다. 다른 컴퓨터 봇은 그 컴퓨터에 요청을 보냅니다. 먼저 확인 창을 띄웁니다` }))),
    reapplyBox(null),
    remoteAskBox(tr`다른 컴퓨터에 보낸 지침 다시 적용`, state.remoteAsks, (a) => tr`봇 ${a.bots}개`),
    remoteAskBox(tr`다른 컴퓨터에 보낸 조직 설정`, state.orgAsks, (a) => `${a.bot} ${a.kind === 'read' ? tr`SOUL.md 보기` : tr`바꾸기`}`),
    autoReapplyBox(),
    el(
      'div',
      { class: 'cards' },
      sortBots(org.bots, state.orgSort, loads).map((b) =>
        el(
          'div',
          { class: 'card-box' },
          el(
            'button',
            { type: 'button', class: 'card', onClick: () => (b.computer ? openRemote(b) : openBot(b.name)), 'aria-label': tr`${b.name} 설정` },
            loads.has(b.id) ? el('span', { class: `load load-${loads.get(b.id)}` }, loadText(loads.get(b.id))) : null,
            avatar(b.name, 'lg', b.id),
            el('span', { class: 'name' }, b.paused ? tr`${b.name} (멈춤)` : b.name),
            el('span', { class: 'badges' }, b.role ? el('span', { class: 'badge' }, roleText(b.role)) : null, states ? el('span', { class: `badge state-${states.get(b.id)}` }, stateText(states.get(b.id))) : null),
            b.purpose ? el('span', { class: 'purpose' }, b.purpose) : null,
            el('span', { class: 'small muted' }, modelLine(b)),
            work.has(b.id) ? workList(work.get(b.id)) : null
          ),
          reportButton(b)
        )
      )
    ),
    el('p', {}, button(tr`자동화 ${org.automations.length}개 ›`, () => go('autos'), { class: 'link' }))
  )
}

/** 0.9.53 봇마다의 「업무 보고」. 그 봇의 Home 채팅에 맡은 업무 전부의 보고를 요청하고 결과를 위 상자에 보인다 */
function reportButton(bot) {
  const ask = async () => {
    try {
      const sent = await settled(orca.plugin.request('report.ask', { botId: bot.id, all: false }, WRITE))
      return { name: bot.name, ok: true, message: reportText(sent, false) }
    } finally {
      state.reporting = ''
    }
  }
  const press = async () => {
    state.reporting = bot.id
    await act(tr`업무 보고`, ask)
    // 아래쪽 카드에서 눌러도 위 상자의 결과가 보이게 한다
    result.scrollIntoView({ block: 'nearest' })
  }
  return el(
    'button',
    {
      type: 'button',
      class: 'report',
      disabled: state.busy,
      'aria-label': tr`업무 보고: ${bot.name}`,
      title: tr`이 봇의 Home 채팅에 지금 맡은 업무의 보고를 요청합니다. 보고서는 봇이 만들어 브라우저로 띄우고, 다른 컴퓨터의 봇이면 그 채팅에 보입니다`,
      onClick: press
    },
    state.reporting === bot.id ? tr`보내는 중` : tr`업무 보고`
  )
}

const REAPPLY_STATUS = { change: tr`다시 씀`, same: tr`이미 같음`, skip: tr`쓰지 않음` }

/**
 * 「지침 다시 적용」: 바뀔 봇·이미 같은 봇·쓰지 않는 봇(까닭)을 먼저 받아 확인 창으로 보임. 쓰기는 확인을 눌러야 함.
 * 0.9.36 remote(다른 컴퓨터 봇 { id })를 주면 그 봇 하나. 확인 창 자리는 `remote:<봇 id>`
 */
async function reapplyPreview(bot, remote = null) {
  if (editing(bot)) return
  state.busy = true
  state.reapply = null
  result.hidden = true
  draw()
  try {
    const input = remote ? { bot: null, remoteId: remote.id } : { bot }
    state.reapply = { bot: remote ? `remote:${remote.id}` : bot, plan: await orca.plugin.request('guide.reapply.preview', input, MID) }
  } catch (error) {
    showResult(tr`지침 다시 적용`, { name: tr`지침 다시 적용`, ok: false, message: errorText(error) })
  }
  state.busy = false
  draw()
}

/**
 * 봇 상세에서 저장하지 않은 편집이 있으면 쓰지 않음. 다시 쓴 뒤 새 SOUL.md를 읽어 편집 칸을 바꾸므로 고친 글이 사라지기 때문.
 * 글 입력은 화면을 다시 그리지 않아(drawBar) 단추를 막아 두지 않고 누를 때 봄
 */
function editing(bot) {
  if (bot === null || state.view !== 'bot' || unsaved().length === 0) return false
  showResult(tr`지침 다시 적용`, { name: bot, ok: false, message: tr`바꾼 값을 저장하거나 취소한 뒤 눌러 주세요.` })
  return true
}

/** 확인 창. 바뀔 봇, 이미 같은 봇, 쓰지 않는 봇 순서로 보임 */
function reapplyBox(bot) {
  const r = state.reapply
  if (!r || r.bot !== bot) return null
  const order = Object.keys(REAPPLY_STATUS)
  const rows = [...r.plan.rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
  const count = rows.filter((x) => x.status === 'change').length
  const asked = rows.filter((x) => x.status === 'change' && x.computer).length
  const after = async () => {
    state.reapply = null
    if (asked > 0) await loadRemoteAsks()
    // 봇 상세는 새 SOUL.md를 다시 읽음. 저장하지 않은 편집이 있으면 editing()이 막아 버릴 것이 없음
    if (bot !== null && state.view === 'bot' && state.detail?.name === bot) {
      state.detail = await orca.plugin.request('bot.read', { bot }, MID)
      state.edit = editOf(state.detail)
    }
  }
  return el(
    'div',
    { class: 'box' },
    el('strong', {}, tr`지침 다시 적용`),
    el('p', { class: 'small muted' }, tr`저장된 역할 그대로 지금 지침 문안으로 봇 지침 구간만 다시 씁니다. 구간 밖 글은 바꾸지 않고, 바꾸기 전 원본은 backups/soul/에 남깁니다.`),
    asked > 0 ? el('p', { class: 'small muted' }, tr`다른 컴퓨터 봇 ${asked}개는 그 컴퓨터에 요청을 보냅니다. 그 컴퓨터가 1분 안팎에 읽어 이 문안으로 자기 guides.json(sections만)과 봇 지침 구간을 다시 쓰고, 결과는 조직 탭 위에 보입니다.`) : null,
    table(
      [
        { key: 'name', label: tr`봇` },
        { key: 'role', label: tr`역할` },
        { key: 'status', label: tr`결과` },
        { key: 'reason', label: tr`까닭` }
      ],
      rows.map((x) => ({ key: `${x.computer ?? ''}/${x.name}`, disabled: x.status !== 'change', cells: { name: x.computer ? `${x.name} (${x.computer})` : x.name, role: x.role ? roleText(x.role) : '', status: REAPPLY_STATUS[x.status], reason: x.reason } }))
    ),
    el(
      'div',
      { class: 'row' },
      button(asked > 0 ? tr`${count}개 다시 쓰기(다른 컴퓨터 ${asked}개는 요청)` : tr`${count}개 다시 쓰기`, () => editing(bot) || act(tr`지침 다시 적용`, () => orca.plugin.request('guide.reapply.apply', { planId: r.plan.id }, LONG), after), { class: 'primary', disabled: count === 0 }),
      button(tr`취소`, () => { state.reapply = null; draw() }, { class: 'link' })
    )
  )
}

const REMOTE_ASK_STATE = {
  sent: tr`결과 기다리는 중`,
  done: tr`처리함`,
  off: tr`받기 꺼짐`,
  expired: tr`시간 초과`,
  older: tr`더 새 요청이 있어 건너뜀`,
  invalid: tr`요청을 온전히 받지 못함`,
  timeout: tr`시간 초과(30분 넘게 결과 없음)`
}

/** 0.9.36 다른 컴퓨터에 보낸 요청. 결과가 오면 봇별 결과를 줄로 보임. what은 요청마다 무엇을 보냈는지 */
function remoteAskBox(title, list, what) {
  if (list.length === 0) return null
  const time = (at) => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  return el(
    'div',
    { class: 'box small' },
    el('strong', {}, title),
    ...list.map((a) =>
      el(
        'div',
        {},
        el('p', { class: a.state === 'done' || a.state === 'sent' ? '' : 'warn' }, `${time(a.at)} · ${a.computer} · ${what(a)} · ${REMOTE_ASK_STATE[a.state] ?? a.state}`),
        ...a.outcomes.map((o) => el('p', { class: o.ok ? 'muted' : 'warn' }, `${o.ok ? '✓' : '✕'} ${o.name}: ${o.message}`))
      )
    )
  )
}

const AUTO_STATUS = { written: tr`다시 씀`, failed: tr`실패`, skip: tr`건너뜀` }

/** 0.9.37 지침이 바뀌어 스스로 다시 적용한 최근 결과. 한 줄과, 다시 씀·실패·건너뜀 봇의 까닭 */
function autoReapplyBox() {
  const a = state.autoReapply
  if (!a) return null
  const when = new Date(a.at).toLocaleString(locale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  return el(
    'div',
    { class: 'box small' },
    el('strong', {}, tr`최근 자동 지침 다시 적용`),
    el('p', { class: a.failed > 0 ? 'warn' : '' }, tr`${when} · ${a.written}개 다시 씀 · ${a.same}개 이미 같음 · ${a.skipped}개 건너뜀${a.failed > 0 ? tr` · ${a.failed}개 실패` : ''}`),
    ...a.rows.map((r) => el('p', { class: r.status === 'failed' ? 'warn' : 'muted' }, `${AUTO_STATUS[r.status]} · ${r.name}: ${r.reason}`))
  )
}

/** 0.9.30 「조직도」: 팀·직책·직원을 선으로 이은 화면을 연다. 0.9.31부터 시스템 기본 웹 브라우저로 연다(흐름 보기와 같은 서버) */
async function openChart() {
  try {
    await orca.plugin.request('orgchart.open', null, MID)
    delete state.errors.chart
  } catch (error) {
    state.errors.chart = tr`조직도 열기 실패: ${errorText(error)}`
    draw()
  }
}

/** 봇 카드 아래 맡은 일: 개수와 항목마다 한 줄(제목 · 진행률). 긴 제목은 말줄임, 전체 제목은 마우스를 올리면 보임 */
function workList(tasks) {
  return el(
    'span',
    { class: 'work' },
    el('span', { class: 'work-count' }, tasks[0]?.loose ? tr`항목 없는 일 ${tasks.length}개` : tr`열린 항목 ${tasks.length}개`),
    tasks.map((t) =>
      el('span', { class: 'work-row' }, el('span', { class: 'work-title', title: t.title }, t.title), t.loose ? null : el('span', { class: 'work-percent' }, t.percent === null ? '-' : `${t.percent}%`))
    )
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

/** 봇 상세를 연 차례. 늦게 온 앞 봇의 답이 뒤에 연 봇을 덮지 않게 한다 */
let botTurn = 0

async function openBot(name) {
  const turn = ++botTurn
  const stale = () => turn !== botTurn || state.view !== 'bot'
  delete state.errors.bot
  state.bot = name
  state.view = 'bot'
  state.detail = null
  state.saveResult = null
  state.leaving = null
  state.draftNote = ''
  state.toolConfirm = null
  state.tool = { source: '', name: '' }
  result.hidden = true
  draw()
  try {
    const [d, draft] = await Promise.all([orca.plugin.request('bot.read', { bot: name }, MID), orca.storage.get('draft').catch(() => null)])
    if (stale()) return
    state.detail = d
    const restored = restoreDraft(d, draft)
    state.edit = restored.edit
    state.draftNote = restored.note
    state.menu = null
  } catch (error) {
    if (stale()) return
    state.errors.bot = tr`${name} 읽기 실패: ${errorText(error)}`
  }
  draw()
}

/** 0.9.28 다른 컴퓨터 봇은 이름이 아니라 봇 id와 컴퓨터로 고른다 */
function openRemote(bot) {
  state.remote = { bot, file: 'SOUL.md', text: '', confirm: false, busy: false, result: null, role: '', plan: null }
  go('remote')
}

/** 0.9.40 다른 컴퓨터 봇의 역할 바꾸기. 고른 역할을 미리 본 뒤 그 컴퓨터에 요청을 보냄. 총괄 팀장은 여기서 주거나 빼지 않음 */
function remoteRoleBox(r) {
  const { bot, plan } = r
  if (!bot.role) return el('p', { class: 'small muted' }, tr`역할을 아직 받지 못했습니다. ${bot.computer}에 OrcaBoard 0.9.40 이상이 켜져 있고 두 컴퓨터가 서로 연결되어 있으면 1분 안팎에 보입니다.`)
  if (bot.role === '총괄 팀장') return el('p', { class: 'small muted' }, tr`총괄 팀장의 역할은 ${bot.computer}의 조직 탭에서만 바꿉니다.`)
  const preview = () => act(tr`역할 바꾸기`, async () => {
    r.plan = await orca.plugin.request('org.remote.preview', { id: bot.id, role: r.role }, MID)
    return { name: bot.name, ok: r.plan.plan !== null, message: r.plan.plan ? tr`미리보기입니다. 아직 바꾸지 않았습니다.` : tr`바꿀 수 없습니다. 까닭은 아래에 있습니다.` }
  })
  const apply = () => act(
    tr`역할 바꾸기`,
    async () => {
      await orca.plugin.request('org.remote.apply', { planId: plan.plan }, MID)
      return { name: bot.name, ok: true, message: tr`${bot.computer}에 요청을 보냈습니다. 1~2분 뒤 조직 탭 위에 결과가 보입니다.` }
    },
    async () => {
      r.plan = null
      await loadRemoteAsks()
    }
  )
  return el(
    'div',
    { class: 'box small' },
    field(tr`역할`, select([{ value: '', label: tr`역할 고르기` }, { value: '팀원', label: tr`팀원` }, { value: 'none', label: tr`지침 빼기` }], r.role, (v) => { Object.assign(r, { role: v, plan: null }); draw() }, tr`역할`)),
    plan
      ? el(
          'div',
          {},
          ...plan.rows.map((x) => el('p', {}, `${x.item}: ${x.before} → ${x.after}`)),
          ...plan.notes.map((x) => el('p', { class: 'muted' }, x)),
          ...plan.problems.map((x) => el('p', { class: 'warn' }, x)),
          el('div', { class: 'row' }, button(tr`바꾸기 요청 보내기`, () => void apply(), { class: 'primary', disabled: !plan.plan }), button(tr`취소`, () => { r.plan = null; draw() }, { class: 'link' }))
        )
      : button(tr`미리보기`, () => void preview(), { disabled: !r.role })
  )
}

/**
 * 0.9.28 다른 컴퓨터 봇의 SOUL.md·MEMORY.md. Orca에 연결된 컴퓨터의 파일을 읽고 쓰는 명령이 없어 원문을 보이지 못한다.
 * 원문을 모르므로 편집 칸은 빈 채로 열고(옛 글로 덮어쓰지 않게), 주인이 적은 글 전체를 그 봇에게 반영 부탁 글로 보낸다(guide.ask)
 */
function remoteView() {
  const r = state.remote
  const { bot } = r
  const send = async () => {
    Object.assign(r, { busy: true, confirm: false, result: null })
    draw()
    try {
      const sent = await orca.plugin.request('guide.ask', { computer: bot.computer, botId: bot.id, file: r.file, text: r.text }, MID)
      r.result = { ok: true, text: tr`${bot.computer}의 ${bot.name} 봇에게 ${r.file} 반영을 부탁했습니다.${sent.queued ? tr` 봇이 하던 차례가 끝나면 읽습니다.` : ''} 봇이 처리해야 반영되고, 결과는 그 봇이 사용자에게 알립니다.` }
    } catch (error) {
      r.result = { ok: false, text: failText(tr`부탁을 보내지 못했습니다.`, error) }
    }
    r.busy = false
    draw()
  }
  return el(
    'div',
    {},
    back(),
    el(
      'div',
      { class: 'profile' },
      avatar(bot.name, 'xl', bot.id),
      el('div', { style: 'flex:1;min-width:0' }, el('div', { class: 'name' }, bot.name), el('div', { class: 'row small' }, bot.role ? el('span', { class: 'badge' }, roleText(bot.role)) : null, el('span', { class: 'badge' }, bot.computer), el('span', { class: 'badge' }, bot.agent))),
      button(tr`지침 다시 적용`, () => reapplyPreview(null, bot), { title: tr`이 봇의 봇 지침 구간을 지금 역할 그대로 이 컴퓨터의 지침 문안으로 다시 쓰도록 그 컴퓨터에 요청합니다. 먼저 확인 창을 띄웁니다` })
    ),
    reapplyBox(`remote:${bot.id}`),
    remoteRoleBox(r),
    el(
      'div',
      { class: 'box small' },
      el('p', {}, tr`다른 컴퓨터(${bot.computer})의 봇입니다. Orca에 연결된 컴퓨터의 파일을 읽고 쓰는 명령이 없어 이 컴퓨터에서는 지금 지침 원문을 읽을 수 없고 바로 저장하지도 못합니다.`),
      el('p', {}, tr`아래 칸에 바꿀 파일의 고친 글 전체를 적어 「부탁 보내기」를 누르면, 그 봇에게 반영해 달라는 부탁 글을 보냅니다. 바로 저장되지 않고 받은 봇이 처리해야 반영됩니다.`),
      el('p', {}, tr`봇 지침 구간(봇 지침 시작~끝)은 그 봇이 지금 파일의 것을 그대로 두고, 그 밖의 내용만 적은 글대로 바꿉니다.`)
    ),
    field(tr`고칠 파일`, select([{ value: 'SOUL.md', label: 'SOUL.md' }, { value: 'MEMORY.md', label: 'MEMORY.md' }], r.file, (v) => { r.file = v; r.confirm = false; draw() }, tr`고칠 파일`)),
    el('textarea', { class: 'soul', rows: 16, 'aria-label': tr`${r.file} 고친 글 전체`, placeholder: tr`${r.file}의 고친 글 전체`, spellcheck: 'false', onInput: (ev) => { r.text = ev.target.value; r.result = null } }, r.text),
    r.confirm
      ? el(
          'div',
          { class: 'box warn small' },
          el('p', {}, tr`${bot.computer}의 ${bot.name} 봇에게 ${r.file}을(를) 이 글대로 바꿔 달라고 부탁합니다. 봇 지침 구간 밖의 지금 내용은 이 글로 바뀝니다.`),
          el('div', { class: 'row' }, button(tr`보내기`, () => void send(), { class: 'primary' }), button(tr`그만두기`, () => { r.confirm = false; draw() }))
        )
      : el('div', { class: 'row' }, button(r.busy ? tr`보내는 중` : tr`부탁 보내기`, () => { r.confirm = true; r.result = null; draw() }, { class: 'primary', disabled: r.busy })),
    r.result ? el('p', { class: `small ${r.result.ok ? 'muted' : 'warn'}`, role: 'status' }, r.result.text) : null
  )
}

const back = (label = tr`← 봇 목록`) => el('p', {}, button(label, () => leave(() => { clearDraft(); state.view = 'list'; state.menu = null; result.hidden = true; draw(); void loaders[state.tab]() }), { class: 'link' }))

/** 목록을 펼치거나 닫는다. 펼치면 지금 값에, 닫으면 펼친 단추에 초점을 둔다 @param {string | null} key */
function setMenu(key) {
  const was = state.menu
  state.menu = key
  draw()
  const target = key ? main.querySelector('.dd-list [aria-selected="true"]') ?? main.querySelector('.dd-list [role="option"]') : main.querySelector(`[data-focus="menu:${was}"]`)
  target?.focus({ preventScroll: key === null })
}

/** 펼친 목록. 화살표·Home·End로 옮기고 Enter·빈칸으로 고르며 Esc·Tab으로 닫는다 */
function listbox(key, label, choices, value, onPick) {
  const pick = (c) => {
    onPick(c.value)
    setMenu(null)
  }
  const onKeydown = (ev) => {
    const options = [...ev.currentTarget.children]
    const at = options.indexOf(ev.target.closest('li'))
    const next = moveIn(ev.key, at, options.length)
    if (next !== null) options[next].focus()
    else if ((ev.key === 'Enter' || ev.key === ' ') && choices[at]) pick(choices[at])
    else if (ev.key === 'Escape' || ev.key === 'Tab') setMenu(null)
    else return
    // Tab은 닫고 단추로 돌아온 뒤 다음 자리로 넘어가게 둔다
    if (ev.key !== 'Tab') ev.preventDefault()
  }
  return el(
    'ul',
    { class: 'dd-list', role: 'listbox', 'aria-label': label, onKeydown },
    choices.map((c) =>
      el(
        'li',
        { role: 'option', tabindex: '-1', 'data-focus': `${key}:${c.value}`, 'aria-selected': String(c.value === value), class: c.value === value ? 'on' : undefined, onClick: (ev) => { ev.stopPropagation(); pick(c) } },
        el('span', { class: 'tick' }, c.current ? '✓' : ''),
        c.label
      )
    )
  )
}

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
      { type: 'button', class: 'dd-button', 'data-focus': `menu:${key}`, 'aria-haspopup': 'listbox', 'aria-expanded': String(open), disabled: state.busy, onClick: (ev) => { ev.stopPropagation(); setMenu(open ? null : key) } },
      el('span', {}, picked?.label ?? '-'),
      el('span', { class: 'muted' }, '▾')
    ),
    open
      ? listbox(key, label, choices, value, onPick)
      : null
  )
}

/** Orca의 봇 화면 열기. 봇 설정만 여는 주소가 Orca에 없어 그 봇의 Home 대화를 앞에 띄움 */
function openInOrca(d) {
  return act(tr`Orca에서 열기`, () => orca.plugin.request('bot.open', { bot: d.name }, MID))
}

/** SOUL.md 편집: 사무실 지침 구간은 읽기만 하고 그 앞뒤 글만 고침. 구간은 「사무실 지침」 드롭다운으로 바꿈 */
/** original은 화면에 띄운 파일 글 */
function soulEditor(e, touched, original) {
  const parts = splitSoul(e.soul)
  const area = (value, label, rows, put) =>
    el('textarea', { class: 'soul', rows, 'aria-label': label, spellcheck: 'false', onInput: (ev) => { touched(); put(keepEol(ev.target.value, original)); drawBar() } }, value)
  if (!parts.block) return [area(e.soul, 'SOUL.md', 16, (v) => (e.soul = v))]
  return [
    area(parts.before, tr`SOUL.md 지침 구간 앞`, 8, (v) => { const p = splitSoul(e.soul); e.soul = v + p.block + p.after }),
    el('div', { class: 'soul-block', 'aria-label': tr`봇 지침 구간(읽기 전용)` }, el('p', { class: 'small muted' }, tr`봇 지침 구간 · 읽기 전용. 위 「봇 지침」 드롭다운으로만 바꿉니다.`), el('pre', {}, parts.block)),
    area(parts.after, tr`SOUL.md 지침 구간 뒤`, 6, (v) => { const p = splitSoul(e.soul); e.soul = p.before + p.block + v })
  ]
}

/** 밖에서 바뀌어 저장하지 못한 내 SOUL.md 글 */
function lostBox(e) {
  if (!e.lost) return null
  return el(
    'details',
    { class: 'box warn small', open: true },
    el('summary', {}, tr`저장하지 못한 내 SOUL.md 글`),
    el('pre', {}, e.lost),
    el(
      'div',
      { class: 'row' },
      button(tr`내 글로 다시 쓰기`, () => { const mine = splitSoul(e.lost); const now = splitSoul(e.soul); e.soul = mine.before + now.block + (now.block ? mine.after : ''); e.lost = undefined; state.saveResult = null; draw() }, { title: tr`봇 지침 구간은 지금 파일의 것을 그대로 둡니다` }),
      button(tr`버리기`, () => { e.lost = undefined; draw() })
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
      ? el('p', { class: 'small muted' }, tr`줄이 없습니다.`)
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
                  ? button(tr`되살리기`, () => mark(line, false), { class: 'link' })
                  : [
                      button(tr`고치기`, () => { e.add = e.add.trim() ? `${e.add.replace(/\s+$/, '')}\n${line}` : line; mark(line, true) }, { class: 'link', title: tr`이 줄을 지우고 아래 칸에 넣습니다` }),
                      button(tr`지우기`, () => mark(line, true), { class: 'link' })
                    ]
              )
            )
          })
        ),
    el('textarea', { rows: 3, 'aria-label': tr`MEMORY.md에 더할 줄`, placeholder: tr`더할 줄(한 줄에 하나)`, spellcheck: 'false', onInput: (ev) => { touched(); e.add = ev.target.value; drawBar() } }, e.add),
    el('p', { class: 'small muted' }, tr`줄 지우기는 Orca 명령(bot memory forget)으로 합니다. 「변경 저장」을 눌러야 적용되고, 되돌리기는 없습니다.`)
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
    tr`도구`,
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
                ? el('span', { class: 'row' }, button(tr`정말 빼기`, () => { state.toolConfirm = null; void act(tr`도구 빼기`, () => orca.plugin.request('bot.tools.rm', { bot: d.name, name: tool.name }, MID), refresh) }, { class: 'link' }), button(tr`취소`, () => { state.toolConfirm = null; draw() }, { class: 'link' }))
                : button(tr`빼기`, () => { state.toolConfirm = tool.name; draw() }, { class: 'link' })
            )
          )
        ),
    el('p', { class: 'small muted' }, tr`AI 설정에서 받은 도구 ${d.tools.inherited}개`),
    el(
      'div',
      { class: 'row' },
      el('input', { type: 'text', 'aria-label': tr`더할 도구 주소나 명령`, placeholder: tr`https://… 또는 명령`, value: t.source, onInput: (ev) => { t.source = ev.target.value } }),
      el('input', { type: 'text', 'aria-label': tr`도구 이름(비우면 Orca가 정함)`, placeholder: tr`이름(선택)`, value: t.name, onInput: (ev) => { t.name = ev.target.value } }),
      button(tr`더하기`, () => { if (!t.source.trim()) return; const ask = { bot: d.name, source: t.source, name: t.name.trim() || null }; state.tool = { source: '', name: '' }; void act(tr`도구 더하기`, () => orca.plugin.request('bot.tools.add', ask, MID), refresh) })
    )
  )
}

function info(label, ...value) {
  return el('div', { class: 'info' }, el('span', { class: 'muted' }, label), el('div', {}, ...value))
}

function botView() {
  const d = state.detail
  if (!d) return el('div', {}, back(), state.errors.bot ? el('p', { class: 'muted' }, tr`읽지 못했습니다. `, button(tr`다시 읽기`, () => void openBot(state.bot), { class: 'link' })) : el('p', { class: 'muted' }, tr`읽는 중`))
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
        el('div', { class: 'row small' }, d.role ? el('span', { class: 'badge' }, roleText(d.role)) : null, el('span', { class: 'badge' }, d.agent), d.paused ? el('span', { class: 'badge warn' }, tr`일시 정지`) : null)
      ),
      button(tr`Orca에서 열기 ↗`, () => openInOrca(d), { title: tr`Orca에서 이 봇의 Home 대화를 엽니다. 봇 설정은 그 화면의 봇 메뉴에 있습니다` })
    ),
    el(
      'div',
      { class: 'dds' },
      dropdown('model', tr`모델`, modelChoices(state.models, d.agent, d.model), e.model, pickModel),
      dropdown('effort', tr`추론 강도`, efforts, e.effort, (v) => { touched(); e.effort = v }),
      dropdown('guide', tr`봇 지침`, guideChoices(d.guide), e.guide, (v) => { touched(); e.guide = v }),
      button(tr`다시 적용`, () => reapplyPreview(d.name), { title: tr`이 봇의 봇 지침 구간을 지금 역할 그대로 새 문안으로 다시 씁니다. 먼저 확인 창을 띄웁니다` })
    ),
    reapplyBox(d.name),
    d.modelRead ? null : el('p', { class: 'small warn' }, tr`Orca 저장소를 읽지 못해 이 플러그인이 기록해 둔 값을 보입니다.`),
    state.draftNote ? el('p', { class: 'small muted' }, state.draftNote) : null,
    el('h3', { style: 'margin:14px 0 4px' }, 'SOUL.md'),
    lostBox(e),
    ...soulEditor(e, touched, d.soul),
    el('h3', { style: 'margin:14px 0 4px' }, 'MEMORY.md'),
    memoryEditor(d, e, touched),
    el(
      'div',
      { class: 'infos' },
      // 알 수 없거나 비어 있는 칸은 자리 채움 글 없이 뺀다(0.8.2)
      d.purpose ? info(tr`하는 일`, d.purpose) : null,
      d.openItems === null ? null : info(tr`진행 중 항목`, tr`${d.openItems}개`),
      d.automations.length === 0
        ? null
        : info(
        tr`맡은 자동화`,
        el(
              'ul',
              { class: 'plain compact' },
              d.automations.map((a) => el('li', {}, el('span', {}, `${a.name}${a.enabled ? '' : tr` (꺼짐)`}`), el('span', { class: 'small muted' }, `${a.agent ?? d.agent} · ${a.model ?? tr`기본`} · ${a.schedule}`)))
            ),
        button(tr`자동화 화면 ›`, () => leave(() => go('autos')), { class: 'link' })
      ),
      d.skills.length ? info('skills', d.skills.join(', ')) : null,
      d.connectors.length ? info(tr`연결된 서비스`, d.connectors.join(', ')) : null,
      toolsPart(d)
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
      el('p', { class: 'small' }, tr`저장하지 않은 변경(${labels.join(', ')})이 사라집니다.`),
      el(
        'div',
        { class: 'row' },
        button(tr`저장 안 하고 나가기`, () => { const go = state.leaving; state.leaving = null; state.edit = editOf(d); clearDraft(); go() }),
        button(tr`머무르기`, () => { state.leaving = null; draw() }, { class: 'primary' })
      )
    )
  }
  const text = state.busy ? tr`저장하는 중` : labels.length ? tr`${labels.join(', ')} 바뀜` : ''
  return el(
    'div',
    { id: 'savebar', class: `savebar${r ? (r.ok ? ' ok' : ' fail') : ''}`, role: 'status' },
    r ? el('div', { class: 'small' }, el('strong', {}, r.ok ? tr`저장했습니다` : tr`일부를 저장하지 못했습니다`), r.lines.map((l) => el('p', {}, l))) : null,
    el(
      'div',
      { class: 'row' },
      el('span', { class: 'small', style: 'flex:1' }, text),
      button(tr`취소`, () => { state.edit = editOf(d); state.saveResult = null; clearDraft(); draw() }, { disabled: labels.length === 0, title: tr`저장 전 값으로 돌립니다` }),
      button(tr`변경 저장`, saveBot, { class: 'primary', disabled: labels.length === 0 })
    ),
    r || labels.length === 0 ? null : el('p', { class: 'small muted' }, tr`바꾼 것만 적용합니다. SOUL.md는 바꾸기 전 원본을 OrcaBoard 자료 폴더의 backups/soul/에 남깁니다.`)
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
  const turn = botTurn
  const shown = () => turn === botTurn && state.view === 'bot'
  state.busy = true
  state.saveResult = null
  state.menu = null
  draw()
  try {
    const res = await orca.plugin.request('bot.save', saveRequest(d, e), LONG).finally(seen)
    if (shown()) state.saveResult = resultLines(res.outcomes)
    // 저장하는 동안 다른 화면으로 갔으면 그 화면은 두고 결과만 위 상자에 보인다
    else showResult(tr`${d.name} 저장`, res.outcomes)
    if (res.detail) {
      if (shown()) {
        state.edit = afterSave(e, res)
        state.detail = res.detail
      }
      if (state.org) state.org = { ...state.org, bots: patchBots(state.org.bots, res.detail) }
    }
  } catch (error) {
    if (shown()) state.saveResult = { ok: false, lines: [errorText(error)] }
    else showResult(tr`${d.name} 저장`, { name: d.name, ok: false, message: errorText(error) })
  }
  state.busy = false
  draw()
}

function addView() {
  const org = state.org
  const f = state.form
  const pick = select(
    [{ value: '', label: tr`본뜰 봇 고르기` }, ...(org?.bots ?? []).map((b) => ({ value: b.name, label: b.name }))],
    f?.source ?? '',
    async (v) => {
      if (!v) return
      const turn = (turns.template = (turns.template ?? 0) + 1)
      try {
        const next = await orca.plugin.request('bot.template', { source: v }, MID)
        if (turn !== turns.template) return
        state.formSkills = next.skills
        state.form = next
      } catch (error) {
        showResult(tr`본뜨기`, { name: v, ok: false, message: errorText(error) })
      }
      draw()
    },
    tr`본뜰 봇`
  )
  const parts = [back(), el('h2', {}, tr`봇 추가`), field(tr`본뜰 봇`, pick)]
  if (f) {
    parts.push(
      el('div', { class: 'profile' }, avatar(f.source, 'lg'), el('div', { class: 'muted small' }, tr`${f.source}의 설정으로 채웠습니다. 그림은 Orca에서 봇을 만들 때 고릅니다.`)),
      field(tr`새 봇 이름`, el('input', { value: f.name, placeholder: tr`예: 디자인팀장`, onInput: (ev) => (f.name = ev.target.value) })),
      field(tr`하는 일`, el('textarea', { rows: 2, onInput: (ev) => (f.purpose = ev.target.value) }, f.purpose)),
      el(
        'div',
        { class: 'row' },
        field(tr`모델`, select(modelOptions(state.models, f.agent, tr`그 AI의 기본값`), f.model ?? KEEP, (v) => { f.model = orNull(v); f.effort = null; draw() }, tr`모델`)),
        field(tr`추론 강도`, select(effortOptions(state.models, f.agent, f.model ?? KEEP, tr`그 AI의 기본값`), f.effort ?? KEEP, (v) => (f.effort = orNull(v)), tr`추론 강도`))
      ),
      field(tr`봇 지침`, select(GUIDES, f.guide, (v) => (f.guide = v), tr`봇 지침`)),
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
      el('details', {}, el('summary', { class: 'small muted' }, tr`SOUL.md 고치기`), el('textarea', { rows: 10, onInput: (ev) => (f.soul = ev.target.value) }, f.soul)),
      el('div', { class: 'box small' }, el('p', {}, tr`1. Orca 봇 목록에서 같은 이름의 봇을 ${f.agent}로 만듭니다(봇은 Orca에서만 만듦).`), el('p', {}, tr`2. 「설정 복사」로 SOUL.md·skills·모델을 씁니다.`)),
      el('p', {}, button(tr`설정 복사`, () => (f.name.trim() ? act(tr`${f.name} 설정 복사`, () => orca.plugin.request('bot.copy', { ...f }, LONG)) : showResult(tr`설정 복사`, { name: tr`이름`, ok: false, message: tr`새 봇 이름을 적어 주세요.` })), { class: 'primary' }))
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
      showResult(tr`미리보기`, { name: tr`자동화`, ok: false, message: errorText(error) })
    }
    draw()
  }
  return el(
    'div',
    {},
    back(),
    el('h2', {}, tr`자동화 AI`),
    table(
      [
        { key: 'name', label: tr`이름` },
        { key: 'bot', label: tr`담당` },
        { key: 'agent', label: 'AI' },
        { key: 'enabled', label: tr`켜짐` }
      ],
      org.automations.map((x) => ({
        key: x.id,
        disabled: Boolean(x.locked),
        cells: { name: x.name, bot: x.bot ?? '', agent: [x.agent, x.model].filter(Boolean).join(' · '), enabled: x.enabled ? tr`켜짐` : tr`꺼짐` }
      })),
      { label: tr`자동화`, empty: tr`자동화가 없습니다`, select: { picked: state.autoSel, onChange: (k) => { state.autoSel = k; draw() } } }
    ),
    el(
      'div',
      { class: 'row' },
      field('AI', select([{ value: '', label: tr`고르기` }, ...agentsOf(state.models).map((v) => ({ value: v, label: v }))], a.agent, (v) => { a.agent = v; a.model = KEEP; a.effort = KEEP; draw() }, 'AI')),
      field(tr`모델`, select(modelOptions(state.models, a.agent, tr`기본값`), a.model, (v) => { a.model = v; a.effort = KEEP; draw() }, tr`모델`)),
      field(tr`추론 강도`, select(effortOptions(state.models, a.agent, a.model, tr`기본값`), a.effort, (v) => (a.effort = v), tr`추론 강도`))
    ),
    el(
      'div',
      { class: 'row' },
      button(tr`미리보기`, () => preview(() => orca.plugin.request('automations.preview', { ids: state.autoSel, agent: a.agent, model: orNull(a.model), effort: orNull(a.effort) })), { disabled: state.autoSel.length === 0 || !a.agent })
    ),
    plan
      ? el(
          'div',
          { class: 'box' },
          el('strong', {}, plan.title),
          table(
            [
              { key: 'name', label: tr`대상` },
              { key: 'before', label: tr`전` },
              { key: 'after', label: tr`후` },
              { key: 'reason', label: tr`못 하는 까닭` }
            ],
            plan.rows.map((r) => ({ key: r.key, disabled: !r.ok, cells: { name: r.name, before: r.before, after: r.after, reason: r.ok ? '' : r.reason } }))
          ),
          el(
            'div',
            { class: 'row' },
            button(tr`${plan.rows.filter((r) => r.ok).length}개 적용`, () => act(tr`자동화 AI 적용`, () => orca.plugin.request('changes.apply', { planId: plan.id }, LONG), async () => { state.changePlan = null; state.autoSel = []; await loaders.org() }), { class: 'primary', disabled: !plan.rows.some((r) => r.ok) }),
            button(tr`취소`, () => { state.changePlan = null; draw() }, { class: 'link' })
          )
        )
      : null
  )
}

// ── 프로젝트 ─────────────────────────────────────────────

function projectsView() {
  const p = state.projects
  if (!p) return pending('projects')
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
      button(say('숨김', '동작'), () => run('hide', say('숨김', '동작')), { disabled: none }),
      button(tr`숨김 해제`, () => run('unhide', tr`숨김 해제`), { disabled: none }),
      button(tr`삭제`, () => { state.confirmDelete = true; draw() }, { class: 'danger', disabled: none || !p.unregisterEnabled, title: tr`Orca 등록만 풀고 폴더와 파일은 그대로 둡니다` })
    ),
    state.confirmDelete
      ? el(
          'div',
          { class: 'box warn' },
          el('strong', {}, tr`${picked.length}개를 Orca에서 삭제(등록 해제)`),
          el('p', { class: 'small' }, tr`폴더와 파일은 그대로 둡니다. 워크스페이스 이름·메모·연결은 사라집니다. 다시 쓰려면 Orca에서 그 폴더를 프로젝트로 다시 추가합니다.`),
          el('div', { class: 'row' }, button(tr`삭제(파일은 그대로 둠)`, () => run('unregister', tr`삭제(등록 해제)`), { class: 'danger' }), button(tr`취소`, () => { state.confirmDelete = false; draw() }, { class: 'link' }))
        )
      : null,
    p.rows.length === 0
      ? el('p', { class: 'muted' }, tr`등록된 프로젝트가 없습니다`)
      : el(
          'ul',
          { class: 'plist', 'aria-label': tr`등록 프로젝트` },
          p.rows.map((r) => {
            const guard = projectGuard(r)
            return el(
              'li',
              {},
              el('input', {
                type: 'checkbox',
                'aria-label': tr`${r.name} 고르기`,
                checked: picked.includes(r.id),
                onChange: (ev) => { state.picked = toggle(picked, r.id, ev.target.checked); state.confirmDelete = false; draw() }
              }),
              el(
                'div',
                { class: 'pbody' },
                el('div', { class: 'pline' }, el('span', { class: 'pname' }, r.name), ...projectTags(r).map((t) => el('span', { class: `badge${t === tr`보호` || t === tr`삭제 불가` ? ' warn' : ''}`, title: guard || undefined }, t))),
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
  const rows = state.cleanup
  return el(
    'div',
    {},
    u
      ? el(
          'div',
          {},
          u.warnings.length ? el('div', { class: 'box warn' }, el('strong', {}, tr`경고 ${u.warnings.length}건`), el('p', { class: 'small' }, u.warnings.join(' · '))) : el('p', { class: 'muted' }, tr`기준을 넘은 사용량과 워커가 없습니다`),
          // 0.9.0 AI 이름 옆에 사용량을 읽은 계정. 좁으면 줄임표, 마우스를 올리면 전체
          (u.accounts ?? []).map((a) => el('div', { class: 'account-line' }, el('span', { class: 'agent' }, a.agent), el('span', { class: 'account', title: a.email }, el('span', { class: 'mail-mark', title: a.system ? tr`시스템 기본 계정` : undefined }, `${mailMark(a.email, a.system)} `), a.email))),
          u.meters.map((m) => el('div', { class: `meter${m.warn ? ' warn' : ''}` }, el('span', {}, `${m.agent} ${m.window}`), el('span', {}, `${m.usedPercent}%`))),
          workerMeter(u.workers, u.workerLimit)
        )
      : pending('usage'),
    el('div', { class: 'head', style: 'margin-top:16px' }, el('h2', {}, tr`끝난 워커 정리`), button(tr`고른 ${state.cleanupSel.length}개 정리`, () => act(tr`워커 정리`, () => orca.plugin.request('cleanup.apply', { ids: state.cleanupSel }, LONG), async () => { state.cleanupSel = []; await loaders.workers() }), { disabled: state.cleanupSel.length === 0 })),
    !rows ? pending('cleanup') : table(
      [
        { key: 'name', label: tr`워크스페이스` },
        { key: 'state', label: tr`상태` },
        { key: 'reason', label: tr`못 하는 까닭` }
      ],
      rows.map((r) => ({ key: r.id, disabled: !r.ok, cells: { name: r.name, state: [r.status, tr`터미널 ${r.unreleased.length}개`].filter(Boolean).join(' · '), reason: r.reason } })),
      { label: tr`끝난 워커가 있던 워크스페이스`, empty: tr`정리할 워크스페이스가 없습니다`, select: { picked: state.cleanupSel, onChange: (k) => { state.cleanupSel = k; draw() } } }
    ),
    el('p', { class: 'small muted' }, tr`워커 터미널을 놓아주고 상태를 completed로 바꿉니다. 파일은 지우지 않습니다.`)
  )
}

// ── 백업 ─────────────────────────────────────────────

/** 0.9.0 복구할 때 백업의 봇마다 처리 방법과 대상 봇 고르기. 「봇 선택 확인」을 눌러야 미리보기를 다시 만들고 적용할 수 있음 */
const BOT_MODES = [
  { value: 'append', label: tr`이어쓰기` },
  { value: 'overwrite', label: tr`덮어쓰기` },
  { value: 'new', label: tr`새 봇 만들기` },
  { value: 'skip', label: tr`복구하지 않음` }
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
      showResult(tr`봇 선택 확인`, { name: tr`복구`, ok: false, message: errorText(error) })
    }
    state.busy = false
    draw()
  }
  return el(
    'div',
    { class: 'box bot-choices' },
    el('strong', {}, tr`봇마다 처리 방법`),
    el('p', { class: 'small muted' }, tr`이어쓰기: 이 컴퓨터 봇의 이름·설정·SOUL.md는 두고 없는 기억 줄과 파일만 더함. 덮어쓰기: 이름은 두고 설정·SOUL.md·기억을 백업 내용으로 바꿈. 새 봇 만들기: Orca에서 봇을 만든 뒤 덮어쓰기로 이어 줌. 추천은 이름이 똑같은 봇입니다.`),
    rp.bots.map((b) => {
      const c = choices.find((x) => x.source === b.source) ?? { mode: 'skip', target: null, newName: null }
      const needsTarget = c.mode === 'append' || c.mode === 'overwrite'
      return el(
        'div',
        { class: 'bot-choice' },
        el('span', { class: 'source', title: `${b.source} (${b.agent})` }, `${b.source}`),
        select(BOT_MODES, c.mode, (v) => change(b.source, { mode: v, target: v === 'append' || v === 'overwrite' ? (c.target ?? b.recommended) : c.target }), tr`${b.source} 처리 방법`),
        needsTarget
          ? select(
              [{ value: '', label: tr`대상 봇 고르기` }, ...rp.targets.map((t) => ({ value: t, label: t === b.recommended ? tr`${t} (추천)` : t }))],
              c.target ?? '',
              (v) => change(b.source, { target: v || null }),
              tr`${b.source} 대상 봇`
            )
          : null,
        c.mode === 'new'
          ? el('input', { class: 'new-name', value: c.newName ?? '', placeholder: tr`새 봇 이름`, 'aria-label': tr`${b.source} 새 봇 이름`, onInput: (ev) => { c.newName = ev.target.value; state.botChoices = choices.map((x) => (x.source === b.source ? { ...x, newName: ev.target.value } : x)); state.botsDirty = true; main.querySelector('#restore-apply')?.setAttribute('disabled', '') } })
          : null
      )
    }),
    rp.choiceProblems.length ? el('div', { class: 'box warn small' }, rp.choiceProblems.join(' ')) : null,
    el(
      'div',
      { class: 'row' },
      button(tr`봇 선택 확인`, confirm, { class: rp.confirmed && !state.botsDirty ? undefined : 'primary' }),
      el('span', { class: 'small muted' }, rp.confirmed && !state.botsDirty ? tr`확인함. 아래 미리보기가 고른 대로입니다.` : tr`확인을 눌러야 아래 미리보기가 고른 대로 바뀌고 적용할 수 있습니다.`)
    )
  )
}

function backupView() {
  const info = state.backup
  const intro = el('p', { class: 'lead' }, tr`이 컴퓨터의 봇·자동화·프로젝트·OrcaBoard 설정을 zip 파일 하나로 저장하고, 다른 컴퓨터에서 그 파일로 똑같이 맞춥니다.`)
  if (!info) return el('div', {}, intro, pending('backup'))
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
      showResult(keyName === 'exportPlan' ? tr`내보내기 미리보기` : tr`비교`, { name: tr`백업`, ok: false, message: errorText(error) })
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
      el('button', { type: 'button', class: `big${mode === 'export' ? ' on' : ''}`, 'aria-expanded': String(mode === 'export'), onClick: () => pickMode('export') }, el('strong', {}, tr`내보내기`), el('span', { class: 'small muted' }, tr`이 컴퓨터 → zip 파일`)),
      el('button', { type: 'button', class: `big${mode === 'import' ? ' on' : ''}`, 'aria-expanded': String(mode === 'import'), onClick: () => pickMode('import') }, el('strong', {}, tr`가져오기`), el('span', { class: 'small muted' }, tr`zip 파일 → 이 컴퓨터`))
    ),
    info.error ? el('div', { class: 'box warn small' }, info.error) : null,
    mode === 'export' ? exportPart(info, plan, run) : null,
    mode === 'import' ? importPart(info, rp, focus, run) : null,
    mode === null ? el('p', { class: 'small muted' }, tr`자동 내보내기 ${info.autoHours > 0 ? tr`${info.autoHours}시간마다${info.lastAuto ? tr`(마지막 ${new Date(info.lastAuto).toLocaleString(locale())})` : ''}` : tr`꺼짐`} · 찾은 백업 ${info.backups.length}개`) : null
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
  if (!d) return el('div', { class: 'box browse' }, el('p', { class: 'muted' }, tr`읽는 중`))
  const busy = Boolean(b.loading)
  return el(
    'div',
    { class: 'box browse', role: 'group', 'aria-label': tr`폴더 찾아보기` },
    el('p', { class: 'small muted' }, tr`지금 폴더`),
    el('p', { class: 'path' }, d.path),
    el(
      'div',
      { class: 'row' },
      button(tr`상위 폴더로`, () => browseTo(d.parent), { disabled: busy || !d.parent }),
      button(tr`홈으로`, () => browseTo(''), { disabled: busy }),
      // 윈도우에서 다른 드라이브로 옮길 때. 드라이브가 하나뿐이면 보이지 않음
      ...(d.roots.length > 1 ? d.roots.map((r) => button(r, () => browseTo(r), { class: 'link', disabled: busy })) : [])
    ),
    d.error ? el('div', { class: 'box warn small', role: 'alert' }, d.error) : null,
    d.error
      ? null
      : d.folders.length
        ? el('ul', { class: 'folders' }, d.folders.map((f) => el('li', {}, el('button', { type: 'button', class: 'folder', disabled: busy, onClick: () => browseTo(f.path) }, f.name))))
        : el('p', { class: 'small muted' }, tr`아래 폴더가 없습니다`),
    // 가져오기는 백업 zip 파일을 눌러 바로 고름(0.8.8). 옛 백업 폴더는 그 폴더에 들어가 「이 폴더 고르기」
    b.target === 'import' && !d.error && d.zips?.length
      ? el('div', {}, el('p', { class: 'small muted' }, tr`zip 파일(눌러서 고르기)`), el('ul', { class: 'folders' }, d.zips.map((f) => el('li', {}, el('button', { type: 'button', class: 'folder zip', disabled: busy, onClick: () => pickBrowsed(f.path) }, f.name)))))
      : null,
    d.hidden > 0 ? el('p', { class: 'small muted' }, tr`숨김 폴더 ${d.hidden}개는 감췄습니다. 그 안을 고르려면 경로를 직접 적어 주세요.`) : null,
    el(
      'div',
      { class: 'row' },
      button(tr`이 폴더 고르기`, () => pickBrowsed(), { class: 'primary', disabled: busy || Boolean(d.error) }),
      button(tr`취소`, () => { state.browse = null; draw() }, { class: 'link' })
    )
  )
}

/** 비밀값처럼 보여 뺀 곳. 무엇을 다시 넣어야 하는지 알게 자리마다 적음(값은 받지 않음) */
function removedPart({ removed, removedByFile }) {
  if (removed === 0) return el('p', { class: 'small' }, tr`비밀값처럼 보여 뺀 곳 없음`)
  return el(
    'div',
    { class: 'small warn' },
    el('p', {}, tr`비밀값처럼 보여 뺀 곳 ${removed}개. 복원해도 이 값은 채워지지 않으니 직접 넣어야 합니다.`),
    el('ul', {}, Object.entries(removedByFile).map(([where, n]) => el('li', {}, tr`${where} ${n}개`)))
  )
}

function exportPart(info, plan, run) {
  return el(
    'div',
    { class: 'box' },
    // 경로 칸은 한 줄을 다 쓰고 단추는 아래 줄에 둠. 좁은 패널에서도 긴 경로 끝(백업 폴더 이름)이 보이게(0.8.7)
    el('input', { class: 'path-input', value: state.dir || info.dir, placeholder: tr`백업 폴더(전체 경로)`, 'aria-label': tr`백업 폴더`, onInput: (ev) => (state.dir = ev.target.value) }),
    el(
      'div',
      { class: 'row' },
      button(tr`찾아보기`, () => openBrowse('export', state.dir || info.dir)),
      button(tr`미리보기`, () => run(() => orca.plugin.request('backup.previewExport', { dir: state.dir || info.dir }, LONG), 'exportPlan'))
    ),
    state.browse?.target === 'export' ? browsePart() : null,
    plan
      ? el(
          'div',
          { class: 'box' },
          el('strong', {}, plan.folder),
          el('p', { class: 'small' }, exportSummary(plan)),
          removedPart(plan),
          plan.skipped.length ? el('p', { class: 'small warn' }, tr`담지 않은 파일 ${plan.skipped.length}개: ${plan.skipped.join(', ')}`) : null,
          el('div', { class: 'row' }, button(tr`내보내기`, () => act(tr`내보내기`, () => orca.plugin.request('backup.export', { planId: plan.id }, LONG), async () => { state.exportPlan = null; await loaders.backup() }), { class: 'primary' }), button(tr`취소`, () => { state.exportPlan = null; draw() }, { class: 'link' }))
        )
      : null,
    el('p', { class: 'small muted' }, tr`이 폴더 안에 zip 파일 하나를 새로 만듭니다. 대화 기록은 담지 않고, 토큰·비밀번호처럼 보이는 값은 빼고 담습니다. 값의 모양과 한국어·영어 이름(비밀번호, token 등)으로 가려내므로 다른 언어로 적은 것까지 모두 걸러진다고 보장하지는 못합니다. 미리보기로 담길 것을 먼저 봅니다.`)
  )
}

/** 0.9.55 백업에서 홈 폴더 밖에 있던 프로젝트의 폴더를 이 컴퓨터의 폴더와 짝지음 */
function outsidePart(rp, run) {
  const to = Object.fromEntries(rp.outside.map((from) => [from, rp.folders.find((pair) => pair.from === from)?.to ?? '']))
  return el(
    'div',
    { class: 'box' },
    el('strong', {}, tr`홈 폴더 밖 프로젝트`),
    el('p', { class: 'small muted' }, tr`백업한 컴퓨터의 폴더마다 이 컴퓨터에서 쓸 폴더를 적습니다. 비워 두면 그 폴더의 프로젝트는 등록하지 않습니다. 이미 있는 파일은 덮어쓰지 않습니다.`),
    rp.outside.map((from) => el('label', { class: 'small' }, from, el('input', { class: 'path-input', value: to[from], placeholder: tr`이 컴퓨터의 폴더(전체 경로)`, 'aria-label': tr`${from} 대신 쓸 폴더`, onInput: (ev) => (to[from] = ev.target.value) }))),
    el('div', { class: 'row' }, button(tr`폴더 반영`, () => run(() => orca.plugin.request('backup.folders', { planId: rp.id, folders: rp.outside.map((from) => ({ from, to: to[from] })) }, LONG), 'restorePlan')))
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
          select([{ value: '', label: tr`백업 고르기` }, ...info.backups.map((b) => ({ value: b.path, label: `${b.computer} · ${b.createdAt ? new Date(b.createdAt).toLocaleString(locale()) : b.name}` }))], state.importPath, (v) => { state.importPath = v; draw() }, tr`백업`)
        )
      : null,
    el('input', { class: 'path-input', value: state.importPath, placeholder: tr`또는 백업 zip 파일 경로(옛 백업 폴더도 됨)`, 'aria-label': tr`백업 zip 파일 경로`, onInput: (ev) => (state.importPath = ev.target.value) }),
    el(
      'div',
      { class: 'row' },
      button(tr`찾아보기`, () => openBrowse('import', state.importPath || info.dir)),
      button(tr`비교`, () => run(() => orca.plugin.request('backup.inspect', { path: state.importPath }, LONG), 'restorePlan'))
    ),
    state.browse?.target === 'import' ? browsePart() : null,
    rp
      ? el(
          'div',
          {},
          rp.problems.length ? el('div', { class: 'box warn small' }, tr`해시 검사 실패라 적용하지 않습니다: ${rp.problems.join(', ')}`) : null,
          rp.versions.length ? el('div', { class: 'box warn small' }, rp.versions.join(' · ')) : null,
          el('p', { class: 'small muted' }, tr`${rp.computer}에서 만든 백업 · 줄을 누르면 자세히`),
          removedPart(rp),
          rp.outside.length ? outsidePart(rp, run) : null,
          rp.bots.length ? botChoicePart(rp) : null,
          table(
            [
              { key: 'what', label: tr`항목` },
              { key: 'status', label: tr`판정` }
            ],
            rp.items.map((i) => ({ key: i.key, disabled: !i.selectable, cells: { what: `${say(i.group)} · ${i.name}${i.what !== i.name ? ` · ${i.what}` : ''}`, status: STATUS_LABEL[i.status] } })),
            { label: tr`비교`, select: { picked: state.restoreSel, onChange: (k) => { state.restoreSel = k; draw() } }, onRow: (k) => { state.focus = k; draw() } }
          ),
          focus
            ? el('div', { class: 'box small' }, el('p', {}, tr`전: ${focus.before || '-'} → 후: ${focus.after || '-'}`), focus.note ? el('p', { class: 'muted' }, focus.note) : null, focus.diff.length ? el('pre', {}, focus.diff.map((d) => `${d.op} ${d.text}`).join('\n')) : null)
            : null,
          el(
            'div',
            { class: 'row' },
            // 적는 동안에는 다시 그리지 않으므로, 새 봇 이름을 고치면 이 단추만 바로 끈다(botChoicePart)
            button(tr`고른 ${state.restoreSel.length}개 적용`, () => act(tr`복원`, () => orca.plugin.request('backup.apply', { planId: rp.id, keys: state.restoreSel }, LONG), async () => { state.restorePlan = null; await loaders.backup() }), {
              class: 'primary',
              id: 'restore-apply',
              disabled: state.restoreSel.length === 0 || rp.problems.length > 0 || (rp.bots.length > 0 && (!rp.confirmed || state.botsDirty)),
              title: rp.bots.length > 0 && (!rp.confirmed || state.botsDirty) ? tr`봇마다 처리 방법을 고르고 「봇 선택 확인」을 먼저 눌러 주세요` : undefined
            }),
            button(tr`닫기`, () => { state.restorePlan = null; draw() }, { class: 'link' })
          ),
          el('p', { class: 'small muted' }, tr`적용 직전 상태를 이 컴퓨터에만 복구 지점으로 남깁니다. 비밀값도 원본 그대로 들어 있습니다. 되돌리려면 결과에 적힌 복구 지점 폴더를 「가져오기」로 고릅니다. 새 자동화는 꺼진 채로 만듭니다.`)
        )
      : null
  )
}

// ── 전체 ─────────────────────────────────────────────────

/** 글을 적는 동안 미룬 그리기가 있는지 */
let drawLater = false

/** 스스로 읽은 자료로 다시 그리기. 글을 적는 중이면 다 적은 뒤로 미룬다 */
function drawSoon() {
  if (isTyping(main)) drawLater = true
  else draw()
}
main.addEventListener('focusout', () => {
  // 칸을 떠나며 누른 단추가 눌리기 전에 바뀌지 않게 조금 뒤에 그린다
  if (drawLater) setTimeout(() => drawLater && drawSoon(), 500)
})

function draw() {
  drawLater = false
  const restoreTab = holdFocus(tabs)
  const restore = holdFocus(main)
  drawAll()
  restoreTab()
  restore()
}

function drawAll() {
  tabs.replaceChildren(
    ...ALL_TABS.map((t) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(state.tab === t.id), onClick: () => leave(() => openTab(t.id)) }, t.label))
  )
  for (const [tab, id] of Object.entries(PANEL_ROOTS)) document.getElementById(id).hidden = state.tab !== tab
  const onPanel = state.tab in PANEL_ROOTS
  officeRoot.hidden = onPanel
  if (onPanel) return main.replaceChildren()
  let body
  if (state.tab === 'org') body = state.view === 'bot' ? botView() : state.view === 'remote' ? remoteView() : state.view === 'add' ? addView() : state.view === 'autos' ? autosView() : orgList()
  else if (state.tab === 'projects') body = projectsView()
  else if (state.tab === 'workers') body = workersView()
  else body = backupView()
  const errors = Object.values(state.errors)
  main.replaceChildren(errors.length ? el('div', { class: 'box warn small', role: 'alert' }, errors.map((text) => el('p', {}, text))) : '', body)
  keepDraft()
}

orca.plugin.on('office.late', () => void showLate())
// 다른 곳에서 바뀌면 지금 보는 목록을 다시 읽음(설정·양식 화면은 입력 중이라 건드리지 않음)
orca.plugin.on('office.changed', () => {
  if (state.view === 'list' && !(state.tab in PANEL_ROOTS)) void reload()
})
// 「Hossam OrcaBoard 열기」·상태 표시줄 「사무실」로 패널을 열면 그 탭으로 옮김
orca.plugin.on('panel.tab', ({ tab }) => {
  if (ALL_TABS.some((t) => t.id === tab) && tab !== state.tab) leave(() => openTab(tab))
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
    if (typeof saved === 'string' && ALL_TABS.some((t) => t.id === saved)) {
      if (saved !== state.tab) state.tab = saved
    } else if (saved != null) {
      // 0.9.2 없어진 탭(예: 「변경 기록」)이나 모르는 값이면 작업 현황으로 열고 저장값도 고침
      state.tab = 'board'
      orca.storage.set('tab', 'board').catch(() => undefined)
    }
  })
  .catch(() => undefined)
  .finally(async () => {
    // 조직 탭 정렬 기준(0.9.2). 처음 그리기 전에 읽어 순서가 한 번 바뀌어 보이지 않게
    state.orgSort = orgSortOf(await orca.storage.get('orgSort').catch(() => null))
    draw()
    void loaders[state.tab]()
    void showLate(true)
    // 저장하지 않은 봇 상세 편집이 있으면 그 봇을 다시 엶
    const draft = await orca.storage.get('draft').catch(() => null)
    if (state.tab === 'org' && state.view === 'list' && draft && typeof draft.bot === 'string') void openBot(draft.bot)
  })
