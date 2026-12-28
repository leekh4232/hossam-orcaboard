// @ts-check
// 0.9.56 패널의 시작. 언어를 먼저 정하고 화면 코드를 부른다. 이름표 상수가 불릴 때의 언어로 만들어지기 때문이다.
import { setLang, translatePage } from './i18n.js'

/** worker가 켜지는 중일 수 있어 기다리는 시간. 넘기면 한국어로 연다 */
const WAIT_MS = 10_000

/** worker가 정한 언어. 적어 둔 것이 있으면 기다리지 않고 쓰고, 이번에 새로 정한 것은 다음에 열 때 쓴다 */
async function readLang() {
  const asked = orca.plugin.request('lang.read', { locale: orca.locale })
  asked.catch(() => null)
  const saved = await orca.storage.get('lang').catch(() => null)
  if (saved === 'ko' || saved === 'en') return saved
  return Promise.race([asked, new Promise((resolve) => setTimeout(resolve, WAIT_MS, 'ko'))]).catch(() => 'ko')
}

const lang = (await readLang()) === 'en' ? 'en' : 'ko'
setLang(lang)
document.documentElement.lang = lang
translatePage()
for (const name of ['panel', 'feedback', 'settings', 'help', 'office/panel']) await import(`./${name}.js`)
