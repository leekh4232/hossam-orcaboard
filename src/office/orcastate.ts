// Orca가 저장한 봇 상태를 읽기만 한다. CLI에 읽는 명령이 없는 것(봇 모델·강도, 항목 수)만 여기서 읽는다.
// Orca 1.4.310 확인: profiles/<프로필>/profile-state.db의 profile_state_documents(domain 'bots') payload에
// 봇마다 launch.model·launch.options.effort가 있고, launch가 없으면 Orca 기본값. 항목은 bot-items.sqlite의 items 표
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type Launch = { model: string | null; effort: string | null }
export type RawStateBot = { id?: string; launch?: { model?: string; options?: { effort?: string } } | null }

/** 운영체제별 Orca 사용자 자료 폴더. Orca가 넘겨 준 ORCA_USER_DATA_PATH가 먼저 */
export function userDataPath(env: Record<string, string | undefined>, platform: string, home: string): string {
  if (env.ORCA_USER_DATA_PATH) return env.ORCA_USER_DATA_PATH
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'orca')
  if (platform === 'win32') return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'orca')
  return join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'orca')
}

export function launchesOf(payload: string): Map<string, Launch> {
  const list = JSON.parse(payload) as RawStateBot[]
  const out = new Map<string, Launch>()
  for (const b of Array.isArray(list) ? list : []) {
    if (!b.id) continue
    out.set(b.id, { model: b.launch?.model ?? null, effort: b.launch?.options?.effort ?? null })
  }
  return out
}

/** 끝나지 않은 항목(done·canceled 말고) 수를 봇 id별로 */
export function openCounts(rows: { owner: string | null; n: number }[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of rows) if (r.owner) out.set(r.owner, (out.get(r.owner) ?? 0) + r.n)
  return out
}

/** 지금 쓰는 Orca 프로필. 목록 파일이 없거나 읽지 못하면 처음 프로필 */
export function activeProfile(root: string): string {
  try {
    const { activeProfileId } = JSON.parse(readFileSync(join(root, 'orca-profile-index.json'), 'utf8')) as { activeProfileId?: unknown }
    if (typeof activeProfileId === 'string' && /^[A-Za-z0-9][\w-]{0,127}$/.test(activeProfileId)) return activeProfileId
  } catch {}
  return 'local-default'
}

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] }; close(): void }

async function openReadOnly(path: string): Promise<Db | null> {
  if (!existsSync(path)) return null
  const sqlite = (await import('node:sqlite')) as { DatabaseSync: new (path: string, options: { readOnly: boolean }) => Db }
  return new sqlite.DatabaseSync(path, { readOnly: true })
}

async function withDb<T>(path: string, read: (db: Db) => T): Promise<T | null> {
  const db = await openReadOnly(path)
  if (!db) return null
  try {
    return read(db)
  } finally {
    db.close()
  }
}

export function createOrcaState(root = userDataPath(process.env, process.platform, homedir())) {
  const profileDb = () => join(root, 'profiles', activeProfile(root), 'profile-state.db')
  return {
    /** 봇 id → 모델·강도. 읽지 못하면 null(화면은 HOM 기록이나 Orca 기본값) */
    launches: async (): Promise<Map<string, Launch> | null> => {
      try {
        return await withDb(profileDb(), (db) => {
          const row = db.prepare("SELECT payload FROM profile_state_documents WHERE domain = 'bots'").all()[0]
          return row ? launchesOf(String(row.payload)) : null
        })
      } catch {
        return null
      }
    },
    /** 봇 id → 진행 중 항목 수. 읽지 못하면 null */
    openItems: async (): Promise<Map<string, number> | null> => {
      try {
        return await withDb(join(root, 'bot-items.sqlite'), (db) =>
          openCounts(
            db
              .prepare("SELECT owner_bot_id AS owner, COUNT(*) AS n FROM items WHERE status NOT IN ('done', 'canceled') GROUP BY owner_bot_id")
              .all()
              .map((r) => ({ owner: r.owner as string | null, n: Number(r.n) }))
          )
        )
      } catch {
        return null
      }
    }
  }
}

export type OrcaState = ReturnType<typeof createOrcaState>
