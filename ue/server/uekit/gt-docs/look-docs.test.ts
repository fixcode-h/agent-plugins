// ue_gametest look what=docs（look-docs.ts）。用法：node --test ue/server/uekit/gt-docs/look-docs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { docActions, lookDocs } from './look-docs.ts'
import { GT_DOCS } from './bundle.gen.ts'

test('打包的文档带动作清单、三份文档、配方和做法的小节', () => {
  assert.ok(GT_DOCS.actions.some((a) => a.name === 'events.watch'))
  for (const prefix of ['test#', 'script#', 'ref#', 'recipe#', 'guide#'])
    assert.ok(GT_DOCS.sections.some((s) => s.id.startsWith(prefix)))
})

test('不给 query 回目录', () => {
  const r = lookDocs()
  assert.ok(Array.isArray(r.toc) && r.toc.length > 20)
})

test('查 events.watch 能拿到动作一行和讲日志匹配规则的那一节（截图里 Agent 去源码查的）', () => {
  const r = lookDocs('events.watch log')
  assert.equal(r.actions?.[0]?.name, 'events.watch')
  const text = (r.sections ?? []).map((s) => s.text).join('\n')
  assert.match(text, /不分大小写/)
  assert.match(text, /@events\.<as>|`@events/)
})

test('给小节 id 只回那一节', () => {
  const r = lookDocs('script#4.5')
  assert.equal(r.sections?.length, 1)
  assert.equal(r.sections?.[0]?.id, 'script#4.5')
})

test('结果不超过 STRUCT_MAX', () => {
  for (const q of ['obj', 'cond', '守护', 'click', '对象引用 ident'])
    assert.ok(JSON.stringify(lookDocs(q)).length < 12000, q)
})

test('查不到给提示和目录 id', () => {
  const r = lookDocs('完全不存在的词zzzz')
  assert.ok(r.note)
})

test('动作清单按名字筛', () => {
  const r = docActions('obj.')
  assert.ok(r.count >= 5)
  assert.ok(r.actions.every((a) => a.name.includes('obj.') || a.summary.toLowerCase().includes('obj.')))
})

test('配方按名字能查到，片段是 v5 写法', () => {
  const r = lookDocs('三段骨架')
  assert.equal(r.sections?.[0]?.id, 'recipe#三段骨架')
  assert.match(r.sections?.[0]?.text ?? '', /"setup"/)
})

test('打包内容里没有历史写法和禁用的项目接口', () => {
  const all = GT_DOCS.sections.map((s) => s.text).join('\n')
  assert.doesNotMatch(all, /"schemaVersion":\s*[1-4]\b/)
  assert.doesNotMatch(all, /项目\.\w+Test/)
})
