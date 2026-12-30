// 패널과 대시보드가 물을 때만 자료를 읽는다. 화면을 닫으면 읽기도 멈춘다.
import { readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { createAnswered } from './answered'
import { createAvatarReader } from './avatars'
import { computerName, createBoardReader, openChat, openRemoteItem, openWorker, type Known, type Opening, type Remote, type Talking } from './board'
import { sendReply, type Replying } from './reply'
import { applyStopAsked, stopTask, type StopKind } from './stop'
import { findAssets, openUrl, runOrca } from './cli'
import { buildDetail, createWorkerReader, type DispatchLink } from './detail'
import { createFinder } from './find'
import { createLooseReader } from './loose'
import { startDashboard, type Api, type Dashboard } from './server'
import { createDoor, type AwayPage, type Door } from './door'
import { findPluginKey, openLocal, readViewed, type Viewed } from './tab'
import { createUsageReader } from './usage'
import { createUsageMemory, type UsageMemory } from './usagememory'
import { askAccount, selectAccount, switchWarnOf, targetsOf } from './accounts'
import { countRunning, createSignIn, removeAccount } from './signin'
import { askGuide } from './remoteguide'
import { readChart, teamOf } from './orgchart'
import { systemComputerName, systemName } from './computer'
import { createSecretStore } from './credential'
import { createFeedback } from './feedback'
import { createAccount, post } from './github'
import { copyText } from './office/clipboard'
import { countSpending, type Files } from './spending'
import { createWorkReport } from './workreport'
import { placeWorkReport } from './workreportfiles'
import { activateOffice } from './office/worker'
import { afterImport, carryOverInstall, importOfficeData } from './office/import'
import { busy } from './busy'
import { createInstance, duplicateNote, LEASE_MS, type LeaseFs } from './instance'
import { DATA_DIR_NAME } from './office/datadir'
import { allowOwnLogs, runOrca as guardedRun } from './office/cli'
import { createPublisher, createRemoteAvatars, localCards, REMOTE_OK_MS, REMOTE_RETRY_MS } from './remoteavatars'
import { createLogCache, createRemoteUsage, createUsagePublisher } from './remoteusage'
import type { Avatar, RemoteUsage } from './protocol'
import { createKeyOn } from './pluginkey'
import { createLanguage, LANG_FILE, systemLocale, type Language } from './language'
import { createOptions, type OptionsStore } from './options'
import { findBotHome, GUIDE_EXTRAS, guideRoleOf, readSoul } from './office/soul'
import { appInfo, autoUpdateOn, createUpdater, emptyState, fetchLatestRelease, installedKey, readInstall, spawnUpdate, updateRunDir, type Updater } from './update'
import { itemless } from '../panel/format.js'
import { langNow, say, tr } from '../panel/i18n.js'

// 대시보드 서버가 내보낼 파일이 있는 플러그인 폴더(src의 위)
const ROOT = fileURLToPath(new URL('..', import.meta.url))

const FILES: Files = {
  list: async (dir) =>
    (await readdir(dir, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      folder: entry.isDirectory()
    })),
  modified: async (path) => (await stat(path)).mtimeMs,
  read: (path) => readFile(path, 'utf8')
}
/** 「도움말」이 여는 사용법 페이지 */
const HELP_PAGE = 'https://hossam.kr/apps/hossam-orcaboard/manual.html'
const BOTS_DIR = join(homedir(), '.orca', 'bots')
/** 이 컴퓨터 봇의 그림이 바뀌었는지 보는 간격(0.9.2). bot.json과 사진의 수정 시각·크기만 보고, 바뀐 봇만 바로 남긴다 */
const CHANGE_MS = 20_000
/** 자기 기록을 읽어 밀려났거나 비었으면 다시 남기는 간격 */
const PUBLISH_MS = 10 * 60_000
/** 0.9.2 자기 사용량을 읽어 남길지 보는 간격 */
const USAGE_CHECK_MS = 60_000

/** Claude Code의 대화 기록 폴더들. 계정마다 설정 폴더가 따로일 수 있어 Orca가 알려 준 것도 본다. 링크로 이어진 같은 폴더는 한 번만 센다 */
async function claudeProjects(): Promise<string[]> {
  const answer = (await runOrca(['account', 'list']).catch(() => null)) as { claude?: { accounts?: { home?: unknown }[]; systemDefaultHome?: unknown } } | null
  const homes = [process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), answer?.claude?.systemDefaultHome, ...(answer?.claude?.accounts ?? []).map(({ home }) => home)]
  const real = await Promise.all(homes.map((home) => (typeof home === 'string' && home ? realpath(join(home, 'projects')).catch(() => null) : null)))
  return [...new Set(real.filter((path) => path !== null))]
}

/** 연 화면이 서버에 붙기를 기다리는 시간. 기본 브라우저를 처음 켜는 시간을 넉넉히 잡는다 */
const JOIN_MS = 15_000

/** 매니페스트의 이름과 버전. 화면 코드에는 버전 숫자를 따로 적지 않는다(0.9.0) */
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'orca-plugin.json'), 'utf8')) as { name: string; version: string }

export default function activate(raw: OrcaWorkerApi): void {
  // 0.9.0: 설치 방식이 바뀌어 플러그인 key가 달라졌으면 옛 설치본의 저장소·설정을 먼저 이어받고,
  // 그다음 사무실 관리(옛 Hossam Office Manager)가 저장한 설정과 기록을 처음 한 번 가져온다. 그 전에는 저장소를 읽고 쓰지 않는다.
  const carried = carryOverInstall(raw, installedKey(ROOT)).catch((error) => raw.log(`옛 설치본 자료를 이어받지 못함: ${error}`))
  // 0.9.55 새 설치인지 전부터 쓰던 설치인지 여기서 정한다. 옛 Hossam Office Manager 자료는 이 플러그인의 설치 기록이 아니므로 가져오기 전에 본다
  const options = createOptions(raw, carried)
  const dataDir = join(homedir(), '.orca', DATA_DIR_NAME)
  const language = createLanguage({
    storage: raw.storage,
    choice: async () => (await options.read()).language,
    system: systemLocale,
    // 자료 폴더의 자리가 정해진 뒤에 적는다. 터미널 명령(src/orgctl.mjs)이 읽는다
    changed: (lang) =>
      void instanceReady
        .then(() => mkdir(dataDir, { recursive: true }))
        .then(() => writeFile(join(dataDir, LANG_FILE), lang))
        .catch((error) => raw.log(`명령이 쓸 언어를 적지 못함: ${error}`))
  })
  const imported = (async () => {
    await options.read().catch((error) => raw.log(`설정을 정하지 못해 공유와 받기를 끈 채로 둠: ${error}`))
    await language.apply().catch((error) => raw.log(`언어를 정하지 못해 한국어로 둠: ${error}`))
    await importOfficeData(raw).catch((error) => raw.log(`옛 사무실 관리 자료를 가져오지 못함: ${error}`))
  })()
  // 아래에서는 raw를 쓰지 않는다. 이어받기 전에 저장하면 그 키를 이어받지 못한다
  const orca = afterImport(raw, imported)
  // 같은 컴퓨터에 이 플러그인이 둘 켜졌을 때 자동 작업은 한쪽만(0.9.0). key는 실행 중인 자기 설치의 것(local.·leekh4232. 모두)
  const myKey = installedKey(ROOT) ?? `dev:${ROOT}`
  const instance = createInstance({ fs: LEASE_FS, dir: dataDir, join, key: myKey, version: MANIFEST.version, now: () => Date.now() })
  const tickInstance = () => instance.tick().catch((error) => {
    orca.log(`설치 겹침 확인 실패: ${error}`)
    return false
  })
  const instanceReady = tickInstance()
  // 시험·종료 때 프로세스를 붙잡지 않게 unref
  ;(setInterval(tickInstance, LEASE_MS) as unknown as { unref?: () => void }).unref?.()
  // 0.9.54 봇이 읽을 업무 보고 문서와 도구를 자료 폴더에 둔다(src/workreportfiles.ts)
  void instanceReady
    .then(() => placeWorkReport({ from: join(ROOT, 'work-report'), dataDir, home: homedir() }))
    .catch((error) => orca.log(`업무 보고 문서와 도구를 두지 못함: ${error}`))
  const updater = createUpdater({
    manifest: MANIFEST,
    storage: orca.storage,
    // 0.9.4: 기본 꺼짐. 설정이 true일 때만 스스로 설치함
    autoEnabled: async () => autoUpdateOn(await orca.settings.get('autoUpdate')),
    now: () => Date.now(),
    fetchLatest: fetchLatestRelease,
    readInstall: () => readInstall(runOrca, ROOT),
    // 0.9.4: 설치 기록은 공용 임시 폴더가 아니라 이 플러그인의 자료 폴더 안 update/에 둔다
    spawnUpdate: (key) => spawnUpdate(key, updateRunDir(homedir())),
    busy,
    notify: (title, body) => orca.host.call('notifications.show', { title, body }),
    post: (info) => orca.panels.post('app.info', info),
    log: (message) => orca.log(message),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    instance: { active: () => instance.active(), note: () => duplicateNote(myKey, instance.active(), instance.others()) }
  })
  // 0.9.1 원격 봇 그림: 자기 봇의 그림 값을 기록 한 줄로 남기고, 다른 컴퓨터가 남긴 줄을 읽는다(src/remoteavatars.ts)
  const ownKey = installedKey(ROOT)
  allowOwnLogs(ownKey)
  // 0.9.2 원격 사용량도 같은 기록에서 읽는다. 서버마다 기록은 한 번만 읽어 그림과 사용량이 함께 쓴다(src/remoteusage.ts)
  const keyOn = ownKey ? createKeyOn(guardedRun, ownKey, () => Date.now()) : null
  const logs = keyOn ? createLogCache(async (environment) => guardedRun(['plugin', 'logs', await keyOn(environment), '--environment', environment], { purpose: 'avatar' }), () => Date.now(), REMOTE_OK_MS, REMOTE_RETRY_MS) : null
  const remote = logs ? remoteReader(logs) : async () => null
  const remoteUsage = logs ? usageReader(logs, orca.storage) : async () => []
  // 0.9.40 계정마다 마지막으로 받은 사용량. 화면과 기록 줄이 같은 것을 쓴다
  const usageMemory = createUsageMemory({ get: (key) => orca.storage.get(key), set: (key, value) => orca.storage.set(key, value as never) }, () => Date.now())
  startPublishing(orca, ownKey, usageMemory, options)
  activateAll(
    orca,
    () =>
      activateOffice(
        orca,
        () => void instanceReady.then(() => updater.start(true)),
        () => instance.active(),
        remote,
        // 0.9.36 다른 컴퓨터 봇의 「지침 다시 적용」도 같은 자기 기록으로 주고받는다(src/remotereapply.ts)
        ownKey,
        instanceReady,
        options.read,
        keyOn ?? undefined
      ),
    updater,
    remote,
    remoteUsage,
    usageMemory,
    options,
    language,
    keyOn ? createDoor({ runOrca, keyOn, log: (line) => orca.log(line) }) : undefined
  )
}

async function isChief(botId: string): Promise<boolean> {
  const home = await findBotHome(BOTS_DIR, botId)
  return home !== null && guideRoleOf(await readSoul(join(home, 'SOUL.md'))) === '총괄 팀장'
}

type BotRows = { id: string; name?: string; server?: { name: string; on: string } | null }[]
const botRows = async () => ((await guardedRun(['bot', 'list'])) as { bots?: BotRows }).bots ?? []

function remoteReader(logs: (environment: string) => Promise<unknown>) {
  return createRemoteAvatars({ bots: botRows, logs, assetsDir: findAssets(), now: () => Date.now() })
}

/** 연결된 서버마다 그 컴퓨터가 남긴 사용량. bot list는 1분 동안 다시 읽지 않는다 */
function usageReader(logs: (environment: string) => Promise<unknown>, storage: OrcaWorkerApi['storage']) {
  let servers: { at: number; list: Promise<{ name: string; on: string }[]> } | null = null
  return createRemoteUsage({
    servers: () => {
      if (!servers || Date.now() - servers.at > 60_000) {
        const list = botRows().then((rows) => {
          const seen = new Map<string, { name: string; on: string }>()
          for (const { server } of rows) if (server?.on && !seen.has(server.on)) seen.set(server.on, { name: server.name, on: server.on })
          return [...seen.values()]
        })
        servers = { at: Date.now(), list }
        list.catch(() => {
          if (servers?.list === list) servers = null
        })
      }
      return servers.list
    },
    logs,
    computerName,
    now: () => Date.now(),
    storage: { get: (key) => storage.get(key), set: (key, value) => storage.set(key, value as never) }
  })
}

/**
 * 20초마다 바뀐 봇을 남기고, 켜고 20초 뒤와 10분마다는 자기 기록도 읽어 밀려났거나 Orca가 다시 켜져 비었으면 다시 남긴다.
 * 0.9.2 사용량은 1분마다 읽어 바뀌었으면 남기되 10분에 한 번을 넘기지 않고, 바뀌지 않아도 30분마다 한 번 남긴다(src/remoteusage.ts)
 */
function startPublishing(orca: OrcaWorkerApi, key: string | null, usageMemory: UsageMemory, options: OptionsStore) {
  const shrunk = new Map<string, string | null>()
  // 자기 기록은 한 번에 한 번만 읽어 그림과 사용량이 함께 쓴다
  let own: Promise<string[]> | null = null
  const ownLines = () =>
    (own ??= (async () => {
      if (!key) throw new Error(tr`설치 key 없음`)
      const result = (await guardedRun(['plugin', 'logs', key], { purpose: 'avatar' })) as { lines?: { line?: unknown }[] }
      return (result.lines ?? []).map((entry) => String(entry?.line ?? ''))
    })())
  const publisher = createPublisher({ cards: () => localCards(BOTS_DIR, undefined, shrunk), ownLines, log: (line) => orca.log(line) })
  const readUsage = createUsageReader(runOrca, usageMemory)
  const usage = createUsagePublisher({ read: () => readUsage(), ownLines, log: (line) => orca.log(line), now: () => Date.now(), name: systemComputerName, share: async () => (await options.read()).shareUsage })
  let fullAt = -Infinity
  let usageAt = -Infinity
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    own = null
    const full = Date.now() - fullAt >= PUBLISH_MS
    if (full) fullAt = Date.now()
    await publisher.publish(full).catch((error) => orca.log(`봇 그림 기록 실패: ${error}`))
    if (full || Date.now() - usageAt >= USAGE_CHECK_MS) {
      usageAt = Date.now()
      await usage.publish(full).catch((error) => orca.log(`사용량 기록 실패: ${error}`))
    }
    running = false
  }
  ;(setInterval(() => void tick(), CHANGE_MS) as unknown as { unref?: () => void }).unref?.()
}

const LEASE_FS: LeaseFs = {
  read: (path) => readFile(path, 'utf8').catch(() => null),
  write: async (path, text) => {
    await mkdir(join(path, '..'), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
  },
  list: (dir) => readdir(dir).catch(() => [])
}

/** 업데이트를 켜지 않는 시험용: 매니페스트 이름·버전만 답한다 */
const quietUpdater: Pick<Updater, 'info' | 'check'> = {
  info: async () => appInfo(MANIFEST, emptyState(), true),
  check: async () => appInfo(MANIFEST, emptyState(), true)
}

/** office는 사무실 관리 탭의 워커. 시험에서는 타이머와 실제 파일 쓰기가 없게 다른 것을 넘긴다 */
export function activateAll(
  orca: OrcaWorkerApi,
  office: (orca: OrcaWorkerApi) => void,
  updater: Pick<Updater, 'info' | 'check'> = quietUpdater,
  remote: (id: string) => Promise<Avatar | null> = async () => null,
  remoteUsage: () => Promise<RemoteUsage[]> = async () => [],
  usageMemory?: UsageMemory,
  options: OptionsStore = createOptions(orca, Promise.resolve()),
  language?: Language,
  /** 페어링된 컴퓨터끼리 화면을 여는 길(src/door.ts) */
  door?: Door
): void {
  const known: Known = { tasks: new Map(), owners: new Map(), away: new Map() }
  const talking: Talking = new Map()
  const opening: Opening = new Map()
  const remoteItems: Remote = new Map()
  const replying: Replying = new Map()
  const boardReader = createBoardReader(runOrca, known, talking, opening, remoteItems, replying)
  const readBoard = async (now: number, signal?: AbortSignal) => boardReader(now, signal, (await options.read()).weekStart)

  const openBoard = async () => {
    await runOrca(['plugin', 'open', await findPluginKey(runOrca), '--panel', 'board'])
  }

  /** Orca 브라우저 탭에 연다. 열지 못하면 기본 브라우저 */
  const openPageTab = (link: () => string, viewed?: Promise<Viewed>) => openLocal(link, { runOrca, openUrl, openBoard, log: orca.log }, viewed)

  // 0.9.6 「답했음」: 주인이 이 컴퓨터에서 내린 답 대기 카드를 표시해 보낸다. 패널·흐름 보기·조직 탭이 같은 자료를 읽는다
  const answered = createAnswered(orca.storage)
  // 0.9.11 종료를 요청했지만 아직 열린 카드. worker 메모리에만 둔다
  const stopAsked = new Map<string, StopKind>()
  const readMarked = async (now: number, signal?: AbortSignal) => applyStopAsked(await answered.apply(await readBoard(now, signal)), stopAsked)
  orca.panels.handle('board.read', (_input, { signal }) => readMarked(Date.now(), signal))
  // 항목에는 쓰지 않고 플러그인 저장소에만 적는다. 다는 열쇠는 마지막으로 읽은 그 작업의 것이다
  orca.panels.handle('answered.set', async ({ id, on }) => {
    const task = known.tasks.get(String(id))?.task
    await answered.set(String(id), on === true, task?.status === 'needs_you' ? task.askKey : null)
    return null
  })

  // 느리거나 실패해도 작업 목록을 막지 않도록 따로 읽는다.
  const readUsage = createUsageReader(runOrca, usageMemory)
  orca.panels.handle('usage.read', (_input, { signal }) => readUsage(signal))
  // 0.9.2 연결된 컴퓨터마다 그 컴퓨터가 남긴 사용량. 이 컴퓨터의 값으로 대신하지 않는다
  orca.panels.handle('usage.remote', () => remoteUsage())
  // 0.9.15 AI 사용량 탭의 계정 전환. 확인 줄을 열 때 경고 기준과 부탁할 봇을 읽고, 「바꾸기」·「부탁 보내기」를 눌러야 실행한다(src/accounts.ts)
  orca.panels.handle('account.targets', async () => ({
    ...targetsOf(await botRows(), computerName, switchWarnOf(await orca.settings.get('switchWarn'))),
    running: await countRunning(runOrca)
  }))
  const signIn = createSignIn({
    run: guardedRun,
    read: () => readUsage(),
    busy,
    changed: (state) => orca.panels.post('account.flow', state),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    platform: process.platform
  })
  orca.panels.handle('account.select', async ({ agent, id }) => {
    signIn.assertIdle()
    return selectAccount(guardedRun, () => readUsage(), agent, id)
  })
  orca.panels.handle('account.signIn', ({ agent, id }) => signIn.start(agent, id))
  orca.panels.handle('account.cancel', () => signIn.cancel())
  orca.panels.handle('account.flow', async () => signIn.read())
  orca.panels.handle('account.remove', async ({ agent, id }) => {
    signIn.assertIdle()
    return busy.run(() => removeAccount(guardedRun, () => readUsage(), agent, id))
  })
  orca.panels.handle('account.ask', async (input) => askAccount(runOrca, await botRows(), computerName, await readUsage(), await remoteUsage(), input))
  // 0.9.28 조직 탭의 다른 컴퓨터 봇 지침 고치기. 계정 부탁과 같은 길로 그 봇에게 부탁 글만 보낸다
  orca.panels.handle('guide.ask', async (input) => askGuide(runOrca, await botRows(), computerName, input))

  // 0.9.55 맨 위 「설정」(src/options.ts)
  orca.panels.handle('options.read', async () => ({
    options: await options.read(),
    extras: GUIDE_EXTRAS.map(({ id, label }) => ({ id, label: say(label) })),
    bots: (await botRows()).map(({ id, name = id, server }) => ({ id, name, computer: server ? computerName(server.name) : null, team: teamOf(name) }))
  }))
  orca.panels.handle('options.write', async (input) => {
    const saved = await options.write(input)
    await language?.apply()
    return saved
  })
  // 0.9.56 화면과 봇에게 보내는 글의 언어(src/language.ts)
  orca.panels.handle('lang.read', async ({ locale }) => (await language?.seen(locale)) ?? langNow())

  // 0.9.0 오른쪽 위 이름·버전과 업데이트 상태. 누르면 지금 확인한다
  orca.panels.handle('app.info', () => updater.info())
  orca.panels.handle('update.check', () => updater.check(true))

  // 「불편한 점 보내기」. 토큰은 worker에만 두고 패널에는 상태만 보낸다(src/feedback.ts)
  const feedback = createFeedback({
    account: createAccount(createSecretStore(installedKey(ROOT) ?? 'dev'), post),
    send: post,
    storage: orca.storage,
    about: async () => `${MANIFEST.name} ${MANIFEST.version} · ${await systemName()}`,
    computer: systemComputerName,
    openUrl: (url) => openPageTab(() => url),
    copy: copyText,
    busy,
    changed: (state) => orca.panels.post('feedback', state)
  })
  orca.panels.handle('feedback.read', async () => feedback.read())
  orca.panels.handle('feedback.open', () => feedback.open())
  orca.panels.handle('feedback.draft', ({ title, body }) => feedback.draft(String(title), String(body)))
  orca.panels.handle('feedback.send', ({ title, body, again }) => feedback.send(String(title), String(body), again === true))
  orca.panels.handle('feedback.cancel', async () => feedback.cancel())
  orca.panels.handle('feedback.close', async () => feedback.close())
  orca.panels.handle('feedback.clear', () => feedback.clear())
  orca.panels.handle('feedback.signOut', () => feedback.signOut())
  orca.panels.handle('feedback.visit', ({ page }) => feedback.visit(page))
  orca.panels.handle('feedback.copy', () => feedback.copy())

  // 「도움말」. Orca 명령으로는 두지 않는다. 명령이 늘면 이미 설치한 사람의 업데이트가 승인 필요로 멈춘다(0.9.44)
  orca.panels.handle('help.open', async () => {
    await openPageTab(() => HELP_PAGE).catch(() => {
      throw new Error(tr`브라우저를 열지 못했습니다. 이 주소를 직접 열어 주세요: ${HELP_PAGE}`)
    })
    return null
  })

  const readAvatar = createAvatarReader(BOTS_DIR, findAssets())
  // 이 컴퓨터에서 찾지 못하면(원격 봇) 그 컴퓨터가 남긴 기록에서 찾는다(0.9.1). id로만 찾아 이름이 같은 봇과 섞이지 않는다
  const avatarRead = async ({ id }: { id: string }) => (await readAvatar(id)) ?? (await remote(id))
  orca.panels.handle('avatar.read', avatarRead)

  // 플러그인은 항목을 쓰지 않는다(CLI는 봇 자신의 대화에서만 항목에 씀). 카드의 「채팅」 단추는 맡은 봇의 대화만 열어 준다.
  // 대화를 열면 봇의 홈 작업 공간으로 옮겨 가 오른쪽 사이드바가 다른 탭으로 바뀌므로 패널을 다시 연다.
  // 대화로 옮겨 가며 패널이 닫힐 수 있으므로, 패널이 닫히면 멈추는 signal을 넘기지 않는다.
  // 흐름 보기의 「채팅」 단추도 같은 함수를 부른다(0.8.6).
  async function chatOpen(id: unknown) {
    await openChat(runOrca, talking, id, tr`지금 남은 작업이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
    await openBoard()
    return null
  }
  orca.panels.handle('chat.open', async ({ id }) => chatOpen(id))

  // 답글 아이콘(카드마다). 카드 글 칸에 쓴 글을 그 대화에 보내고, 이 컴퓨터의 대화면 카드 누르기와 같은 방법으로 연다.
  // 보내기 전까지는 아무것도 열지 않아 사이드바가 작업 현황에 머문다. 다른 컴퓨터 봇의 대화는 그 컴퓨터에만 보낸다.
  orca.panels.handle('reply.send', async ({ id, text }) =>
    sendReply(runOrca, replying, id, text, async (botId, chatId) => {
      await openChat(runOrca, new Map([[id, { botId, chatId }]]), id, tr`대화를 찾지 못했습니다.`)
      await openBoard()
    })
  )

  // 0.9.53 작업 현황 탭의 「전체 업무 보고」와 조직 탭 봇마다의 「업무 보고」. 채팅창은 열지 않는다
  orca.panels.handle('report.ask', createWorkReport({ runOrca, bots: botRows, computerName, here: systemComputerName, now: () => Date.now() }))

  // 0.9.11 「완료로 종료」·「취소로 종료」. 워커 멈춤 → 봇에게 닫기 요청. 다른 컴퓨터 봇은 그 컴퓨터에서 한다(--environment)
  orca.panels.handle('task.stop', async ({ id, kind }) => {
    const result = await stopTask(runOrca, replying, id, kind)
    stopAsked.set(id, kind)
    return result
  })

  // 다른 컴퓨터 봇의 답 대기 카드를 누름(0.9.2). 운영체제의 열기 명령으로 orca:// 주소를 넘겨
  // 이 컴퓨터의 Orca에 그 항목을 연다. 답은 주인이 Orca의 답 단추로 하며, 여기서는 아무것도 보내지 않는다.
  orca.panels.handle('answer.open', async ({ id }) => {
    await openRemoteItem(openUrl, remoteItems, id, tr`지금 답을 기다리는 다른 컴퓨터의 일이 아닙니다. 새로고침한 뒤 다시 눌러 주세요.`)
    return null
  })

  // 워커 줄을 누름. 플러그인 API(workspace:write)로 그 워커의 작업 공간이나 터미널을 띄운다.
  // 작업 공간이 바뀌면 오른쪽 사이드바도 그 작업 공간의 것으로 바뀌므로, 채팅처럼 패널을 다시 연다(0.8.2).
  orca.panels.handle('worker.open', async ({ id, worker }) => {
    await openWorker(orca.host as Parameters<typeof openWorker>[0], opening, id, worker)
    await openBoard()
    return null
  })

  const readWorkers = createWorkerReader(runOrca)
  const finder = createFinder(readBoard, known)
  // 항목 없는 대화와 워커의 대시보드(src/loose.ts)
  const looseReader = createLooseReader(runOrca, readWorkers)
  async function find(id: string, signal: AbortSignal) {
    const found = await finder.find(id, signal)
    const { item, on } = found
    // 항목 목록에는 이어서 맡긴 일이 나오지 않아 항목을 한 번 더 읽는다.
    const args = ['bot', 'item', 'show', String(item.number), ...on]
    const shown = (await runOrca(args, signal)) as { item: { links: DispatchLink[] } }
    const workers = await readWorkers(id, shown.item.links, known.owners, on, !on.length, signal)
    return { ...found, ...workers }
  }
  async function taskRead({ id }: { id: string }, signal: AbortSignal) {
    if (itemless(id)) return looseReader.read(await finder.loose(id, signal), Date.now(), signal)
    const { task, item, events, readAt, runs, unread } = await find(id, signal)
    const open = item.question?.eventId ?? null
    const closedAt = item.status === 'done' ? (item.closedAt ?? item.updatedAt) : null
    const detail = buildDetail(task, open, events, runs, closedAt ?? readAt, closedAt)
    return { ...detail, workersUnread: unread }
  }
  async function taskUsage({ id }: { id: string }, signal: AbortSignal) {
    const { runs } = itemless(id) ? await looseReader.runs(await finder.loose(id, signal), Date.now(), signal) : await find(id, signal)
    return countSpending(runs, await claudeProjects(), FILES, signal)
  }
  orca.panels.handle('task.read', (input, { signal }) => taskRead(input, signal))
  orca.panels.handle('task.usage', (input, { signal }) => taskUsage(input, signal))

  // 대시보드 페이지가 서버에 묻는 것. 페이지가 보낸 값은 패널 요청과 같게 id만 꺼내 쓴다.
  const idOf = (input: unknown) => ({ id: String((input as { id?: unknown } | null)?.id ?? '') })
  const api: Api = {
    'avatar.read': async (input) => avatarRead(idOf(input)),
    'task.read': (input, signal) => taskRead(idOf(input), signal),
    'task.usage': (input, signal) => taskUsage(idOf(input), signal),
    // 흐름 보기가 읽는다. 패널과 같은 자료다
    'board.read': (_input, signal) => readMarked(Date.now(), signal),
    // 흐름 보기 상세의 「채팅」 단추. 패널의 chat.open과 같다. 대화로 옮겨 가며 멈추지 않게 signal을 넘기지 않는다
    'chat.open': (input) => chatOpen(idOf(input).id),
    // 0.9.39 흐름 보기 상세의 「대시보드」 단추. 패널의 task.open과 같다
    'task.open': (input) => taskOpen(idOf(input).id),
    // 0.9.30 조직도가 읽는 직원 자료. 열린 항목은 board.read로 따로 읽는다
    'org.chart': (_input, signal) => readChart(runOrca, Date.now(), { here: systemComputerName, remote: remoteUsage, options: options.read, isChief }, signal),
    // 0.9.0 대시보드 오른쪽 위 이름·버전과 업데이트 상태
    'app.info': () => updater.info(),
    'update.check': () => updater.check(true)
  }

  // 0.9.59 대시보드·흐름 보기·조직도를 모두 Orca 브라우저 탭으로 연다(주인 결정). 페이지마다 서버가 따로라 이미 연 탭을 찾지 않고 누를 때마다 새로 연다.
  // 브라우저는 한 서버에 동시에 여섯 연결까지만 열고 페이지마다 SSE 연결 하나를 계속 쓰므로, 페이지마다 서버를 따로 띄운다.
  // 서버는 그 페이지가 닫히면(연결이 끊기고 10초 뒤) 스스로 꺼진다.
  const notJoined = () => new Error(tr`화면이 열린 것을 ${JOIN_MS / 1000}초 안에 확인하지 못했습니다. 탭이나 창이 없으면 다시 눌러 주세요.`)

  async function startPage(pageApi = api) {
    const server = await startDashboard({ root: ROOT, api: pageApi, awake: () => orca.storage.get('view'), log: orca.log })
    void server.closed.then(() => orca.log('대시보드 탭이 닫혀 서버를 끔'))
    return server
  }

  async function openPage(...page: Parameters<Dashboard['link']>) {
    // 한 번만 읽어 함께 쓴다. 읽지 못하면 아래 openPageTab이 기본 브라우저로 넘긴다
    const viewed = readViewed(runOrca)
    if (await openAway(viewed, ...page)) return null
    const server = await startPage()
    await openPageTab(() => server.link(...page), viewed)
    // 열기 명령은 화면을 띄우지 못해도 성공으로 끝난다. 화면이 서버에 붙은 것까지 본다(0.9.53)
    if (!(await server.joined(JOIN_MS))) {
      orca.log('대시보드 화면이 서버에 붙지 않음')
      throw notJoined()
    }
    return null
  }

  // 0.9.62 페어링된 컴퓨터의 작업 공간을 보고 있으면 그 컴퓨터에 부탁해 그 작업 공간의 새 탭으로 연다(src/door.ts).
  // 열지 못하면 거짓이고, 부른 쪽이 이 컴퓨터의 화면 서버를 띄워 기본 브라우저에 연다
  async function openAway(viewed: Promise<Viewed>, file: AwayPage['file'], { id = null, worker = null, computer }: Record<string, string | null | undefined> = {}): Promise<boolean> {
    try {
      const { worktree, environment } = await viewed
      if (!environment || !door) return false
      await door.ask(environment, { file, worktree, id, worker, server: computer ? await awayServer(computer, environment) : null })
    } catch (error) {
      orca.log(`보고 있는 다른 컴퓨터의 작업 공간에 열지 못함: ${error}`)
      return false
    }
    await openBoard().catch((error) => orca.log(`패널을 다시 보이지 못함: ${error}`))
    return true
  }

  type Environment = { id: string; name: string; installationId?: string }
  const readEnvironments = async () => ((await runOrca(['environment', 'list'])) as { environments: Environment[] }).environments

  /** 서버 대시보드로 볼 컴퓨터. 같은 컴퓨터도 연결마다 이름이 달라 설치 번호로 적는다 */
  async function awayServer(name: string, environment: string): Promise<AwayPage['server']> {
    const found = (await readEnvironments()).find((one) => computerName(one.name) === name)
    if (found?.id === environment) return { name, installation: null }
    if (!found?.installationId) throw new Error('볼 컴퓨터의 설치 번호를 모름')
    return { name, installation: found.installationId }
  }

  // 다른 컴퓨터가 부탁한 화면. 그 컴퓨터에서 보므로 여기서 대화를 열거나 이 컴퓨터의 플러그인을 업데이트하는 단추는 받지 않는다
  async function showAway({ file, worktree, id, worker, server: shown }: AwayPage) {
    let computer = shown?.name
    if (shown?.installation) {
      const found = (await readEnvironments()).find((one) => one.installationId === shown.installation)
      if (!found) throw new Error('볼 컴퓨터가 이 컴퓨터에 페어링되어 있지 않음')
      computer = computerName(found.name)
    }
    const { 'chat.open': _chat, 'update.check': _update, ...rest } = api
    const server = await startPage({ ...rest, 'task.open': (input) => taskOpenAway(idOf(input).id, worktree) })
    const here = shown && !shown.installation ? '1' : undefined
    return { link: server.link(file, { away: '1', id: id ?? undefined, worker: worker ?? undefined, computer, here }), joined: server.joined(JOIN_MS) }
  }

  /** 다른 컴퓨터가 보는 흐름 보기의 「대시보드」 단추. 같은 작업 공간에 새 탭으로 연다 */
  async function taskOpenAway(id: string, worktree: string) {
    await finder.check(id)
    const { link, joined } = await showAway({ file: 'index', worktree, id, worker: null, server: null })
    // 실패한 까닭에는 한 번짜리 주소가 들어 있어 넘기지 않는다
    await runOrca(['open-url', '--url', link, '--worktree', worktree]).catch(() => {
      throw new Error(tr`Orca 탭을 열지 못했습니다.`)
    })
    if (!(await joined)) throw notJoined()
    return null
  }
  door?.listen(showAway)

  // worker는 카드의 워커 줄에서 고른 워커. 대시보드가 그 막대를 강조한다
  async function taskOpen(id: string, worker?: unknown) {
    await finder.check(id)
    return openPage('index', { id, worker: typeof worker === 'string' ? worker : undefined })
  }
  orca.panels.handle('task.open', async ({ id, worker }) => taskOpen(id, worker))
  // 0.9.39 페어링된 서버. 답에는 접속 주소도 있으므로 이름만 넘긴다
  orca.panels.handle('servers.read', async () => {
    const { environments } = (await runOrca(['environment', 'list'])) as { environments: { name: string }[] }
    return environments.map(({ name }) => computerName(name))
  })
  // 「남은 작업」 옆 「흐름 보기」. computer가 있으면 서버 대시보드로, 그 컴퓨터의 작업만 보인다(0.9.39)
  orca.panels.handle('flow.open', async (input) => openPage('flow', { computer: input?.computer }))
  // 0.9.31 조직 탭의 「조직도」
  orca.panels.handle('orgchart.open', async () => openPage('org'))
  // 「Hossam OrcaBoard 열기」는 열린 패널이 사무실 탭에 있어도 작업 현황 탭을 보인다.
  orca.commands.register('open', async () => {
    await orca.storage.set('tab', 'board')
    orca.panels.post('panel.tab', { tab: 'board' })
    return openBoard()
  })

  office(orca)
}

export { deactivate } from './office/worker'
