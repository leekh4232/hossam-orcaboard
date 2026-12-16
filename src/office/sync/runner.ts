// 0.9.0 동기화 한 번: 저장 위치 열기 → 다른 컴퓨터 읽기 → 계산 → 이 컴퓨터에 적용(원본을 남기고 단계 기록) → 바뀐 것이 있을 때만 올리기.
// 이 컴퓨터의 봇 파일 쓰기는 복원과 같은 applyOne(봇 홈 허용 검사, 미리 본 해시와 다르면 쓰지 않음, MEMORY.md 줄 빼기는 Orca 명령)으로만 한다.
import { join } from 'node:path'
import { hashBytes, MAX_FILE, walk, type Fs } from '../backupfs'
import type { RestoreStep } from '../protocol'
import { applyOne, type ApplyContext, type Planned } from '../restore'
import { buildManifest, pairBots, planSync, relOfKey, type FileChange, type LocalSide, type ReviewChoice, type SyncConfig, type SyncPlan, type SyncState } from './engine'
import { OfflineError, RefusedError, type Categories, type SyncStore } from './store'

export type SyncObjects = { get(sha: string): Promise<Uint8Array | null>; put(sha: string, data: Uint8Array): Promise<void> }

export type RunnerDeps = {
  me: { id: string; name: string; plugin: string }
  store: SyncStore
  config: SyncConfig
  state: SyncState
  readLocal: (config: SyncConfig) => Promise<LocalSide>
  /** 바꿀 것을 이 컴퓨터에 씀. 성공한 키와 단계, 실패한 키 */
  apply: (changes: FileChange[]) => Promise<{ done: string[]; failed: { key: string; message: string }[]; steps: RestoreStep[] }>
  objects: SyncObjects
  saveState: (state: SyncState) => Promise<void>
  saveConfig: (config: SyncConfig) => Promise<void>
  now: () => number
}

/** 연결된 컴퓨터. pairs는 그 컴퓨터가 올린 봇의 짝 이름 */
export type SyncComputer = { id: string; name: string; at: number; plugin: string; pairs: string[] }

export type SyncResult = {
  status: 'ok' | 'offline' | 'refused' | 'error'
  at: number
  message: string
  computers: SyncComputer[]
  partial: string[]
  plan: Pick<SyncPlan, 'conflicts' | 'reviews' | 'held' | 'notes' | 'problems' | 'oneSided' | 'secrets'> | null
  applied: { key: string; botName: string | null; rel: string; from: string[] }[]
  failed: { key: string; message: string }[]
  steps: RestoreStep[]
  published: boolean
}

export type SyncOptions = { review?: { remoteId: string; choices: Record<string, ReviewChoice> } | null; massOk?: boolean }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function syncOnce(deps: RunnerDeps, options: SyncOptions = {}): Promise<SyncResult> {
  const at = deps.now()
  const result: SyncResult = { status: 'ok', at, message: '', computers: [], partial: [], plan: null, applied: [], failed: [], steps: [], published: false }
  try {
    await deps.store.open()
    const { ok: remotes, partial } = await deps.store.remotes(deps.me.id)
    result.partial = partial
    result.computers = remotes.map((r) => ({ id: r.manifest.computer.id, name: r.manifest.computer.name, at: r.manifest.at, plugin: r.manifest.plugin, pairs: Object.keys(r.manifest.bots) }))
    const baseCache = new Map<string, Uint8Array | null>()
    const allBaseShas = new Set(Object.values(deps.state.bases).flatMap((b) => Object.values(b)))
    for (const sha of allBaseShas) baseCache.set(sha, await deps.objects.get(sha))

    let plan: SyncPlan | null = null
    // 쓰기 직전에 그사이 바뀐 파일이 있으면 다시 계산(한 번 더)
    for (let round = 0; round < 2; round++) {
      const local = await deps.readLocal(deps.config)
      plan = planSync({ local, config: deps.config, state: deps.state, remotes, base: (sha) => baseCache.get(sha) ?? null, review: options.review, massOk: options.massOk })
      if (plan.changes.length === 0) break
      const applied = await deps.apply(plan.changes)
      result.steps.push(...applied.steps)
      for (const key of applied.done) {
        const c = plan.changes.find((x) => x.key === key)
        if (c) result.applied.push({ key, botName: c.botName, rel: c.rel, from: c.from })
      }
      if (applied.failed.length === 0) break
      // 실패한 파일은 base를 그대로 두어 다음에 다시 계산하게 함
      for (const f of applied.failed) {
        for (const rid of Object.keys(plan.bases)) {
          const old = deps.state.bases[rid]?.[f.key]
          const mark = deps.state.marks?.[rid]?.[f.key]
          if (old) plan.bases[rid][f.key] = old
          else delete plan.bases[rid][f.key]
          if (plan.marks[rid]) {
            if (mark !== undefined) plan.marks[rid][f.key] = mark
            else delete plan.marks[rid][f.key]
          }
        }
      }
      result.failed = applied.failed
      if (round === 1 || !applied.failed.some((f) => f.message.includes('바뀌'))) break
      // 바뀐 파일 때문에 못 썼으면 base를 저장한 뒤 다시 계산
      await saveBases(deps, plan)
      result.failed = []
    }
    if (!plan) throw new Error('계산하지 못했습니다.')
    await saveBases(deps, plan)
    result.plan = { conflicts: plan.conflicts, reviews: plan.reviews, held: plan.held, notes: plan.notes, problems: plan.problems, oneSided: plan.oneSided, secrets: plan.secrets }

    // 올리기: 적용한 뒤 이 컴퓨터 상태 그대로. 지난번과 같고 저장 위치에 자기 칸이 있으면 쓰지 않음
    const local = await deps.readLocal(deps.config)
    const remotePairs = remotes.flatMap((r) => Object.keys(r.manifest.bots))
    const { paired } = pairBots(local.bots, deps.config, remotePairs)
    const built = buildManifest({ ...deps.me, at }, local, deps.config, paired, deps.state)
    if (built.fingerprint !== deps.state.lastPublished || !(await deps.store.hasMine(deps.me.id))) {
      await deps.store.publish(built.manifest, built.objects)
      deps.state.lastPublished = built.fingerprint
      await deps.saveState(deps.state)
      result.published = true
    }
    // 「이쪽 것」을 고른 표시는 모든 컴퓨터가 이쪽 내용으로 맞춘 뒤 치움
    let cleared = false
    for (const [key, theirs] of Object.entries(deps.config.resolved)) {
      const mine = findSha(built.manifest, key)
      if (mine && remotes.every((r) => findSha(r.manifest, key) !== theirs)) {
        delete deps.config.resolved[key]
        cleared = true
      }
    }
    if (cleared) await deps.saveConfig(deps.config)
  } catch (error) {
    if (error instanceof OfflineError) {
      result.status = 'offline'
      result.message = errorText(error)
    } else if (error instanceof RefusedError) {
      result.status = 'refused'
      result.message = errorText(error)
    } else {
      result.status = 'error'
      result.message = errorText(error)
    }
  }
  return result
}

function findSha(manifest: { bots: Record<string, { files: Record<string, string> }>; office: Record<string, string> }, key: string): string | null {
  if (key.startsWith('office:')) return manifest.office['guides.json'] ?? null
  const pair = key.slice(4, key.indexOf('\u001f'))
  return manifest.bots[pair]?.files[relOfKey(key)] ?? null
}

async function saveBases(deps: RunnerDeps, plan: SyncPlan) {
  for (const [sha, data] of plan.objects) if (hashBytes(data) === sha) await deps.objects.put(sha, data)
  deps.state.bases = plan.bases
  deps.state.marks = plan.marks
  deps.state.clock = plan.clock
  await deps.saveState(deps.state)
}

/** 바꿀 것을 복원 동작으로 바꿔 applyOne으로 씀 */
export async function applyChanges(changes: FileChange[], ctx: ApplyContext, guidesPath: string): Promise<{ done: string[]; failed: { key: string; message: string }[]; steps: RestoreStep[] }> {
  const done: string[] = []
  const failed: { key: string; message: string }[] = []
  const steps: RestoreStep[] = []
  for (const c of changes) {
    const beforeHash = c.before ? hashBytes(c.before) : null
    let planned: Planned
    const item: Planned['item'] = { key: c.key, group: '봇', name: c.botName ?? '사무실', what: c.rel, status: 'changed' as const, before: '', after: '', diff: [], selectable: true, note: '' }
    if (c.key.startsWith('office:')) planned = { item, action: { type: 'guides', data: c.after, beforeHash } }
    else if (!c.home || !c.botName) {
      failed.push({ key: c.key, message: '봇 홈을 찾지 못했습니다.' })
      continue
    } else if (c.memory && c.before) planned = { item, action: { type: 'memory', bot: c.botName, home: c.home, add: c.memory.add, remove: c.memory.remove, beforeHash: beforeHash as string } }
    else planned = { item, action: { type: 'files', bot: c.botName, home: c.home, files: [{ rel: c.rel, data: c.after, beforeHash }] } }
    const r = await applyOne(planned, { ...ctx, guidesPath })
    steps.push(...r.steps)
    if (r.ok) done.push(c.key)
    else failed.push({ key: c.key, message: r.message })
  }
  return { done, failed, steps }
}

/** 봇 홈에서 동기화할 파일을 그대로 읽음: SOUL.md, MEMORY.md, memory/ 아래 md, skills/ 아래 전부(링크·키 이름 파일·4MB 넘는 파일은 뺌) */
export async function readBotFiles(fs: Fs, home: string, categories: Categories): Promise<Map<string, Uint8Array>> {
  const picked: { rel: string; path: string }[] = []
  const skipped: string[] = []
  if (categories.guides) picked.push({ rel: 'SOUL.md', path: join(home, 'SOUL.md') })
  if (categories.memory) {
    picked.push({ rel: 'MEMORY.md', path: join(home, 'MEMORY.md') })
    const notes: { rel: string; path: string }[] = []
    await walk(fs, join(home, 'memory'), 'memory', notes, skipped)
    picked.push(...notes.filter((n) => n.rel.toLowerCase().endsWith('.md')))
  }
  if (categories.skills) await walk(fs, join(home, 'skills'), 'skills', picked, skipped)
  const files = new Map<string, Uint8Array>()
  for (const { rel, path } of picked) {
    const data = await fs.read(path)
    if (data && data.length <= MAX_FILE) files.set(rel, data)
  }
  return files
}
