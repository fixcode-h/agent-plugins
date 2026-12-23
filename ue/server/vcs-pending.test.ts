import { test } from 'node:test'
import assert from 'node:assert/strict'
import { viewOf } from './vcs-pending.ts'

test('版本管理：只留项目目录下的资源，路径相对项目根，资源补包路径，P4 比 #have', () => {
  const v = viewOf(
    {
      vcs: 'p4',
      root: 'D:/WS',
      label: 'hong_ws',
      groups: [
        {
          id: 'default',
          kind: 'default',
          files: [
            { path: 'd:/WS/Game/Content/UI/WBP_Menu.uasset', action: 'edit', have: 5, head: 7, behind: true },
            { path: 'D:/WS/Engine/Source/X.cpp', action: 'edit' },
          ],
        },
        {
          id: '12345',
          kind: 'changelist',
          desc: '修菜单',
          files: [
            { path: 'D:/WS/Game/Source/Game/Hero.cpp', action: 'add' },
            { path: 'D:/WS/Game/Plugins/Kit/Content/Maps/L_Test.umap', action: 'edit', unresolved: true },
          ],
        },
        { id: '12346', kind: 'changelist', files: [{ path: 'D:/WS/Other/a.txt', action: 'edit' }] },
      ],
    },
    'D:\\WS\\Game\\',
  )
  assert.equal(v.base, '#have')
  assert.equal(v.label, 'hong_ws')
  assert.deepEqual(
    v.groups.map((g) => [g.id, g.files.map((f) => [f.rel, f.pkg])]),
    [
      ['default', [['Content/UI/WBP_Menu.uasset', '/Game/UI/WBP_Menu']]],
      [
        '12345',
        // Hero.cpp 不是资源：不列
        [['Plugins/Kit/Content/Maps/L_Test.umap', '/Kit/Maps/L_Test']],
      ],
    ],
  )
  assert.equal(v.groups[0].files[0].behind, true)
  assert.equal(v.groups[1].files[0].unresolved, true, '同步过还没 resolve 的带给网页')
  assert.equal(v.groups[1].desc, '修菜单')
})

test('版本管理：没有版本管理时原样带回说明，不给 base', () => {
  const v = viewOf({ vcs: 'none', root: '/p', groups: [], note: '这个目录不在 Git / P4 工作区里。' }, '/p')
  assert.deepEqual(v, { vcs: 'none', groups: [], note: '这个目录不在 Git / P4 工作区里。' })
})
