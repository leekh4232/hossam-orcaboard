// 0.9.40 총괄 팀장의 조직 직접 설정. 터미널 명령(src/orgctl.mjs)과 조직 탭의 다른 컴퓨터 봇 화면이 함께 쓴다.
// - 바꾸는 것은 역할(팀원·지침 빼기), 하는 일, SOUL.md 구간 밖 글, 모델·강도뿐이다. 쓰기는 봇 상세의 저장(bot.save)과 같은 함수로만 한다
// - 총괄 팀장 역할은 새로 주지도, 지금 총괄 팀장에게서 빼지도 않는다(권한을 스스로 넓히지 못하게). 그 일은 주인이 조직 탭에서 한다
// - 다른 컴퓨터 봇은 그 컴퓨터에 요청 줄을 남기고(src/orgremote.ts), 받은 컴퓨터가 자기 봇 목록과 파일을 다시 확인한 뒤 쓴다
import { computerName } from '../board'
import { ASK_TTL_MS, ASK_WAIT_MS, STATE_STALE_MS } from '../remotereapply'
import {
  doneBody,
  latestOrgState,
  ORG_ASK_TAG,
  ORG_DONE_TAG,
  orgSetOf,
  orgStateLines,
  packetsFor,
  packLines,
  parseAskBody,
  parseDoneBody,
  type OrgAskBody,
  type OrgBase,
  type OrgBot,
  type OrgDoneBody,
  type OrgSet,
  type OrgState,
  type Packet
} from '../orgremote'
import { RESET } from './changes'
import { roleFromGuide, type RawBot } from './org'
import type { BotSave, BotSaveResult, OrgAsk, OrgPreview, OrgRow, Outcome, SoulRole } from './protocol'
import { cleanText } from './secrets'
import { blockText, compactDiff, diffLines, hashText, setSoulPurpose, soulPurpose } from './soul'
import { say, tr } from '../../panel/i18n.js'

const PLAN_TTL_MS = 10 * 60_000
const KEEP_ASKS = 20
const HERE = '이 컴퓨터'
const NO_GUIDES = '지침 문안 파일(guides.json)이 없어 일반 예시 문안이 들어갑니다.'

/** 이 컴퓨터 봇의 지금 값 */
export type OrgNow = OrgBot & { raw: RawBot; soul: string }

export type OrgControlDeps = {
  now: () => number
  /** 요청·미리보기 번호. `o-`와 16자리 16진수 */
  newId: () => string
  /** 이 설치의 번호(지침 다시 적용과 같은 것) */
  selfId: () => Promise<string>
  log: (line: string) => void
  /** 그 서버에 이 플러그인이 남긴 기록 줄. 읽지 못하면 throw */
  logLines: (on: string) => Promise<string[]>
  bots: () => Promise<RawBot[]>
  local: () => Promise<OrgNow[]>
  chats: (botId: string) => Promise<{ id: string; closed?: boolean }[]>
  /** receive는 다른 컴퓨터의 조직 변경 받기 설정, guides는 지침 문안 파일이 있는지 */
  settings: () => Promise<{ receive: boolean; guides: boolean }>
  /** 저장하면 될 SOUL.md 글. 저장할 수 없으면 throw */
  composeSoul: (now: OrgNow, set: OrgSet) => Promise<string>
  modelProblem: (agent: string, model: string | null, effort: string | null) => Promise<string | null>
  save: (input: BotSave) => Promise<BotSaveResult>
  notify: (title: string, body: string) => unknown
  /** 상태 줄을 바뀌었을 때와 가끔만 남김 */
  publish: (key: string, lines: () => string[] | null) => Promise<void>
  storage: { get: (key: string) => Promise<unknown>; set: (key: string, value: { version: 1; ids: string[] }) => Promise<unknown> }
}

type Plan = { at: number; raw: RawBot; base: OrgBase; set: OrgSet; to: string | null }
type Sent = OrgAsk & { on: string; to: string; botId: string }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const placeOf = (raw: RawBot) => (raw.server ? computerName(raw.server.name) : null)
const showRole = (role: OrgBot['role']) => (role === 'broken' ? tr`지침 구간 표시가 깨짐` : say(roleFromGuide(role) ?? '모름'))

function roleRefusal(now: OrgBot['role'], want: OrgSet['role']): string | null {
  return want !== null && roleFromGuide(now) === '총괄 팀장' ? tr`총괄 팀장의 역할은 이 방법으로 바꾸지 않습니다. 사용자가 그 컴퓨터의 조직 탭에서 바꿉니다.` : null
}

export function createOrgControl(deps: OrgControlDeps) {
  const plans = new Map<string, Plan>()
  const asks = new Map<string, Sent>()
  /** 서버(--environment 값) → 마지막으로 읽은 상태 줄 */
  const states = new Map<string, OrgState>()
  /** 다른 컴퓨터 봇 id → 요청해서 받은 SOUL.md. worker 메모리에만 둔다 */
  const souls = new Map<string, string>()

  // ── 요청자 ────────────────────────────────────────────

  /**
   * 명령을 부른 대화가 이 컴퓨터 총괄 팀장 봇의 열린 대화인지 Orca에 물어 확인한다.
   * 세션 번호는 비밀값이 아니라서, 같은 사용자 계정의 다른 프로그램이 그 번호를 적어 보내면 가려내지 못한다
   */
  const requireChief = async (session: unknown): Promise<OrgNow> => {
    const chiefs = (await deps.local()).filter((b) => b.role === '총괄 팀장')
    if (chiefs.length !== 1) throw new Error(tr`이 컴퓨터의 총괄 팀장 봇이 ${chiefs.length}명이라 요청을 받지 않습니다. 한 명이어야 합니다.`)
    const [chief] = chiefs
    const chats = typeof session === 'string' && session ? await deps.chats(chief.id) : []
    if (!chats.some((c) => c.id === session && c.closed !== true)) throw new Error(tr`이 컴퓨터의 총괄 팀장 봇이 자기 대화에서 부른 명령만 받습니다.`)
    return chief
  }

  // ── 보기 ──────────────────────────────────────────────

  const stateOf = (raw: RawBot) => {
    const state = raw.server ? states.get(raw.server.on) : undefined
    return { state, bot: state?.bots.find((b) => b.id === raw.id) }
  }

  const rowOf = (raw: RawBot, local: OrgNow[]): OrgRow => {
    const here = raw.server ? undefined : local.find((b) => b.id === raw.id)
    const bot = here ?? stateOf(raw).bot
    return {
      id: raw.id,
      name: raw.name,
      computer: placeOf(raw),
      agent: raw.agent,
      role: bot ? showRole(bot.role) : null,
      purpose: here ? soulPurpose(here.soul) : (raw.specialty ?? ''),
      model: bot?.model ?? null,
      effort: bot?.effort ?? null,
      hash: bot?.hash ?? null,
      note: bot ? '' : raw.server ? tr`그 컴퓨터의 상태를 받지 못함(연결 안 됨, 0.9.39 이하, 켠 지 1분이 안 됨)` : tr`SOUL.md를 읽지 못함`
    }
  }

  const list = async (): Promise<OrgRow[]> => {
    const [bots, local] = await Promise.all([deps.bots(), deps.local()])
    return bots.map((raw) => rowOf(raw, local))
  }

  /** id나 이름이 같은 봇, 없으면 이름에 그 글이 든 봇. 둘 이상이면 고르지 않는다 */
  const find = async (ref: unknown, computer: unknown): Promise<RawBot> => {
    if (typeof ref !== 'string' || !ref.trim()) throw new Error(tr`봇 이름이나 id를 적어 주세요.`)
    const all = (await deps.bots()).filter((b) => computer == null || (placeOf(b) ?? HERE) === computer || (!b.server && computer === say(HERE)) || b.server?.name === computer)
    const exact = all.filter((b) => b.id === ref || b.name === ref)
    const found = exact.length > 0 ? exact : all.filter((b) => b.name.includes(ref))
    if (found.length === 1) return found[0]
    if (found.length === 0) throw new Error(tr`봇을 찾지 못했습니다: ${ref}`)
    throw new Error(tr`여러 봇이 맞습니다. id로 골라 주세요: ${found.map((b) => `${b.name}(${placeOf(b) ?? say(HERE)}, ${b.id})`).join(', ')}`)
  }

  // ── 다른 컴퓨터 ──────────────────────────────────────────

  /** 그 서버의 기록을 읽어 상태와 기다리는 요청의 결과를 반영한다. 이 컴퓨터로 온 요청을 돌려준다 */
  const scan = async (on: string, lines: string[]): Promise<Packet[]> => {
    const me = await deps.selfId()
    const state = latestOrgState(lines) ?? states.get(on)
    if (!state) return []
    states.set(on, state)
    for (const packet of packetsFor(lines, ORG_DONE_TAG, state.self, me)) {
      const ask = asks.get(packet.id)
      // 기다리는 시간을 넘겨 온 결과도 받는다
      if (!ask || !['sent', 'timeout'].includes(ask.state) || ask.on !== on || ask.to !== packet.from) continue
      const done = parseDoneBody(packet.value) ?? doneBody('invalid')
      if (done.soul !== null) souls.set(ask.botId, done.soul)
      Object.assign(ask, done)
    }
    return packetsFor(lines, ORG_ASK_TAG, state.self, me)
  }

  /** 요청을 보낼 수 있는 그 컴퓨터의 지금 상태. 보낼 수 없으면 까닭을 던진다 */
  const reach = async (raw: RawBot): Promise<{ state: OrgState; bot: OrgBot }> => {
    const { on } = raw.server!
    const computer = placeOf(raw)
    const lines = await deps.logLines(on).catch(() => {
      throw new Error(tr`${computer}의 기록을 읽지 못했습니다(연결 안 됨).`)
    })
    await scan(on, lines)
    const { state, bot } = stateOf(raw)
    if (!state) throw new Error(tr`${computer}의 상태가 없습니다. 그 컴퓨터에 OrcaBoard 0.9.40 이상이 켜져 있어야 합니다. 방금 켰다면 1분 뒤 다시 해 주세요.`)
    if (!state.reads.includes(await deps.selfId())) throw new Error(tr`${computer}가 이 컴퓨터의 기록을 읽지 못해 요청이 닿지 않습니다(한쪽 연결). 방금 켰다면 1분 뒤 다시 해 주세요.`)
    if (!state.receive) throw new Error(tr`${computer}에서 「다른 컴퓨터의 조직 변경 받기」 설정이 꺼져 있습니다.`)
    if (!bot) throw new Error(tr`${computer}가 남긴 상태에 없는 봇입니다. 잠시 뒤 다시 해 주세요.`)
    return { state, bot }
  }

  const askView = ({ on: _on, to: _to, botId: _botId, ...view }: Sent): OrgAsk => view

  const send = async (raw: RawBot, to: string, body: OrgAskBody): Promise<OrgAsk> => {
    const id = deps.newId()
    const at = deps.now()
    const lines = packLines(ORG_ASK_TAG, { id, at, from: await deps.selfId(), to }, body)
    if (!lines) throw new Error(tr`글이 너무 길어 보내지 않았습니다.`)
    for (const line of lines) deps.log(line)
    const ask: Sent = { id, kind: body.kind, bot: raw.name, computer: placeOf(raw)!, at, state: 'sent', outcomes: [], soul: null, on: raw.server!.on, to, botId: raw.id }
    asks.set(id, ask)
    for (const old of [...asks.keys()].slice(0, Math.max(0, asks.size - KEEP_ASKS))) asks.delete(old)
    return askView(ask)
  }

  /** 보낸 요청과 결과(최근 것부터). 기다리는 요청이 있으면 그 컴퓨터의 기록을 다시 읽는다 */
  const sentAsks = async (): Promise<OrgAsk[]> => {
    const waiting = new Set([...asks.values()].filter((a) => a.state === 'sent').map((a) => a.on))
    await Promise.all([...waiting].map(async (on) => scan(on, await deps.logLines(on).catch(() => []))))
    for (const ask of asks.values()) if (ask.state === 'sent' && deps.now() - ask.at > ASK_WAIT_MS) ask.state = 'timeout'
    return [...asks.values()].reverse().map(askView)
  }

  // ── 미리보기와 적용 ────────────────────────────────────────

  const preview = async (raw: RawBot, set: OrgSet): Promise<OrgPreview> => {
    const problems: string[] = []
    const notes: string[] = []
    let now: OrgBot & { purpose: string }
    let before: string | null
    let after: string | null = null
    let to: string | null = null
    let guides: boolean
    if (raw.server) {
      const { state, bot } = await reach(raw)
      to = state.self
      guides = state.guides
      const known = souls.get(raw.id)
      before = known !== undefined && hashText(known) === bot.hash ? known : null
      now = { ...bot, purpose: before === null ? (raw.specialty ?? '') : soulPurpose(before) }
      if (set.soul !== null && before === null) problems.push(tr`지금 SOUL.md를 보지 않고는 글을 바꾸지 않습니다. 먼저 show --soul로 그 컴퓨터의 지금 글을 받아 고쳐 주세요.`)
      if (cleanText(`${set.soul ?? ''}\n${set.purpose ?? ''}`).removed > 0) problems.push(tr`비밀값처럼 보이는 줄이 있어 다른 컴퓨터로 보내지 않습니다. 그 줄을 빼 주세요.`)
      if (set.role === '팀원' && !guides && bot.role !== null && bot.role !== '팀원') problems.push(tr`그 컴퓨터에 지침 문안 파일(guides.json)이 없어 이미 있는 지침 구간을 바꾸지 못합니다.`)
      if (before !== null && (set.soul !== null || set.purpose !== null)) {
        after = set.soul ?? before
        // 사무실 지침 구간은 role로만 바꾼다. 받는 쪽도 다시 확인한다
        try {
          if (blockText(after) !== blockText(before)) problems.push(tr`SOUL.md 글에서 봇 지침 구간이 바뀌었습니다. 그 구간은 --role로만 바꿉니다.`)
        } catch (error) {
          problems.push(message(error))
        }
        if (set.purpose !== null) after = setSoulPurpose(after, set.purpose)
      }
      if (set.role !== null) notes.push(tr`지침 구간의 글은 받는 컴퓨터가 자기 문안으로 만들어 차이에는 보이지 않습니다.`)
      if (set.model || set.effort) notes.push(tr`모델과 강도를 쓸 수 있는지는 받는 컴퓨터가 확인합니다.`)
      if (deps.now() - state.at > STATE_STALE_MS) notes.push(tr`그 컴퓨터의 상태가 오래되었습니다. 그 사이 바뀌었으면 쓰지 않습니다.`)
    } else {
      const found = (await deps.local()).find((b) => b.id === raw.id)
      if (!found) throw new Error(tr`이 봇의 SOUL.md를 읽지 못했습니다.`)
      now = { ...found, purpose: soulPurpose(found.soul) }
      before = found.soul
      guides = (await deps.settings()).guides
      try {
        after = await deps.composeSoul(found, set)
      } catch (error) {
        problems.push(message(error))
      }
      const problem = set.model || set.effort ? await deps.modelProblem(raw.agent, set.model, set.effort) : null
      if (problem) problems.push(problem)
    }
    const refused = roleRefusal(now.role, set.role)
    if (refused) problems.unshift(refused)
    if (set.role === '팀원' && now.role === null && !guides) notes.push(say(NO_GUIDES))

    const rows: OrgPreview['rows'] = []
    const row = (item: string, from: string, want: string | null) => {
      if (want !== null && want !== from) rows.push({ item, before: from, after: want })
    }
    row(tr`역할`, showRole(now.role), set.role === 'none' ? tr`그 밖` : set.role && say(set.role))
    row(tr`하는 일`, now.purpose, set.purpose)
    const shown = (value: string | null) => (value === RESET ? tr`기본값` : value)
    row(tr`모델`, now.model ?? tr`기본값`, shown(set.model))
    row(tr`강도`, now.effort ?? tr`기본값`, shown(set.effort))
    const diff = before !== null && after !== null && before !== after ? compactDiff(diffLines(before, after)) : []
    if (rows.length === 0 && diff.length === 0 && problems.length === 0) problems.push(tr`이미 같은 값이라 바꿀 것이 없습니다.`)

    let plan: string | null = null
    if (problems.length === 0) {
      for (const [id, old] of plans) if (deps.now() - old.at > PLAN_TTL_MS) plans.delete(id)
      plan = deps.newId()
      plans.set(plan, { at: deps.now(), raw, base: { hash: now.hash, model: now.model, effort: now.effort }, set, to })
    }
    return { plan, bot: { id: raw.id, name: raw.name, computer: placeOf(raw) }, rows, diff, notes, problems }
  }

  /** 이 컴퓨터 봇에 쓴다. 명령과 다른 컴퓨터에서 온 요청이 함께 쓰며, 본 값과 지금 값이 다르면 쓰지 않는다 */
  const applyHere = async (botId: string, base: OrgBase, set: OrgSet): Promise<Outcome[]> => {
    const all = await deps.local()
    const now = all.find((b) => b.id === botId)
    if (!now) return [{ name: botId, ok: false, message: tr`이 컴퓨터에 없거나 SOUL.md를 읽지 못한 봇입니다.` }]
    const { name } = now.raw
    const fail = (why: string): Outcome[] => [{ name, ok: false, message: why }]
    // 저장은 이름으로 봇을 고르므로 같은 이름이 둘이면 다른 봇에 쓸 수 있다
    if (all.filter((b) => b.raw.name === name).length > 1) return fail(tr`이 컴퓨터에 이름이 같은 봇이 둘 이상이라 쓰지 않았습니다.`)
    if (now.hash !== base.hash || now.model !== base.model || now.effort !== base.effort) return fail(tr`본 뒤에 SOUL.md나 모델·강도가 바뀌어 쓰지 않았습니다. 다시 미리보기 해 주세요.`)
    const refused = roleRefusal(now.role, set.role)
    if (refused) return fail(refused)
    return (await deps.save({ bot: name, model: set.model, effort: set.effort, purpose: set.purpose, guide: set.role ?? 'keep', soul: set.soul, soulHash: base.hash })).outcomes
  }

  const report = (who: string, name: string, outcomes: Outcome[]) => {
    const failed = outcomes.filter((o) => !o.ok).length
    void deps.notify(tr`조직 설정`, tr`${who} 「${name}」 봇의 설정을 ${failed === 0 ? tr`바꿨습니다` : tr`바꾸다 ${failed}건이 실패했습니다`}. SOUL.md를 바꿨으면 바꾸기 전 원본이 backups/soul/에 있습니다.`)
  }

  const apply = async (planId: unknown, who: string | null): Promise<{ outcomes: Outcome[]; request: OrgAsk | null }> => {
    const plan = plans.get(String(planId))
    plans.delete(String(planId))
    if (!plan || deps.now() - plan.at > PLAN_TTL_MS) throw new Error(tr`미리보기가 오래되었거나 없습니다. 다시 미리보기 해 주세요.`)
    const { raw, base, set, to } = plan
    if (to !== null) return { outcomes: [], request: await send(raw, to, { kind: 'set', bot: raw.id, base, set }) }
    const outcomes = await applyHere(raw.id, base, set)
    if (who !== null) report(tr`총괄 팀장 「${who}」 봇이`, raw.name, outcomes)
    return { outcomes, request: null }
  }

  // ── 받는 쪽 ────────────────────────────────────────────

  const answer = async (packet: Packet, computer: string): Promise<OrgDoneBody> => {
    if (!(await deps.settings()).receive) return doneBody('off')
    if (deps.now() - packet.at > ASK_TTL_MS) return doneBody('expired')
    const ask = parseAskBody(packet.value)
    if (!ask) return doneBody('invalid')
    const now = (await deps.local()).find((b) => b.id === ask.bot)
    if (ask.kind === 'read' && now) {
      // 결과는 기록에 남아 다른 컴퓨터로 가므로 비밀값을 뺌. 줄이 빠진 글은 해시가 달라 고치는 데 쓰이지 않음
      const { text, removed } = cleanText(now.soul)
      if (removed === 0) return doneBody('done', [], now.soul)
      return doneBody('done', [{ name: 'SOUL.md', ok: true, message: tr`비밀값처럼 보이는 줄 ${removed}개를 빼고 보냈습니다. 줄이 빠진 글이라 이 글로는 SOUL.md를 고칠 수 없습니다. 그 컴퓨터에서 직접 고치세요.` }], text)
    }
    if (ask.kind === 'read') return doneBody('done', [{ name: ask.bot, ok: false, message: tr`이 컴퓨터에 없거나 SOUL.md를 읽지 못한 봇입니다.` }])
    const outcomes = await applyHere(ask.bot, ask.base, ask.set)
    report(tr`${computer}에서 온 요청으로`, now?.raw.name ?? ask.bot, outcomes)
    return doneBody('done', outcomes)
  }

  /** 받은 요청을 번호마다 한 번만 처리하고 결과 줄을 남긴다 */
  const receive = async (packets: Packet[], computer: string) => {
    const saved = (await deps.storage.get('orgReceived')) as { version: 1; ids: string[] } | null
    let ids = saved?.version === 1 ? saved.ids : []
    for (const packet of [...packets].sort((a, b) => a.at - b.at)) {
      const key = `${packet.from}:${packet.id}`
      if (ids.includes(key)) continue
      ids = [...ids, key].slice(-200)
      // 처리하다 꺼져도 같은 요청을 다시 쓰지 않게 먼저 적는다
      await deps.storage.set('orgReceived', { version: 1, ids })
      const done = await answer(packet, computer).catch((error) => doneBody('done', [{ name: tr`요청`, ok: false, message: message(error) }]))
      const head = { id: packet.id, at: deps.now(), from: packet.to, to: packet.from }
      const lines = packLines(ORG_DONE_TAG, head, done) ?? packLines(ORG_DONE_TAG, head, doneBody('done', [{ name: 'SOUL.md', ok: false, message: tr`글이 너무 길어 보내지 않았습니다.` }]))
      for (const line of lines ?? []) deps.log(line)
    }
  }

  const publish = async (reads: string[]) => {
    const [me, local, settings] = await Promise.all([deps.selfId(), deps.local(), deps.settings()])
    const bots = local.map(({ id, role, hash, model, effort }) => ({ id, role, hash, model, effort }))
    const state: OrgState = { at: deps.now(), self: me, ...settings, bots, reads }
    await deps.publish(JSON.stringify({ ...state, at: 0 }), () => orgStateLines(state))
  }

  // ── 명령 ──────────────────────────────────────────────

  const command = async (session: unknown, name: unknown, input: Record<string, unknown>): Promise<unknown> => {
    const chief = await requireChief(session)
    if (name === 'list') return { bots: await list() }
    if (name === 'result') {
      const all = await sentAsks()
      if (input.id == null) return { requests: all.map((ask) => ({ ...ask, soul: null })) }
      const ask = all.find((one) => one.id === input.id)
      if (!ask) throw new Error(tr`모르는 요청 번호입니다. 결과는 플러그인이 다시 켜지면 사라집니다.`)
      return { requests: [ask] }
    }
    if (name === 'apply') return apply(input.plan, chief.raw.name)
    if (name !== 'show' && name !== 'preview') throw new Error(tr`모르는 명령입니다.`)
    const raw = await find(input.bot, input.computer)
    if (name === 'preview') return preview(raw, orgSetOf(input.set))
    if (input.soul === true && raw.server) {
      const { state } = await reach(raw)
      return { bot: rowOf(raw, []), soul: null, request: await send(raw, state.self, { kind: 'read', bot: raw.id }) }
    }
    const local = raw.server ? [] : await deps.local()
    return { bot: rowOf(raw, local), soul: input.soul === true ? (local.find((b) => b.id === raw.id)?.soul ?? null) : null, request: null }
  }

  return {
    command,
    scan,
    receive,
    publish,
    sentAsks,
    /** 조직 탭: 다른 컴퓨터 봇의 역할만 바꾼다 */
    previewRemoteRole: async (id: string, role: unknown): Promise<OrgPreview> => {
      const raw = (await deps.bots()).find((b) => b.id === id && b.server)
      if (!raw) throw new Error(tr`다른 컴퓨터의 봇을 찾지 못했습니다.`)
      return preview(raw, orgSetOf({ role }))
    },
    applyFromPanel: (planId: string) => apply(planId, null),
    /** 다른 컴퓨터 봇 id → 그 컴퓨터가 남긴 역할 */
    remoteRoles: (): Map<string, SoulRole | 'broken' | null> => new Map([...states.values()].flatMap((s) => s.bots.map((b) => [b.id, b.role] as const)))
  }
}
