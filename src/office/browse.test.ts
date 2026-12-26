import { assert, test } from 'orca/testing'
import { answering, browse, resolvePath, type BrowseFs } from './browse'

/** 경로 → 아래 폴더 이름. 값이 문자열이면 그 code로 읽기 실패 */
function fakeFs(tree: Record<string, string[] | string>, drives: string[] = []): BrowseFs {
  return {
    async list(dir) {
      const entry = tree[dir]
      if (entry === undefined) throw Object.assign(new Error('없음'), { code: 'ENOENT' })
      if (typeof entry === 'string') throw Object.assign(new Error(entry), { code: entry })
      return entry.map((name) => ({ name, dir: !/\.(txt|zip)$/i.test(name) }))
    },
    async drives() {
      return drives
    }
  }
}

test('찾아보기 경로: ~는 홈, 상대 경로는 거절, 끝의 /는 뗌', () => {
  assert.equal(resolvePath('', '/home/me', 'darwin'), '/home/me')
  assert.equal(resolvePath('~/Dropbox/', '/home/me', 'darwin'), '/home/me/Dropbox')
  assert.equal(resolvePath('/', '/home/me', 'darwin'), '/')
  assert.equal(resolvePath('Dropbox', '/home/me', 'darwin'), null)
})

test('찾아보기 경로(윈도우): 드라이브 문자와 \\, 「D:」는 그 드라이브 맨 위, 드라이브 없는 \\는 거절', () => {
  const home = 'C:\\Users\\me'
  assert.equal(resolvePath('~\\Dropbox', home, 'win32'), 'C:\\Users\\me\\Dropbox')
  assert.equal(resolvePath('D:', home, 'win32'), 'D:\\')
  assert.equal(resolvePath('d:/backups/', home, 'win32'), 'd:\\backups')
  assert.equal(resolvePath('\\backups', home, 'win32'), null)
  assert.equal(resolvePath('\\\\nas\\share\\hom', home, 'win32'), '\\\\nas\\share\\hom')
})

test('찾아보기: 아래 폴더만 이름순으로, 숨김 폴더는 감추고 수만 셈', async () => {
  const fs = fakeFs({ '/home/me': ['Dropbox', '.config', 'notes.txt', 'Apps', '.ssh'] })
  const out = await browse('/home/me', { home: '/home/me', platform: 'darwin', fs })
  assert.deepEqual(out.folders.map((f) => f.path), ['/home/me/Apps', '/home/me/Dropbox'])
  assert.deepEqual([out.parent, out.hidden, out.roots, out.error], ['/home', 2, ['/'], ''])
  assert.deepEqual(out.zips, [])
  // 0.8.8: 가져오기에서 고를 zip 파일(새 것부터, 숨김 파일은 뺌)
  const zipFs = fakeFs({ '/b': ['orcaboard-backup-mac-20261216-0900.zip', 'orcaboard-backup-mac-20261217-0900.ZIP', '.x.zip', 'hom-backup-old', 'a.txt'] })
  const z = await browse('/b', { home: '/home/me', platform: 'darwin', fs: zipFs })
  assert.deepEqual(z.zips.map((f) => f.path), ['/b/orcaboard-backup-mac-20261217-0900.ZIP', '/b/orcaboard-backup-mac-20261216-0900.zip'])
  assert.deepEqual(z.folders.map((f) => f.name), ['hom-backup-old'])
  const top = await browse('/', { home: '/home/me', platform: 'darwin', fs: fakeFs({ '/': ['home'] }) })
  assert.equal(top.parent, null)
})

test('찾아보기(윈도우): 드라이브 목록, 맨 위의 상위는 없음, 시스템 폴더는 숨김', async () => {
  const fs = fakeFs({ 'C:\\': ['Users', '$Recycle.Bin', 'System Volume Information', 'Program Files'] }, ['C:\\', 'D:\\'])
  const out = await browse('C:', { home: 'C:\\Users\\me', platform: 'win32', fs })
  assert.deepEqual(out.folders.map((f) => f.path), ['C:\\Program Files', 'C:\\Users'])
  assert.deepEqual([out.path, out.parent, out.hidden, out.roots], ['C:\\', null, 2, ['C:\\', 'D:\\']])
  const sub = await browse('C:\\Users', { home: 'C:\\Users\\me', platform: 'win32', fs: fakeFs({ 'C:\\Users': ['me'] }) })
  assert.deepEqual([sub.parent, sub.folders[0].path], ['C:\\', 'C:\\Users\\me'])
})

test('찾아보기: 읽지 못하는 폴더는 멈추지 않고 까닭을 적고, 상위로는 갈 수 있음', async () => {
  const fs = fakeFs({ '/home/me/locked': 'EACCES', '/home/me/a.txt': 'ENOTDIR' })
  const opts = { home: '/home/me', platform: 'darwin', fs }
  const locked = await browse('/home/me/locked', opts)
  assert.deepEqual([locked.error, locked.parent, locked.folders], ['이 폴더를 읽을 권한이 없습니다.', '/home/me', []])
  assert.equal((await browse('/home/me/none', opts)).error, '없는 폴더입니다.')
  assert.equal((await browse('/home/me/a.txt', opts)).error, '폴더가 아닙니다.')
  assert.equal((await browse('Dropbox', opts)).error, '전체 경로로 적어 주세요.')
})

test('찾아보기(윈도우): 답하지 않는 네트워크 드라이브를 기다리지 않음', async () => {
  const probe = (drive: string) => (drive === 'Z:' ? new Promise(() => undefined) : drive === 'Q:' ? Promise.reject(new Error('없음')) : Promise.resolve())
  assert.deepEqual(await answering(['C:', 'Q:', 'Z:', 'D:'], probe, 20), ['C:', 'D:'])
})
