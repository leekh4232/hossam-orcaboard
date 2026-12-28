// @ts-check
import { failText, holdFocus, limited } from './screen.js'
import { tr } from './i18n.js'
// 오른쪽 위 이름·버전과 자동 업데이트 상태(0.9.0). 작업 현황 패널(사무실 관리 탭 포함)과 대시보드가 함께 쓴다.
// 0.9.2: 상태 옆 「업데이트 확인」 단추. 누르면 새 버전을 묻고, 있으면 다시 묻지 않고 바로 설치한다(이 컴퓨터의 플러그인만).
// 상태를 누르면 설명만 펼치고 닫는다.
// 이름과 버전은 worker가 매니페스트(orca-plugin.json)에서 읽어 보낸 값이다. 여기에는 버전 숫자를 적지 않는다.
/** @typedef {import('../src/update').AppInfo} AppInfo */

/** 상태의 색 갈래 @param {AppInfo['status']} status */
export function toneOf(status) {
  if (status === 'failed' || status === 'offline') return 'bad'
  if (status === 'approval' || status === 'available' || status === 'manual') return 'warn'
  if (status === 'latest') return 'ok'
  return 'muted'
}

/** 줄에 보일 글. 좁으면 이름만 줄이고(CSS 줄임표) 버전과 상태는 남긴다 @param {AppInfo} info */
export function appBarText(info) {
  const version = `v${info.version.replace(/^v/i, '')}`
  return {
    name: info.name,
    version,
    label: info.label,
    tone: toneOf(info.status),
    title: `${info.name} ${version} · ${info.label}. ${info.detail}`
  }
}

/** 확인이나 설치가 도는 동안의 상태. 이때는 단추를 다시 누를 수 없다 */
const BUSY = ['checking', 'waiting', 'installing']

/**
 * 「업데이트 확인」 단추의 글과 누를 수 있는지. 도는 동안에는 누를 수 없다.
 * 설치 대기·설치 중은 옆 상태 글이 이미 적으므로 단추 글은 그대로 두고 흐리게만 한다
 * @param {AppInfo} info @param {boolean} checking 이 화면에서 눌러 결과를 기다리는 중
 * @returns {{ text: string, disabled: boolean }}
 */
export function checkButton(info, checking) {
  if (BUSY.includes(info.status) && info.status !== 'checking') return { text: tr`업데이트 확인`, disabled: true }
  if (checking || info.status === 'checking') return { text: tr`확인 중`, disabled: true }
  return { text: tr`업데이트 확인`, disabled: false }
}

/**
 * 줄을 그린다. 상태를 누르면 설명을 펼치거나 닫고, 「업데이트 확인」을 누르면 지금 확인한다.
 * @param {HTMLElement} box
 * @param {AppInfo | null} info
 * @param {{ open: boolean, checking: boolean, problem?: string, onCheck: () => void, onToggle: () => void, onClose: () => void }} on
 */
export function drawAppBar(box, info, on) {
  const doc = box.ownerDocument
  const make = (/** @type {string} */ tag, /** @type {string} */ cls, /** @type {string} */ content) => {
    const node = doc.createElement(tag)
    if (cls) node.className = cls
    node.textContent = content
    return node
  }
  const problem = on.problem ? [make('p', 'app-warn', on.problem)] : []
  if (!info) {
    box.replaceChildren(...problem)
    return
  }
  const text = appBarText(info)
  const row = make('div', 'app-row', '')
  const name = make('span', 'app-name', text.name)
  name.title = text.name
  const version = make('span', 'app-version', text.version)
  const state = /** @type {HTMLButtonElement} */ (make('button', `app-state ${text.tone}`, text.label))
  state.type = 'button'
  state.title = text.title
  state.setAttribute('aria-expanded', String(on.open))
  state.addEventListener('click', on.onToggle)
  const look = checkButton(info, on.checking)
  const check = /** @type {HTMLButtonElement} */ (make('button', 'app-check', look.text))
  check.type = 'button'
  check.title = tr`새 버전을 확인하고, 있으면 바로 설치합니다(이 컴퓨터의 플러그인만)`
  // disabled는 키보드 초점을 잃게 하므로 aria-disabled로 막는다
  if (look.disabled) check.setAttribute('aria-disabled', 'true')
  check.addEventListener('click', () => {
    if (!look.disabled) on.onCheck()
  })
  row.append(name, version, state, check)
  const nodes = [row, ...problem]
  // 같은 컴퓨터에 이 플러그인이 둘 켜져 있으면 늘 한 줄로 알림
  if (info.duplicate) nodes.push(make('p', 'app-warn', info.duplicate))
  if (on.open) {
    const detail = make('div', 'app-detail', '')
    detail.setAttribute('role', 'status')
    detail.append(make('p', '', info.detail))
    if (info.guide) {
      detail.append(make('p', '', tr`GitHub 설치로 바꾸는 명령(터미널). 승인은 Orca가 보여 주는 권한 목록을 보고 직접 합니다. 자료 폴더와 설정은 새 설치가 처음 켜질 때 이어받습니다.`))
      const list = make('ol', '', '')
      for (const line of info.guide) {
        const item = make('li', '', '')
        item.append(make('code', '', line))
        list.append(item)
      }
      detail.append(list)
    }
    const close = /** @type {HTMLButtonElement} */ (make('button', 'app-close', tr`닫기`))
    close.type = 'button'
    close.addEventListener('click', on.onClose)
    detail.append(close)
    nodes.push(detail)
  }
  const restore = holdFocus(box)
  box.replaceChildren(...nodes)
  restore()
}

/**
 * 줄을 켠다. ask는 worker에 묻는 함수(패널은 orca.plugin.request, 대시보드는 서버 request)
 * @param {HTMLElement} box
 * @param {(name: 'app.info' | 'update.check') => Promise<AppInfo>} ask
 */
export function startAppBar(box, ask) {
  /** @type {AppInfo | null} */
  let info = null
  let open = false
  let checking = false
  /** 묻지 못한 까닭 */
  let problem = ''
  const draw = () => drawAppBar(box, info, { open, checking, problem, onCheck: check, onToggle, onClose })
  const onClose = () => {
    open = false
    draw()
  }
  const onToggle = () => {
    open = !open
    draw()
  }
  async function check() {
    if (checking || (info && checkButton(info, false).disabled)) return
    open = true
    checking = true
    problem = ''
    draw()
    try {
      // 확인은 설치까지 이어질 수 있어 기다림에 끝을 두지 않는다. 설치 중 상태는 update로 따로 온다
      info = await ask('update.check')
    } catch (error) {
      // 지금 보이는 값은 그대로 둔다
      // 설치가 길어져 요청이 먼저 끊긴 것이면 진행 상태가 update로 계속 온다
      const long = /** @type {{ code?: string }} */ (error)?.code === 'timeout' && info && BUSY.includes(info.status)
      problem = long ? '' : failText(tr`업데이트를 확인하지 못했습니다.`, error)
    }
    checking = false
    draw()
  }
  limited(ask('app.info'))
    .then((value) => (info = value))
    .catch((error) => (problem = failText(tr`이름과 버전을 읽지 못했습니다.`, error)))
    .finally(draw)
  return {
    /** worker가 상태가 바뀌었다고 알림 @param {AppInfo} value */
    update(value) {
      info = value
      problem = ''
      draw()
    }
  }
}
