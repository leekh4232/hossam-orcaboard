import { assert, test } from 'orca/testing'
import { movedPath, settleDataDir, type DirFs } from './datadir'

const ORCA = '/home/me/.orca'
const OLD = '/home/me/.orca/hossam-office-manager'
const NEW = '/home/me/.orca/hossam-orcaboard'

/** 경로 → 'dir' 또는 파일 내용. fail에 든 경로로 옮기려 하면 실패 */
function memFs(entries: Record<string, string>, fail: Set<string> = new Set()) {
  const tree = new Map(Object.entries(entries))
  const renames: string[] = []
  const fs: DirFs = {
    async kind(p) {
      return tree.has(p) ? (tree.get(p) === 'dir' ? 'dir' : 'file') : null
    },
    async list(dir) {
      return [...tree.keys()].filter((k) => k.startsWith(dir + '/') && !k.slice(dir.length + 1).includes('/')).map((k) => k.slice(dir.length + 1))
    },
    async rename(from, to) {
      if (fail.has(from)) throw Object.assign(new Error(`EBUSY ${from}`), { code: 'EBUSY' })
      if (tree.has(to) && tree.get(to) !== 'dir') throw new Error('시험: 덮어쓰기 시도')
      for (const k of [...tree.keys()]) {
        if (k === from || k.startsWith(from + '/')) {
          const v = tree.get(k)!
          tree.delete(k)
          tree.set(to + k.slice(from.length), v)
        }
      }
      renames.push(`${from} -> ${to}`)
    },
    async rmdirEmpty(dir) {
      if ([...tree.keys()].some((k) => k.startsWith(dir + '/'))) throw new Error('ENOTEMPTY')
      tree.delete(dir)
    }
  }
  return { fs, tree, renames }
}

const OLD_DATA = {
  [OLD]: 'dir',
  [`${OLD}/guides.json`]: '{}',
  [`${OLD}/org.json`]: '{}',
  [`${OLD}/journal`]: 'dir',
  [`${OLD}/journal/2026-12.jsonl`]: '기록',
  [`${OLD}/backups`]: 'dir',
  [`${OLD}/backups/soul`]: 'dir',
  [`${OLD}/backups/soul/개발팀장-1.md`]: '# 사본',
  [`${OLD}/backups/주인이 넣은 사본.txt`]: '주인 파일',
  [`${OLD}/restore-points`]: 'dir'
}

test('자료 폴더: 옛 폴더만 있으면 통째로 옮김(안의 것 모두)', async () => {
  const { fs, tree, renames } = memFs(OLD_DATA)
  const out = await settleDataDir(fs, ORCA)
  assert.deepEqual([out.outcome, out.dir], ['moved', NEW])
  assert.deepEqual(renames, [`${OLD} -> ${NEW}`])
  assert.equal(tree.has(OLD), false)
  assert.equal(tree.get(`${NEW}/backups/주인이 넣은 사본.txt`), '주인 파일')
  assert.equal(tree.get(`${NEW}/journal/2026-12.jsonl`), '기록')
})

test('자료 폴더: 새 폴더만 있거나 둘 다 없으면 아무것도 하지 않음', async () => {
  const onlyNew = memFs({ [NEW]: 'dir', [`${NEW}/org.json`]: '{}' })
  assert.deepEqual([(await settleDataDir(onlyNew.fs, ORCA)).outcome, onlyNew.renames], ['new', []])
  const none = memFs({})
  const out = await settleDataDir(none.fs, ORCA)
  assert.deepEqual([out.outcome, out.dir, out.message, none.renames], ['fresh', NEW, '', []])
})

test('자료 폴더: 새 폴더에 다른 파일만 있으면 항목을 하나씩 옮기고 그 파일은 그대로, 빈 옛 폴더는 지움', async () => {
  const { fs, tree } = memFs({ ...OLD_DATA, [NEW]: 'dir', [`${NEW}/current.example`]: 'id' })
  const out = await settleDataDir(fs, ORCA)
  assert.deepEqual([out.outcome, out.dir], ['moved', NEW])
  assert.equal(tree.get(`${NEW}/current.example`), 'id')
  assert.equal(tree.get(`${NEW}/guides.json`), '{}')
  assert.equal(tree.get(`${NEW}/backups/soul/개발팀장-1.md`), '# 사본')
  assert.equal(tree.has(OLD), false)
})

test('자료 폴더: 둘 다 있고 이름이 겹치면 아무것도 옮기지 않고 새 폴더를 쓰며 알림', async () => {
  const extras: Record<string, string>[] = [{ [`${NEW}/journal`]: 'dir' }, { [`${NEW}/GUIDES.JSON`]: '{}' }]
  for (const extra of extras) {
    const { fs, tree, renames } = memFs({ ...OLD_DATA, [NEW]: 'dir', ...extra })
    const before = new Map(tree)
    const out = await settleDataDir(fs, ORCA)
    assert.deepEqual([out.outcome, out.dir, renames], ['both', NEW, []])
    assert.match(out.message, /옛 자료 폴더 .*남아 있습니다/)
    assert.deepEqual([...tree], [...before])
  }
  // 플러그인 이름이 아니어도 옛 폴더의 항목 이름이 새 폴더에 있으면 충돌
  const { fs, renames } = memFs({ [OLD]: 'dir', [`${OLD}/메모.txt`]: '옛', [NEW]: 'dir', [`${NEW}/메모.txt`]: '새' })
  const out = await settleDataDir(fs, ORCA)
  assert.deepEqual([out.outcome, renames], ['both', []])
  assert.match(out.message, /메모\.txt/)
})

test('자료 폴더: 옮기다 실패하면 옮긴 것을 되돌리고 옛 폴더를 씀', async () => {
  // 통째로 옮기기 실패
  const whole = memFs(OLD_DATA, new Set([OLD]))
  const a = await settleDataDir(whole.fs, ORCA)
  assert.deepEqual([a.outcome, a.dir], ['failed', OLD])
  assert.equal(whole.tree.get(`${OLD}/guides.json`), '{}')
  // 하나씩 옮기다 셋째에서 실패 → 앞의 둘을 되돌림
  const { fs, tree } = memFs({ ...OLD_DATA, [NEW]: 'dir', [`${NEW}/current.example`]: 'id' }, new Set([`${OLD}/journal`]))
  const before = [...tree.keys()].filter((k) => k.startsWith(OLD)).sort()
  const b = await settleDataDir(fs, ORCA)
  assert.deepEqual([b.outcome, b.dir], ['failed', OLD])
  assert.match(b.message, /EBUSY/)
  assert.deepEqual([...tree.keys()].filter((k) => k.startsWith(OLD)).sort(), before)
  assert.deepEqual([...tree.keys()].filter((k) => k.startsWith(NEW + '/')), [`${NEW}/current.example`])
})

test('자료 폴더: 새 이름이 파일이면 옮기지 않고 옛 폴더를 씀', async () => {
  const { fs, renames } = memFs({ ...OLD_DATA, [NEW]: '파일' })
  const out = await settleDataDir(fs, ORCA)
  assert.deepEqual([out.outcome, out.dir, renames], ['failed', OLD, []])
})

test('옛 기록의 옛 자료 폴더 경로는 옮긴 곳으로 읽음(맥·윈도우)', () => {
  const data = { dir: NEW, oldDir: OLD }
  assert.equal(movedPath(`${OLD}/restore-points/p1`, data), `${NEW}/restore-points/p1`)
  assert.equal(movedPath(`${OLD}-x/a`, data), `${OLD}-x/a`)
  assert.equal(movedPath(`${OLD}/a`, { dir: OLD, oldDir: OLD }), `${OLD}/a`)
  const win = { dir: 'C:\\Users\\me\\.orca\\hossam-orcaboard', oldDir: 'C:\\Users\\me\\.orca\\hossam-office-manager' }
  assert.equal(movedPath('C:\\Users\\me\\.orca\\hossam-office-manager\\guides.json', win), 'C:\\Users\\me\\.orca\\hossam-orcaboard\\guides.json')
})
