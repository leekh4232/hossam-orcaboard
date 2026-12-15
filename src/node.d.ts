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
  ): { stdin: { end(text: string, encoding: 'utf8'): void } | null }
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
}
declare module 'node:fs/promises' {
  export function readdir(path: string): Promise<string[]>
  export function readFile(path: string): Promise<Uint8Array>
  export function mkdir(path: string, options: { recursive: boolean }): Promise<unknown>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readdir(
    path: string,
    options: { withFileTypes: true }
  ): Promise<{ name: string; isDirectory(): boolean }[]>
  export function stat(path: string): Promise<{ mtimeMs: number }>
  export function writeFile(path: string, data: string): Promise<void>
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
declare module 'node:crypto' {
  export function randomBytes(size: number): { toString(encoding: 'base64url'): string }
}
declare module 'node:http' {
  export interface IncomingMessage extends AsyncIterable<Uint8Array> {
    method?: string
    url?: string
  }
  export interface ServerResponse {
    readonly headersSent: boolean
    readonly writableEnded: boolean
    writeHead(status: number, headers: Record<string, string>): this
    write(chunk: string): boolean
    end(body?: string | Uint8Array): void
    on(event: 'close', listener: () => void): this
  }
  export interface Server {
    listen(port: number, host: string, callback: () => void): this
    address(): { port: number } | string | null
    close(callback?: () => void): this
    closeAllConnections(): void
    once(event: 'error', listener: (error: Error) => void): this
  }
  export function createServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Server
}
declare module 'node:url' {
  export function fileURLToPath(url: URL): string
}
