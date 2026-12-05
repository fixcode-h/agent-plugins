// 用法：node --test ue/server/lua-build/reload-names.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchLoaded, moduleFile, normModule, parseSources } from './module-names.ts'

// reload 不生效（2026-12-05）：模块名写法对齐、取脚本工具输出的「模块名=文件路径」
test('模块名按已加载的写法对上，取脚本工具的输出认得出', async () => {
  const r = matchLoaded(['UI.BagPanel', 'Main', 'Nope'], ['UI/BagPanel', 'main'])
  assert.deepEqual(r, { hit: ['UI/BagPanel', 'main'], skipped: 1 })
  assert.equal(moduleFile('UI.BagPanel'), 'UI/BagPanel.lua')
  assert.equal(moduleFile('UI/BagPanel'), 'UI/BagPanel.lua')
  const out = [
    '编译中…',
    'UI/BagPanel=C:/Proj/Saved/luac/UI/BagPanel.luac',
    'main\t"Content/Script/Main.lua"',
    'other=x.lua',
  ].join('\r\n')
  assert.deepEqual(parseSources(out, ['UI/BagPanel', 'main'], normModule), {
    'UI/BagPanel': 'C:/Proj/Saved/luac/UI/BagPanel.luac',
    main: 'Content/Script/Main.lua',
  })
})
