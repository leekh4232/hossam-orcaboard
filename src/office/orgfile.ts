// Orcaboard가 읽는 공유 파일 `~/.orca/hossam-office-manager/org.json`의 내용. 비밀값은 넣지 않는다.
import type { Org, Usage } from './protocol'

export function orgFileText(org: Org, usage: Usage | null, now: number, policy: string[] = []): string {
  const data = {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    bots: org.bots.map((b) => ({ name: b.name, role: b.role, agent: b.agent, model: b.model, effort: b.effort, purpose: b.purpose, paused: b.paused })),
    policy,
    drift: org.drift,
    usage: usage
      ? {
          warnings: usage.warnings,
          workers: usage.workers,
          workerLimit: usage.workerLimit,
          meters: usage.meters.map((m) => ({ agent: m.agent, window: m.window, usedPercent: m.usedPercent, limit: m.limit, warn: m.warn, resetsAt: m.resetsAt })),
          readAt: new Date(usage.readAt).toISOString()
        }
      : null
  }
  return JSON.stringify(data, null, 2) + '\n'
}
