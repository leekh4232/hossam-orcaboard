import { assert, test } from 'orca/testing'
import { copyCommands } from './clipboard'

test('복사 명령: 리눅스는 wl-copy와 xclip을 차례로 해 본다', () => {
  assert.deepEqual(copyCommands('darwin').map(([file]) => file), ['/usr/bin/pbcopy'])
  assert.match(copyCommands('win32')[0][0], /powershell\.exe$/)
  assert.deepEqual(copyCommands('linux').map(([file]) => file).sort(), ['wl-copy', 'xclip'])
})
