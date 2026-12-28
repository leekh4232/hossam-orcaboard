// 0.9.56 언어 고르기, 전부터 쓰던 설치가 한국어로 이어지는지, 빠지거나 어긋난 번역이 없는지
import { readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { EN } from '../panel/en.js'
import { langNow, limitName, say, setLang, tr } from '../panel/i18n.js'
import { EN as REPORT_EN } from '../work-report/en.mjs'
import { createLanguage, LANG_KEY, LOCALE_KEY, pickLang } from './language'
import { guideText } from './office/soul'
import { createOptions, NEW_OPTIONS, OPTIONS_KEY } from './options'
import type { Options } from './protocol'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (name: string) => readFileSync(join(ROOT, name), 'utf8')
const HANGUL = /[가-힣]/

/** at은 여는 `의 다음. 열쇠(값 자리는 {0}, {1})와 닫는 `의 다음 자리 */
function template(source: string, at: number): { key: string; end: number } {
  let raw = ''
  for (let values = 0; source[at] !== '`'; ) {
    if (source.startsWith('${', at)) {
      raw += `{${values++}}`
      at = valueEnd(source, at + 2)
    } else {
      const size = source[at] === '\\' ? 2 : 1
      raw += source.slice(at, at + size)
      at += size
    }
  }
  return { key: raw.replace(/\\([^])/g, (_all, c: string) => (c === 'n' ? '\n' : c)), end: at + 1 }
}

/** 끼워 넣은 값의 끝(짝이 맞는 }의 다음 자리). 값 안의 따옴표와 다른 글은 건너뛴다 */
function valueEnd(source: string, at: number): number {
  for (let depth = 1; depth > 0; ) {
    const c = source[at]
    if (c === '`') at = template(source, at + 1).end
    else if (c === "'" || c === '"') at += (/^(['"])(?:\\.|(?!\1).)*\1/.exec(source.slice(at)) as RegExpExecArray)[0].length
    else {
      if (c === '{') depth++
      if (c === '}') depth--
      at++
    }
  }
  return at
}

/** 코드의 tr`…` 열쇠. 값 안에 든 tr도 따로 찾는다 */
const keysOf = (source: string) => [...source.matchAll(/(?<![\w$])tr`/g)].map(({ index = 0 }) => template(source, index + 3).key)

/** HTML에 적힌 글(translatePage가 옮기는 것) */
function pageKeys(html: string): string[] {
  const bare = html.replace(/<!--[^]*?-->/g, '')
  const texts = [...bare.matchAll(/>([^<>]+)</g), ...bare.matchAll(/\b(?:placeholder|title|aria-label|alt)="([^"]*)"/g)]
  return texts.map(([, text]) => text.replace(/\s+/g, ' ').trim()).filter((text) => HANGUL.test(text))
}

const DIRS = ['src', 'src/office', 'panel', 'panel/office', 'timeline']
const sourceNames = async () =>
  (await Promise.all(DIRS.map(async (dir) => (await readdir(join(ROOT, dir))).map((name) => `${dir}/${name}`)))).flat().filter((name) => /\.(ts|js|mjs)$/.test(name) && !/\.test\.|\/en\.js/.test(name))
const pages = ['panel/index.html', 'timeline/index.html', 'timeline/flow.html', 'timeline/org.html']
const holes = (text: string) => [...new Set([...text.matchAll(/\{(\d+)/g)].map(([, at]) => at))].sort().join()

function english<T>(run: () => T): T {
  setLang('en')
  try {
    return run()
  } finally {
    setLang('ko')
  }
}

test('언어 고르기: 고른 것이 먼저고, 자동은 Orca나 운영체제 가운데 하나라도 한국어면 한국어다', async () => {
  assert.deepEqual([pickLang('ko', ['en-US']), pickLang('en', ['ko-KR'])], ['ko', 'en'])
  for (const locales of [['ko', 'en-US'], ['en-US', 'ko-KR'], ['', 'ko_KR.UTF-8']]) assert.equal(pickLang('auto', locales), 'ko')
  for (const locales of [['en', 'en-US'], ['ja', 'de-DE'], ['', ''], ['kok-IN']]) assert.equal(pickLang('auto', locales), 'en')

  const storage = new Map<string, unknown>()
  let choice: Options['language'] = 'auto'
  const told: string[] = []
  const language = createLanguage({
    storage: { get: async (key) => storage.get(key) ?? null, set: async (key, value) => void storage.set(key, value) },
    choice: async () => choice,
    system: async () => 'en-US',
    changed: (lang) => void told.push(lang)
  })
  try {
    assert.equal(await language.apply(), 'en')
    // 패널이 Orca의 언어를 알려 주면 바뀌고, 다음에 켤 때도 기억한다
    assert.equal(await language.seen('ko-KR'), 'ko')
    assert.deepEqual([storage.get(LOCALE_KEY), storage.get(LANG_KEY), langNow()], ['ko-KR', 'ko', 'ko'])
    choice = 'en'
    assert.equal(await language.apply(), 'en')
    assert.deepEqual([langNow(), told], ['en', ['en', 'ko', 'en']])
  } finally {
    setLang('ko')
  }
})

test('전부터 쓰던 설치는 한국어로 이어지고, 새 설치만 자동이다', async () => {
  const languageOf = async (stored: Record<string, unknown>) => {
    const storage = new Map(Object.entries(stored))
    const orca = { storage: { get: async (key: string) => storage.get(key) ?? null, set: async (key: string, value: unknown) => void storage.set(key, value) }, settings: { set: async () => undefined } } as never
    const first = (await createOptions(orca, Promise.resolve()).read()).language
    // 업데이트 확인이 버전을 고쳐 쓰고 다시 켜져도 그대로다
    storage.set('update', { version: 1, ran: '0.9.56' })
    assert.equal((await createOptions(orca, Promise.resolve()).read()).language, first)
    return first
  }
  const { language: _none, ...old } = NEW_OPTIONS
  assert.equal(await languageOf({ update: { version: 1, ran: '0.9.54' } }), 'ko')
  assert.equal(await languageOf({ update: { version: 1, ran: '0.9.55' } }), 'ko')
  // 0.9.55가 저장한 설정에는 언어가 없다
  assert.equal(await languageOf({ update: { version: 1, ran: '0.9.55' }, [OPTIONS_KEY]: { ...old, shareUsage: true } }), 'ko')
  assert.equal(await languageOf({}), 'auto')
  assert.equal(await languageOf({ update: { version: 1, ran: '0.9.56' } }), 'auto')
})

test('빠진 번역이 없고, 끼워 넣는 값이 두 언어에서 같다', async () => {
  const sources = await sourceNames()
  const used = new Set([...sources.flatMap((name) => keysOf(read(name))), ...pages.flatMap((name) => pageKeys(read(name)))])
  assert.ok(used.size > 1400, `뽑은 글이 너무 적음: ${used.size}`)
  assert.deepEqual([...used].filter((key) => HANGUL.test(key) && !Object.hasOwn(EN, key)), [])
  assert.deepEqual(Object.entries(EN).filter(([key, text]) => holes(key) !== holes(text)).map(([key]) => key), [])
  // 어디에도 없는 원문의 번역은 남겨 두지 않는다. 자료와 상수의 이름은 따옴표 안에 그대로 있다
  const all = sources.map(read).join('\n')
  assert.deepEqual(Object.keys(EN).filter((key) => !used.has(key) && !all.includes(key.split('|')[0])), [])

  const report = new Set(keysOf(read('work-report/report.mjs')))
  const frame = [...read('work-report/template.html').matchAll(/content: "([^"]*[가-힣][^"]*)"/g)].map(([, text]) => text)
  assert.deepEqual([...report, ...frame].filter((key) => HANGUL.test(key) && !Object.hasOwn(REPORT_EN, key)), [])
  assert.deepEqual(Object.entries(REPORT_EN).filter(([key, text]) => holes(key) !== holes(text)).map(([key]) => key), [])
})

test('영어가 없는 글은 한국어로 나오고, 값과 하나·여럿을 맞춰 넣는다', () => {
  english(() => {
    assert.equal(tr`번역하지 않은 글 ${3}개`, '번역하지 않은 글 3개')
    assert.equal(say('번역하지 않은 이름'), '번역하지 않은 이름')
    assert.deepEqual([tr`봇 ${1}개`, tr`봇 ${2}개`], ['1 bot', '2 bots'])
    assert.deepEqual([say('취소', '상태'), tr`취소`], ['Canceled', 'Cancel'])
    assert.deepEqual([limitName('5시간'), limitName('Opus 주간'), limitName('주간')], ['5-hour', 'Opus weekly', 'weekly'])
  })
  assert.deepEqual([tr`봇 ${1}개`, say('취소', '상태'), limitName('5시간')], ['봇 1개', '취소', '5시간'])
})

test('봇 지침: 예시 문안만 언어를 따르고, 구간 제목과 guides.json 문안은 그대로다', () => {
  const numbers = { warn5h: 80, warnWeekly: 90, workerLimit: 3 }
  const sample = english(() => guideText('팀원', numbers))
  assert.ok(sample.startsWith('## 사무실 지침(팀원)'))
  assert.ok(!HANGUL.test(sample.replace('## 사무실 지침(팀원)', '').replace('[항목 #N에 이어서]', '')), sample)
  const own = { ...numbers, sections: [{ title: '보고', chief: ['가'], member: ['진행 상황과 결과는 사용자에게 직접 보고함'] }] }
  assert.equal(english(() => guideText('팀원', own)), guideText('팀원', own))
})
