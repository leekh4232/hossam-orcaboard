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
      windowsVerbatimArguments?: boolean
    },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): { stdin: { end(text: string, encoding: 'utf8'): void } | null }
  /** 0.9.55 리눅스의 브라우저 열기와 클립보드: 출력을 받지 않음 */
  export function spawn(
    file: string,
    args: readonly string[],
    options: { detached?: boolean; stdio: 'ignore' | ['pipe', 'ignore', 'ignore']; env?: Record<string, string | undefined>; timeout?: number; windowsHide?: boolean }
  ): {
    stdin: { on(event: 'error', listener: (error: Error) => void): void; end(text: string, encoding: 'utf8'): void }
    unref(): void
    on(event: 'exit', listener: (code: number | null) => void): void
    on(event: 'error', listener: (error: Error) => void): void
  }
  /** 0.9.0 자동 업데이트: 워커와 떨어진 프로세스로 설치 명령을 실행 */
  export function spawn(
    file: string,
    args: readonly string[],
    options: {
      detached?: boolean
      stdio?: ['ignore', number, number]
      env?: Record<string, string | undefined>
      windowsHide?: boolean
    }
  ): {
    unref(): void
    on(event: 'exit', listener: (code: number | null) => void): void
    on(event: 'error', listener: (error: Error) => void): void
  }
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readFileSync(path: string): Uint8Array
  export function writeFileSync(path: string, data: string | Uint8Array): void
  export function mkdirSync(path: string): void
  export function symlinkSync(target: string, path: string): void
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}
declare module 'node:fs/promises' {
  export function readdir(path: string): Promise<string[]>
  export function readFile(path: string): Promise<Uint8Array>
  export function mkdir(path: string, options?: { recursive: boolean; mode?: number }): Promise<unknown>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readdir(
    path: string,
    options: { withFileTypes: true }
  ): Promise<{ name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[]>
  export function stat(path: string): Promise<{ mtimeMs: number; size: number; mode: number; isDirectory(): boolean }>
  export function access(path: string): Promise<void>
  export function writeFile(path: string, data: string): Promise<void>
  export function writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>
  export function writeFile(path: string, data: Uint8Array): Promise<void>
  /** 새 파일(있으면 EEXIST)에 쓰고 디스크까지 내려 보냄 */
  export function open(path: string, flags: 'wx'): Promise<{ writeFile(data: Uint8Array): Promise<void>; sync(): Promise<void>; close(): Promise<void> }>
  /** 0.9.40 조직 설정 명령의 요청·답 파일과 실행 파일 */
  export function writeFile(path: string, data: string, options: { mode: number }): Promise<void>
  export function chmod(path: string, mode: number): Promise<void>
  export function mkdtemp(prefix: string): Promise<string>
  export function symlink(target: string, path: string): Promise<void>
  export function rm(path: string, options: { force: true }): Promise<void>
  export function appendFile(path: string, data: string, encoding: 'utf8'): Promise<void>
  export function lstat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number }>
  export function realpath(path: string): Promise<string>
  export function rename(from: string, to: string): Promise<void>
  export function rmdir(path: string): Promise<void>
  /** 0.9.14 동기화가 남긴 폴더 지우기 */
  export function rm(path: string, options: { recursive: true }): Promise<void>
  export function open(path: string, flags: 'w'): Promise<{ fd: number; close(): Promise<void> }>
  export function open(
    path: string,
    flags: 'r'
  ): Promise<{ read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>; close(): Promise<void> }>
}
declare module 'node:zlib' {
  export function deflateRawSync(data: Uint8Array): Uint8Array
  export function inflateRawSync(data: Uint8Array, options?: { maxOutputLength?: number }): Uint8Array
  /** 0.9.1 원격 봇 그림: 올린 사진을 줄인 PNG(zlib 형식) */
  export function deflateSync(data: Uint8Array, options?: { level?: number }): Uint8Array
  export function inflateSync(data: Uint8Array, options?: { maxOutputLength?: number }): Uint8Array
}
declare module 'node:os' {
  export function homedir(): string
  export function hostname(): string
  export function tmpdir(): string
  /** 불편한 점 보내기: 이슈에 적는 운영체제 이름과 버전 */
  export function release(): string
  export function version(): string
}
declare const Buffer: {
  from(bytes: Uint8Array): { toString(encoding: 'base64'): string }
  from(data: string, encoding: 'utf16le'): Uint8Array
  from(data: string, encoding: 'base64'): Uint8Array & { toString(encoding?: 'base64'): string }
  concat(list: Uint8Array[]): Uint8Array
}
declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
  export function isAbsolute(path: string): boolean
  export function basename(path: string): string
  type PathApi = {
    dirname(path: string): string
    join(...parts: string[]): string
    isAbsolute(path: string): boolean
    normalize(path: string): string
  }
  export const posix: PathApi
  export const win32: PathApi
}
declare const process: {
  execPath: string
  argv: string[]
  exitCode?: number
  pid: number
  platform: string
  versions: Record<string, string | undefined>
  env: Record<string, string | undefined>
}
declare module 'node:crypto' {
  export function randomBytes(size: number): { toString(encoding: 'base64url' | 'hex'): string }
  export function createHash(algorithm: 'sha256'): {
    update(data: string, encoding: 'utf8'): { digest(encoding: 'hex'): string }
    update(data: Uint8Array): { digest(encoding: 'hex'): string }
  }
}
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean })
    prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] }
    close(): void
  }
}
declare module 'node:http' {
  export interface IncomingMessage extends AsyncIterable<Uint8Array> {
    method?: string
    url?: string
    headers: { cookie?: string; origin?: string; host?: string; 'sec-fetch-site'?: string }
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
