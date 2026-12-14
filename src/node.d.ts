// 이 플러그인이 쓰는 Node 기능만 적은 타입. @types/node를 설치하지 않으려고 둔다.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      env?: Record<string, string | undefined>
      timeout?: number
      maxBuffer?: number
      windowsHide?: boolean
      signal?: AbortSignal
    },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): unknown
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
}
declare module 'node:fs/promises' {
  export function readdir(path: string): Promise<string[]>
  export function readFile(path: string): Promise<Uint8Array>
}
declare module 'node:os' {
  export function homedir(): string
}
declare const Buffer: { from(bytes: Uint8Array): { toString(encoding: 'base64'): string } }
declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
}
declare const process: {
  execPath: string
  platform: string
  env: Record<string, string | undefined>
}
