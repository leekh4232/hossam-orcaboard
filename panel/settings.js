// @ts-check
// 0.9.55 맨 위 「설정」 단추와 입력창. 값은 worker(src/options.ts)가 검사해 플러그인 저장소에 둔다.
import { failText, limited, settled } from './screen.js'
import { tr } from './i18n.js'
/** @typedef {import('../src/protocol').OptionsView} OptionsView */

/** @template {HTMLElement} T @param {string} name @param {new () => T} type @returns {T} */
function get(name, type) {
  const node = document.getElementById(`settings-${name}`)
  if (!(node instanceof type)) throw new Error(tr`#settings-${name}가 없음`)
  return node
}
const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('settings'))
const language = get('language', HTMLSelectElement)
const share = get('share', HTMLInputElement)
const week = get('week', HTMLSelectElement)
const dir = get('dir', HTMLInputElement)
const teams = get('teams', HTMLInputElement)
const topTeam = get('top', HTMLInputElement)
const botList = get('bots', HTMLElement)
const extraList = get('extras', HTMLElement)
const statusLine = get('status', HTMLElement)
const saveButton = get('save', HTMLButtonElement)

/** 읽은 설정. 읽기 전에는 저장하지 않는다 @type {OptionsView | null} */
let view = null

/** @param {string} label @param {string} value @param {string} placeholder */
function field(label, value, placeholder) {
  const input = document.createElement('input')
  input.type = 'text'
  input.value = value
  input.placeholder = placeholder
  input.setAttribute('aria-label', label)
  return input
}

/** @param {OptionsView} next */
function fill(next) {
  view = next
  const { options, extras, bots } = next
  language.value = options.language
  share.checked = options.shareUsage
  week.value = options.weekStart
  dir.value = options.watchDir
  teams.value = options.teamOrder.join(', ')
  topTeam.value = options.topTeam
  botList.replaceChildren(
    ...bots.map(({ id, name, computer, team }) => {
      const row = document.createElement('div')
      row.className = 'bot'
      row.dataset.bot = id
      const title = computer ? `${name}(${computer})` : name
      const mine = options.bots[id]
      row.append(title, field(tr`${title} 팀`, mine?.team ?? '', team ?? tr`팀`), field(tr`${title} 짧은 소개`, mine?.intro ?? '', tr`짧은 소개`))
      return row
    })
  )
  extraList.replaceChildren(
    ...extras.map(({ id, label }) => {
      const row = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.value = id
      box.checked = options.guideExtras.includes(id)
      row.className = 'check'
      row.append(box, ` ${label}`)
      return row
    })
  )
}

async function open() {
  statusLine.textContent = tr`읽는 중`
  saveButton.disabled = true
  dialog.showModal()
  try {
    fill(await limited(orca.plugin.request('options.read', null)))
    statusLine.textContent = ''
    saveButton.disabled = false
  } catch (error) {
    statusLine.textContent = failText(tr`설정을 읽지 못했습니다.`, error)
  }
}

async function save() {
  if (!view) return
  // 지금 목록에 없는 봇(연결이 끊긴 컴퓨터)에 적어 둔 것은 그대로 둔다
  const bots = { ...view.options.bots }
  for (const row of /** @type {HTMLElement[]} */ (Array.from(botList.children))) {
    const [team, intro] = Array.from(row.querySelectorAll('input')).map((input) => input.value)
    bots[row.dataset.bot ?? ''] = { team, intro }
  }
  saveButton.disabled = true
  try {
    view.options = await settled(
      orca.plugin.request('options.write', {
        ...view.options,
        language: language.value === 'ko' || language.value === 'en' ? language.value : 'auto',
        shareUsage: share.checked,
        weekStart: week.value === 'sun' ? 'sun' : 'mon',
        watchDir: dir.value,
        teamOrder: teams.value.split(','),
        topTeam: topTeam.value,
        guideExtras: Array.from(extraList.querySelectorAll('input')).filter((box) => box.checked).map((box) => box.value),
        bots
      })
    )
    statusLine.textContent = tr`저장했습니다. 다음에 읽을 때부터 반영됩니다.`
  } catch (error) {
    statusLine.textContent = failText(tr`저장하지 못했습니다.`, error)
  }
  saveButton.disabled = false
}

document.getElementById('settings-open')?.addEventListener('click', () => void open())
saveButton.addEventListener('click', () => void save())
get('close', HTMLButtonElement).addEventListener('click', () => dialog.close())
