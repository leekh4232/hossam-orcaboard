// 시험판: 탭이 실제 Orca에서 어떻게 움직이는지 기록을 화면에 보인다.
// @ts-check
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
/** @param {string} text */
const log = (text) => {
  $('log').textContent += `${new Date().toTimeString().slice(0, 8)} ${text}\n`
}
let id = ''
let reads = 0

/** @param {string} why */
async function read(why) {
  if (!id) return
  log(`읽기: ${why}`)
  try {
    const { task, timeline } = await orca.plugin.request('task.read', { id })
    reads += 1
    $('title').textContent = task.title
    $('state').textContent = `항목 ${id} · 타임라인 ${timeline.length}줄 · ${reads}번째 읽음 · 폭 ${innerWidth}px · ${navigator.platform}`
    const usage = await orca.plugin.request('task.usage', { id })
    log(`사용량: 모델 ${usage.models.length}개, 알 수 없는 워커 ${usage.missing.length}개`)
  } catch (error) {
    log(`실패: ${/** @type {Error} */ (error).message}`)
  }
}

orca.document?.onDidChange((doc) => {
  const next = doc.content.kind === 'text' ? doc.content.text.trim() : ''
  log(`문서 ${doc.version}번: ${next} (읽기 전용 ${doc.readOnly})`)
  if (next !== id) {
    id = next
    void read('문서')
  }
})
orca.plugin.on('task.changed', (change) => {
  log(`알림: ${change.id}`)
  if (change.id !== id) {
    id = change.id
    void read('알림')
  }
})
document.addEventListener('visibilitychange', () => log(`보임 상태: ${document.visibilityState}`))
addEventListener('focus', () => log('초점 얻음'))
addEventListener('blur', () => log('초점 잃음'))
const back = async () => {
  log('이전 화면으로')
  await orca.plugin.request('task.return', null).catch((error) => log(`실패: ${error.message}`))
}
$('back').addEventListener('click', back)
addEventListener('keydown', ({ key }) => {
  if (key === 'Escape') void back()
})
void orca.plugin.request('task.canReturn', null).then((can) => log(`돌아갈 수 있음: ${can}`))
setInterval(() => void read(`30초 (${document.visibilityState})`), 30_000)
log(`시작: ${document.visibilityState}, 초점 ${document.hasFocus()}`)
