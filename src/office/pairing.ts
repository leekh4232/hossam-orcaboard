// 0.9.0 다른 컴퓨터의 봇과 이 컴퓨터의 봇을 짝짓는다. 복구 대상 고르기가 쓴다.
// 0.9.5부터 이름을 잘라 비교하지 않는다. 이름이 다른 봇은 주인이 직접 고른다.

/**
 * 추천 대상. 이름이 똑같은 봇만. 없으면 고르지 않는다(null). 추천일 뿐 주인이 확인해야 실행한다
 */
import { tr, words } from '../../panel/i18n.js'
export function recommendTarget(source: string, localNames: string[]): string | null {
  return localNames.includes(source) ? source : null
}

export type BotMode = 'append' | 'overwrite' | 'new' | 'skip'

/** 백업의 봇 하나를 어떻게 복구할지 */
export type BotChoice = { source: string; mode: BotMode; target: string | null; newName: string | null }

export const MODE_LABEL: Record<BotMode, string> = words({
  append: '이어쓰기',
  overwrite: '덮어쓰기',
  new: '새 봇 만들기',
  skip: '복구하지 않음'
})

/** 추천으로 미리 고른 값. 추천 대상이 있으면 이어쓰기, 없으면 복구하지 않음 */
export function defaultChoices(sources: string[], localNames: string[]): BotChoice[] {
  return sources.map((source) => {
    const target = recommendTarget(source, localNames)
    return { source, mode: target ? 'append' : 'skip', target, newName: null }
  })
}

/**
 * 고른 값의 문제. 없으면 빈 목록.
 * - 이어쓰기·덮어쓰기는 이 컴퓨터의 봇을 대상으로 골라야 하고, 둘이 같은 봇을 고르면 막음
 * - 새 봇은 이름을 받아야 하고, 이 컴퓨터나 연결된 컴퓨터에 같은 이름이 있으면 막음
 */
export function choiceProblems(choices: BotChoice[], sources: string[], localNames: string[], allNames: string[]): string[] {
  const problems: string[] = []
  const bySource = new Map(choices.map((c) => [c.source, c]))
  const taken = new Map<string, string>()
  const newNames = new Map<string, string>()
  const known = new Set(allNames.map((n) => n.trim().toLowerCase()))
  for (const source of sources) {
    const c = bySource.get(source)
    if (!c) {
      problems.push(tr`「${source}」을 어떻게 복구할지 골라 주세요.`)
      continue
    }
    if (c.mode === 'append' || c.mode === 'overwrite') {
      if (!c.target) problems.push(tr`「${source}」의 ${MODE_LABEL[c.mode]} 대상 봇을 골라 주세요.`)
      else if (!localNames.includes(c.target)) problems.push(tr`「${c.target}」은 이 컴퓨터의 봇이 아닙니다.`)
      else if (taken.has(c.target)) problems.push(tr`「${taken.get(c.target)}」과 「${source}」이 같은 봇 「${c.target}」을 대상으로 골랐습니다. 하나만 고를 수 있습니다.`)
      else taken.set(c.target, source)
    } else if (c.mode === 'new') {
      const name = (c.newName ?? '').trim()
      if (!name) problems.push(tr`「${source}」으로 만들 새 봇의 이름을 적어 주세요.`)
      else if (known.has(name.toLowerCase())) problems.push(tr`「${name}」은 이 컴퓨터나 연결된 컴퓨터에 이미 있는 이름입니다. 다른 이름을 적어 주세요.`)
      else if (newNames.has(name.toLowerCase())) problems.push(tr`새 봇 이름 「${name}」을 두 번 골랐습니다.`)
      else newNames.set(name.toLowerCase(), source)
    }
  }
  for (const c of choices) if (!sources.includes(c.source)) problems.push(tr`백업에 없는 봇입니다: ${c.source}`)
  return problems
}

/** 이름 바로 뒤에 붙어도 이름이 끝난 것으로 보는 말 */
const PARTICLES =
  '(?:님|께서는|께서|에게서|에게|한테|으로서|으로써|으로|로서|로써|로|에서|에는|에도|에|이라고|라고|이라는|라는|이라면|라면|이라|이랑|랑|이나|나|이며|며|이고|이다|입니다|이|가|은|는|을|를|의|와|과|도|만|께|까지|부터|처럼|보다|마다|조차|밖에)'
const WORD = '[\\p{L}\\p{N}_]'

/**
 * 글 안에 적힌 봇 자기 이름을 대상 이름으로. 이름이 같으면 그대로.
 * 다른 낱말의 일부(「조교」와 「조교장」·조교_v2·조교-2)는 바꾸지 않고, 뒤에 조사가 붙은 것은 바꿈
 */
export function renameSelf(text: string, from: string, to: string): string {
  if (!from || from === to) return text
  const name = from.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  const before = new RegExp(`^${WORD}`, 'u').test(from) ? `(?<!${WORD}|${WORD}-)` : ''
  const after = new RegExp(`${WORD}$`, 'u').test(from) ? `(?=${PARTICLES}{0,3}(?!${WORD}|-${WORD}))` : ''
  return text.replace(new RegExp(`${before}${name}${after}`, 'gu'), () => to)
}
