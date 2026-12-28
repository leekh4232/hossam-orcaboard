// 비밀값 거르기. 이 컴퓨터 밖으로 나가는 자료(백업, 연결된 컴퓨터가 읽는 기록)와 비교 화면이 모두 여기를 거친다.
// 애매하면 거르는 쪽을 고른다. 뺀 곳은 부르는 쪽이 화면에 알리고, 복원은 뺀 자리로 지금 값을 덮지 않는다(restore.ts).

/** 값만 뺀 자리(도구 명령·주소) */
export const HIDDEN = '<값 뺌>'
/** 줄을 통째로 뺀 자리(스킬 스크립트, 비교 화면) */
export const HIDDEN_LINE = '<비밀값처럼 보여 뺀 줄>'

const splitLines = (text: string) => text.split(/\r\n?|\n/)

// ── 값의 모양 ──────────────────────────────────────────────

/** 이름이 없어도 비밀값으로 보는 모양 */
const SECRET_SHAPE = [
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\b(glpat|xapp)-[A-Za-z0-9_-]{16,}/,
  /\b(hf|npm|whsec|(?:sk|rk|pk)_(?:live|test))_[A-Za-z0-9]{16,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bya29\.[A-Za-z0-9_-]{20,}/,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/,
  /\bbearer\s+(?=[\w.~+/-]*\d)[\w.~+/-]{16,}/i,
  // 주소: 사용자 정보, 받는 주소 자체가 열쇠인 웹훅, 쿼리의 키
  /:\/\/[^\s/:@]*:[^\s/@]+@/,
  /:\/\/[^\s/:@]{20,}@/,
  /hooks\.slack\.com\/(?:services|workflows|triggers)\/\S{16,}/i,
  /discord(?:app)?\.com\/api\/webhooks\/\d+\/\S{16,}/i,
  /:\/\/\S{0,2000}[?&#][\w.-]*(?:key|sig|signature|auth|credential)=[^\s&<${%*]{6,}/i
]

/** 이름을 알아보지 못해도(다른 언어 등) 열쇠처럼 보이는 긴 값(0.9.55). 경로·주소·해시(16진수, sha512-)는 뺌 */
function hasRandomValue(line: string): boolean {
  for (const m of line.matchAll(/(?<![\w./\\:@#%+-])(?!sha\d+-)[\w+-]{20,}(?![\w./\\:@%+-]*[/\\@])/g)) {
    const v = m[0]
    if (line.slice(0, m.index).endsWith('base64,') || !/[A-Z]/.test(v) || !/[a-z]/.test(v)) continue
    if ((v.match(/[A-Za-z]\d|\d[A-Za-z]/g) ?? []).length >= 3) return true
  }
  return false
}

/** 비밀값이 아니라 채워 넣을 자리(환경 변수, <토큰>, ***) */
const PLACEHOLDER = /^["'`]?(?:<값 뺌>|\$\{[A-Za-z_]\w*\}|\$[A-Z_]+|%[A-Z_]+%|\{\{[^{}]*\}\}|<[^<>\d]*>|\*{3,}|\.{3,}|[xX]{4,}|YOUR[_-][A-Z_-]+)["'`]?$/

const hasDigitAndLetter = (v: string) => /\d/.test(v) && /[a-z]/i.test(v)
const looksRandom = (v: string) => (v.length >= 6 && hasDigitAndLetter(v)) || /^\w{20,}$/.test(v)

/** 비밀값의 이름 뒤에 오지만 값이 아닌 코드: 환경 변수·함수·설정에서 읽기, 자료형, 자리 표시. 조금이라도 애매하면 false */
function isCode(rest: string): boolean {
  let v = rest.replace(/^[=>\s]+/, '').replace(/\s+(?:#|\/\/)[^"'`\d]*$/, '').trim()
  // 바깥 괄호를 닫는 글자와 쉼표는 값이 아님
  const count = (chars: RegExp) => (v.match(chars) ?? []).length
  while (/[;,]$/.test(v) || (/[)\]}]$/.test(v) && count(/[)\]}]/g) > count(/[([{]/g))) v = v.slice(0, -1).trimEnd()
  if (PLACEHOLDER.test(v.replace(/^(?:Bearer|Basic)\s+/i, ''))) return true
  if (/^(?:api_?key|(?:access_)?token|password|secret)$/i.test(v)) return true
  if (/^(?:string|boolean|unknown|undefined|Optional\[str\]|str \| None)(?![\w])[^"'`\d]*$/i.test(v)) return true
  if (/^[fbr]?(["'`])(?:(?:Bearer|Basic|token)\s+)?\$?\{[A-Za-z_.]+\}\1$/i.test(v)) return true
  if (/^(["'`])(?:Bearer|Basic|token) \1\s*\+\s*[A-Za-z_.]+$/i.test(v)) return true
  // 따옴표 글은 환경 변수나 키의 이름 하나만 받음. 기본값으로 적은 비밀값이 새지 않게
  const expr = v.replace(/(["'`])(?:[A-Z_]+|[a-z_-]*(?:key|token|secret|password|cookie)[a-z_-]*)\1/, '_')
  if (!/^(?:await |new )?[A-Za-z_$]+(?:\??\.[A-Za-z_$]+|\[[A-Za-z_]+\]|\([A-Za-z_\s.,=]*\))+!?(?:\s*(?:\|\||\?\?|or)\s*(?:''|""|None|null|undefined))?$/.test(expr)) return false
  return /[[(]/.test(expr) || /^(?:os|sys|self|this|process|config|settings|args|options|opts|env|request|req|ctx|params|state)\./.test(expr)
}

// ── 이름이 붙은 값 ───────────────────────────────────────────

/** 영어 이름=값·이름: 값 */
const ASSIGNED = /(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|bearer|authorization|private[_-]?key|client[_-]?secret|cookie|session[_-]?id)["']?\s*[:=]\s*(?=\S{6,})/gi

/** 한국어 이름과 띄어 쓴 영어 이름 */
const NAMED =
  /(비밀\s?번호|비번|암호|패스워드|패스코드|(?:비밀|시크릿|API|액세스|엑세스|접근|접속|인증|개인|보안|서비스)\s?키|시크릿|인증\s?(?:번호|코드)|토큰|\b(?:api|access|secret|private|auth)\s(?:key|token)\b|\bpass(?:word|code|phrase)\b)["'`*_]*(?:\s?\([^)]{0,60}\))?["'`*_]*(?:(?:은|는|이|가)?\s*([:=：＝→|]+|[-=]>)\s*|(은|는|이|가)\s+|\s+(is)\s+|\s+)/gi

/** 이름 뒤에 흔히 오지만 비밀값이 아닌 낱말: 방식·앱·모델 이름, 경로, 환경 변수 이름, 날짜, 버전 */
const ORDINARY = [
  /^(?:1password|keychain|oauth-?\d?(?:\.\d)?|sha-?(?:1|224|256|384|512)|aes-?(?:128|192|256)[\w-]*|[hre]s(?:256|384|512)|utf-?\d+|base(?:32|58|64)|ed25519|rsa-?\d{4}|argon2\w*|pbkdf2)$/i,
  /^(?:none|null|true|false|undefined|n\/a|tbd|todo|required|optional)$/i,
  /^(?:claude|gpt|gemini|codex|opus|sonnet|haiku)-/i,
  /^(?:[a-z][a-z0-9+.-]*:\/\/|~?\/[\w.-]+\/|\.{1,2}\/|[a-z]:\\|\.env)/i,
  /^[A-Z]+(?:_[A-Z]+)+$/,
  /^(?:\d{4}-\d\d-\d\d|v?\d+(?:\.\d+)+)$/i
]

/** 이름 뒤의 글(rest)이 값으로 시작하는지. 「비밀번호는 묻지 않음」, 「토큰은 1Password에 보관」 같은 글은 값이 아님 */
function startsWithValue(name: string, mark: string, particle: string, rest: string): boolean {
  const found = /^["'`*]*((?!["'`])[!-~]+?(?=["'`]|[^!-~]|$))/.exec(rest)
  if (!found) return false
  const v = found[1].replace(/["'`*,.;|)\]}]+$/, '')
  if (PLACEHOLDER.test(v) || isCode(rest) || ORDINARY.some((re) => re.test(v))) return false
  const after = rest.slice(found[0].length)
  // 「토큰」은 AI 사용량의 단위이기도 해서 숫자만 있으면 값으로 보지 않음
  const isToken = /토큰|token/i.test(name)
  const strong = (looksRandom(v) && !(isToken && (v.length < 8 || /^[\d.,]+[km]?$/i.test(v)))) || (v.length >= 6 && /[a-z]/i.test(v) && /[!@#$%^&*?~+]/.test(v))
  if (strong) return !/^[가-힣]/.test(after) || /^(?:을|를|로|으로|이|가|은|는|이?라|이?고|이며|입니다|이다|임|이?에요|예요|이?야|다)(?![가-힣])/.test(after)
  const alone = found[1] !== v || /^\s*(?:$|["'`,.;|)(]|(?:입니다|이다|임|이고|이며|이에요|예요|이?야|다)(?![가-힣]))/.test(after)
  if (isToken || !alone || v.length < 4 || mark.includes('|')) return false
  return /^\d+$/.test(v) || (/^[!-~]+$/.test(v) && /\w{4}/.test(v) && Boolean(mark || particle))
}

/** --api-key 같은 인자 이름. --key-file·--max-tokens처럼 값이 비밀이 아닌 것은 뺌 */
function isSecretFlag(flag: string): boolean {
  if (flag === '-H') return true
  if (!/^--?[A-Za-z]{2}/.test(flag)) return false
  const words = flag.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().split(/[-_]+/).filter(Boolean)
  if (/^(?:file|path|dir|env|name|id|type|url)$/.test(words.at(-1) ?? '')) return false
  return words.some((w) => /^(?:api)?key$|^(?:token|secret|password|passwd|passphrase|pwd|pass|pat|auth|authorization|bearer|credentials?|cookie|session|headers?|signature)$/.test(w))
}

/** 글 속의 `--api-key 값`과 `"--api-key", "값"` */
function hasFlagValue(line: string): boolean {
  for (const [, flag, value] of line.matchAll(/(?<![\w-])(--?[A-Za-z][\w-]{0,60})["'`]?[\s,]+["'`]?([^\s"'`,]+)/g)) {
    if (!isSecretFlag(flag) || value.startsWith('-') || PLACEHOLDER.test(value) || ORDINARY.some((re) => re.test(value))) continue
    if (looksRandom(value) || (/pass|pwd/i.test(flag) && /^[!-~]{6,}$/.test(value))) return true
  }
  return false
}

/** 이름 뒤로 살펴보는 글자 수. 압축한 코드처럼 아주 긴 한 줄에서 느려지지 않게 하며, 더 길면 코드인지 가리지 않고 거름 */
const LOOK = 400

/** codeToo면 코드로 보여 남기는 줄도 비밀값으로 봄(0.9.47까지의 백업이 뺐을 수 있는 줄을 찾을 때) */
function isSecretLine(line: string, codeToo = false): boolean {
  if (SECRET_SHAPE.some((re) => re.test(line)) || hasFlagValue(line) || hasRandomValue(line)) return true
  const restOf = (m: RegExpExecArray) => line.slice(m.index + m[0].length, m.index + m[0].length + LOOK)
  for (const m of line.matchAll(ASSIGNED)) {
    const rest = restOf(m)
    if (codeToo || rest.length === LOOK || !isCode(rest)) return true
  }
  for (const m of line.matchAll(NAMED)) if (startsWithValue(m[1], m[2] ?? '', m[3] ?? m[4] ?? '', restOf(m))) return true
  return false
}

// ── 글 ────────────────────────────────────────────────────

export type Cleaned = { text: string; removed: number }

/** 줄바꿈을 LF로 맞추고 비밀값처럼 보이는 줄을 뺌. mark면 뺀 자리에 표시를 남김(어디를 채울지 알게) */
export function cleanText(text: string, mark = false): Cleaned {
  let removed = 0
  const kept = splitLines(text).flatMap((line) => {
    if (!isSecretLine(line)) return [line]
    removed++
    return mark ? [HIDDEN_LINE] : []
  })
  return { text: kept.join('\n'), removed }
}

/** JSON 값 안의 글마다 비밀값 줄을 뺌. 목록에서는 빈 자리를 남기지 않음 */
function cleanValue(value: unknown, name: string, removed: { n: number }): unknown {
  if (typeof value === 'string') {
    if (name && isSecretLine(`${name}: ${value}`) && !isSecretLine(value)) {
      removed.n++
      return ''
    }
    const c = cleanText(value)
    removed.n += c.removed
    return c.removed > 0 ? c.text : value
  }
  if (Array.isArray(value)) return value.map((v) => [v, cleanValue(v, '', removed)]).filter(([before, after]) => after !== '' || before === '').map(([, after]) => after)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanValue(v, k, removed)]))
  return value
}

/** guides.json처럼 JSON인 글. 뺄 것이 없으면 원문 그대로, JSON이 아니면 줄 단위로 거름 */
export function cleanJson(text: string): Cleaned {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return cleanText(text)
  }
  const removed = { n: 0 }
  const next = cleanValue(value, '', removed)
  return { text: removed.n > 0 ? `${JSON.stringify(next, null, 2)}\n` : text, removed: removed.n }
}

// ── 주소와 명령 ───────────────────────────────────────────────

/** 주소에서 사용자·토큰 부분과 쿼리를 뺌. 주소가 아니면 그대로 */
export function stripCredentials(url: string): string {
  return url
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]*:(?!\d+(?:[/?#]|$))[^\s]*@/i, '$1')
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/\s?#]*@/i, '$1')
    .replace(/^([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)\?[^\s#]*/i, '$1')
}

/** 주소 경로의 한 칸이 열쇠처럼 보이는지. v1, mcp2처럼 짧은 이름은 아님 */
function isSecretSegment(segment: string, before: string): boolean {
  if (!segment || segment === HIDDEN) return false
  if (/^(?:key|apikey|api-key|token|secret|password)$/i.test(before)) return true
  if (/^[A-Za-z]{20,}$/.test(segment)) return true
  return hasDigitAndLetter(segment) && !/^(?:v\d+\w{0,6}|[a-z]{2,}[-_.]?\d{1,2}|[a-z]+(?:-[a-z]+)+-?\d{0,2})$/i.test(segment)
}

/** 도구 주소. 사용자 정보·쿼리·# 뒤를 빼고, 열쇠처럼 보이는 경로 칸을 가림 */
export function cleanUrl(url: string): Cleaned {
  const [, scheme, tail] = /^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i.exec(url.trim()) ?? []
  if (scheme === undefined) return { text: url, removed: 0 }
  const plain = stripCredentials(scheme + tail)
  const [host, ...path] = plain.slice(scheme.length).replace(/#.*$/, '').split('/')
  let removed = (/@/.test(tail) && !plain.endsWith(tail.replace(/[?#].*$/, '')) ? 1 : 0) + (/[?#]./.test(tail) ? 1 : 0)
  const parts = path.map((segment, i) => {
    if (!isSecretSegment(segment, path[i - 1] ?? '')) return segment
    removed++
    return HIDDEN
  })
  return { text: scheme + [host, ...parts].join('/'), removed }
}

/** 명령의 낱말. 따옴표로 묶은 값과 이미 가린 자리는 하나로 */
const WORDS = /(?:<값 뺌>|[^\s"']|"[^"]*"|'[^']*'|["'])+/g

/**
 * 도구 명령. `--api-key 값`, `--token=값`, `NAME=값`, 열쇠처럼 보이는 인자의 값을 가리고 이름은 남김.
 * 명령에 섞인 환경 변수(`env A=1 cmd`)는 무엇이든 값을 뺌(MCP env 값은 담지 않음)
 */
export function cleanCommand(command: string, args: string[] = []): Cleaned {
  let removed = 0
  const hide = () => {
    removed++
    return HIDDEN
  }
  let flag = false
  const words = [...(command.match(WORDS) ?? []), ...args].map((word) => {
    const value = flag
    flag = false
    const bare = word.replace(/^["']|["']$/g, '')
    if (bare === HIDDEN) return word
    if (value && !/^--|^-[A-Za-z]$/.test(bare)) return hide()
    const [, name, assigned] = /^(-{0,2}[A-Za-z_][\w-]*)=(.*)$/s.exec(bare) ?? []
    if (name !== undefined) {
      if (assigned === HIDDEN || assigned === '') return word
      if (!name.startsWith('-') || isSecretFlag(name) || isSecretWord(assigned)) return `${name}=${hide()}`
      return word
    }
    if (isSecretFlag(bare)) {
      flag = true
      return word
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(bare)) {
      const c = cleanUrl(bare)
      removed += c.removed
      return c.text
    }
    return isSecretWord(bare) ? hide() : word
  })
  return { text: words.join(' '), removed }
}

/** 이름 없이 놓인 인자가 열쇠처럼 보이는지. 경로와 패키지 이름(@a/b@1.2.3)은 아님 */
function isSecretWord(word: string): boolean {
  if (isSecretLine(word)) return true
  if (/[\\/@]/.test(word) || word.length < 16) return false
  return (word.match(/[a-z]\d|\d[a-z]/gi) ?? []).length >= 3 || /^[\da-f-]{32,36}$/i.test(word)
}

// ── 복원 ───────────────────────────────────────────────────

const withoutMarks = (text: string) => splitLines(text).filter((line) => line !== HIDDEN_LINE)

/** 백업의 글이 지금 글에서 removed줄만 뺀 것인지. 어느 버전의 규칙으로 뺐는지와 관계없이 맞음 */
export function isSameButRemoved(local: string, incoming: string, removed: number): boolean {
  const want = withoutMarks(incoming)
  const have = splitLines(local)
  let i = 0
  for (const line of have) if (line === want[i]) i++
  return i === want.length && have.length - want.length === removed
}

/** 백업을 만들 때 빠졌을 수 있는 줄 */
export const mayBeRemoved = (line: string) => isSecretLine(line, true)

/** 줄이 빠진 백업 글에 지금 글의 비밀값 줄을 앞 줄을 기준으로 제자리에 넣음. kept는 넣은 줄 수 */
export function keepSecrets(local: string, incoming: string): { text: string; kept: number } {
  const out = withoutMarks(incoming)
  let at = 0
  let kept = 0
  for (const line of splitLines(local)) {
    // 빈 줄은 어디에나 있어 바로 다음 줄일 때만 맞춤
    const found = line.trim() ? out.indexOf(line, at) : out[at] === line ? at : -1
    if (found >= 0) at = found + 1
    else if (mayBeRemoved(line) && !out.includes(line)) {
      out.splice(at++, 0, line)
      kept++
    }
  }
  return { text: out.join('\n'), kept }
}
