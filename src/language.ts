// 0.9.56 화면과 봇에게 보내는 글의 언어를 정한다. 고른 값은 설정(src/options.ts)의 language이고, 글은 panel/en.js에 모여 있다.
// 「자동」은 Orca나 운영체제의 언어가 한국어면 한국어, 아니면 영어다.
// worker에는 Orca의 언어를 알려 주는 API가 없어 패널이 열릴 때 알려 준 것(orca.locale)을 적어 두고 쓴다
import { execFile } from 'node:child_process'
import { setLang, type Lang } from '../panel/i18n.js'
import type { Options } from './protocol'

/** 패널이 마지막으로 알려 준 Orca의 언어 */
export const LOCALE_KEY = 'orcaLocale'
/** 마지막으로 정한 언어. 패널(panel/boot.js)이 worker를 기다리지 않고 읽는다 */
export const LANG_KEY = 'lang'
/** 자료 폴더에서 같은 값을 적어 두는 파일 */
export const LANG_FILE = 'language'

const isKorean = (locale: string) => /^ko(?![a-z])/i.test(locale)

export const pickLang = (choice: Options['language'], locales: string[]): Lang => (choice !== 'auto' ? choice : locales.some(isKorean) ? 'ko' : 'en')

/** 운영체제의 언어. macOS에서 앱의 Intl은 앱이 고른 언어라 시스템 설정의 첫 언어를 따로 읽는다 */
export function systemLocale(): Promise<string> {
  const { LC_ALL, LC_MESSAGES, LANG } = process.env
  const fallback = (process.platform === 'linux' && (LC_ALL || LC_MESSAGES || LANG)) || Intl.DateTimeFormat().resolvedOptions().locale
  if (process.platform !== 'darwin') return Promise.resolve(fallback)
  return new Promise((resolve) =>
    execFile('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { timeout: 5_000 }, (error, stdout) => resolve((!error && /[A-Za-z][\w-]+/.exec(stdout)?.[0]) || fallback))
  )
}

export type Language = {
  /** 설정대로 언어를 정해 쓴다. 정하지 못하면 던지고 쓰던 언어를 그대로 둔다 */
  apply: () => Promise<Lang>
  /** 패널이 알려 준 Orca의 언어를 적어 두고 다시 정한다 */
  seen: (locale: unknown) => Promise<Lang>
}

export function createLanguage(deps: {
  storage: { get: (key: string) => Promise<unknown>; set: (key: string, value: string) => Promise<unknown> }
  choice: () => Promise<Options['language']>
  system: () => Promise<string>
  /** 따로 도는 명령(src/orgctl.mjs)에도 알린다 */
  changed: (lang: Lang) => void
}): Language {
  const { storage } = deps
  const apply = async () => {
    const lang = pickLang(await deps.choice(), [String((await storage.get(LOCALE_KEY)) ?? ''), await deps.system()])
    setLang(lang)
    deps.changed(lang)
    if ((await storage.get(LANG_KEY)) !== lang) await storage.set(LANG_KEY, lang)
    return lang
  }
  return {
    apply,
    seen: async (locale) => {
      if (typeof locale === 'string' && locale.length < 40 && locale !== (await storage.get(LOCALE_KEY))) await storage.set(LOCALE_KEY, locale)
      return apply()
    }
  }
}
