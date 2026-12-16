// 0.9.0 다른 컴퓨터의 봇과 이 컴퓨터의 봇을 짝짓는다. 복구 대상 고르기와 동기화가 함께 쓴다.
// 두 컴퓨터의 봇 이름은 맨 앞 말머리만 다를 수 있다(예: `[1팀] 개발팀장`과 `[2팀] 개발팀장`).

/** 맨 앞 말머리 `[...]`를 뺀 이름 */
export function stripTag(name: string): string {
  return name.replace(/^\s*\[[^\]]*\]\s*/, '').trim()
}

/**
 * 추천 대상. 이름이 똑같은 봇이 먼저, 없으면 말머리를 뺀 이름이 같은 봇.
 * 후보가 둘 이상이면 고르지 않는다(null). 추천일 뿐 주인이 확인해야 실행한다
 */
export function recommendTarget(source: string, localNames: string[]): string | null {
  if (localNames.includes(source)) return source
  const bare = stripTag(source)
  if (!bare) return null
  const found = localNames.filter((name) => stripTag(name) === bare)
  return found.length === 1 ? found[0] : null
}

export type BotMode = 'append' | 'overwrite' | 'new' | 'skip'

/** 백업의 봇 하나를 어떻게 복구할지 */
export type BotChoice = { source: string; mode: BotMode; target: string | null; newName: string | null }

export const MODE_LABEL: Record<BotMode, string> = {
  append: '이어쓰기',
  overwrite: '덮어쓰기',
  new: '새 봇 만들기',
  skip: '복구하지 않음'
}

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
      problems.push(`「${source}」을 어떻게 복구할지 골라 주세요.`)
      continue
    }
    if (c.mode === 'append' || c.mode === 'overwrite') {
      if (!c.target) problems.push(`「${source}」의 ${MODE_LABEL[c.mode]} 대상 봇을 골라 주세요.`)
      else if (!localNames.includes(c.target)) problems.push(`「${c.target}」은 이 컴퓨터의 봇이 아닙니다.`)
      else if (taken.has(c.target)) problems.push(`「${taken.get(c.target)}」과 「${source}」이 같은 봇 「${c.target}」을 대상으로 골랐습니다. 하나만 고를 수 있습니다.`)
      else taken.set(c.target, source)
    } else if (c.mode === 'new') {
      const name = (c.newName ?? '').trim()
      if (!name) problems.push(`「${source}」으로 만들 새 봇의 이름을 적어 주세요.`)
      else if (known.has(name.toLowerCase())) problems.push(`「${name}」은 이 컴퓨터나 연결된 컴퓨터에 이미 있는 이름입니다. 다른 이름을 적어 주세요.`)
      else if (newNames.has(name.toLowerCase())) problems.push(`새 봇 이름 「${name}」을 두 번 골랐습니다.`)
      else newNames.set(name.toLowerCase(), source)
    }
  }
  for (const c of choices) if (!sources.includes(c.source)) problems.push(`백업에 없는 봇입니다: ${c.source}`)
  return problems
}

/** 글 안에 적힌 봇 자기 이름을 대상 이름으로. 이름이 같으면 그대로 */
export function renameSelf(text: string, from: string, to: string): string {
  if (!from || from === to) return text
  return text.split(from).join(to)
}
