// @ts-check
// 맨 위 「도움말」 단추. 사용법 페이지는 worker가 Orca 브라우저 탭으로 연다(0.9.61).
const failed = /** @type {HTMLElement} */ (document.getElementById('help-status'))
document.getElementById('help-open')?.addEventListener('click', async () => {
  failed.textContent = ''
  try {
    await orca.plugin.request('help.open', null)
  } catch (error) {
    failed.textContent = error instanceof Error ? error.message : String(error)
  }
})
