// validate 的修复草稿（fixes/）：能机械改的错给出 edits，套上后再校验不再报。用法：node --test ue/server/uekit/gt-author/fixes.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEditOps, type GtScript } from '../../../shared/gt-script/index.ts'
import { offlineChecks } from './checks/index.ts'
import { buildFixes } from './fixes/index.ts'
import { makeEnv, runChecks } from './validate.ts'

const check = (doc: GtScript) => runChecks(offlineChecks(), makeEnv(doc as never, '', '/nonexistent', '/nonexistent'))

const broken = (): GtScript =>
  ({
    kind: 'gametest-scenario',
    schemaVersion: 5,
    vars: { count: 0 },
    objects: { shop: { class: 'WBP_Shop', ident: [{ prop: '@self.ShopId', op: 'eq', value: 1 }] } },
    steps: [
      { id: 's1', action: 'assert', title: '有一件', note: 'x', cond: '$count > 1' },
      { id: 's2', action: 'assert', note: 'x', cond: { expr: '$cuont > 1' } },
      { id: 's3', action: 'click', note: 'x', obj: 'shop', part: 'BtnBuy', timeoutM: 3 },
      { id: 's4', action: 'assert', note: 'x', cond: { obj: 'shop', prop: '@TxtTitle:text', op: 'eq', value: 'a' } },
    ],
  }) as GtScript

test('旧路径、$变量拼错、obj 平铺、字段拼错、没写 title 都给出改法，套上 edits 后不再报', async () => {
  const doc = broken()
  const r = await check(doc)
  const fx = buildFixes(doc, [...r.errors, ...r.warnings])
  assert.ok(fx)
  const codes = new Set(fx.changes.map((c) => c.code))
  for (const c of ['path_old', 'var_undefined', 'param_missing', 'unknown_field', 'no_title'])
    assert.ok(codes.has(c), c)
  const applied = applyEditOps(doc, fx.edits)
  assert.ok(!('error' in applied))
  const again = await check(applied.doc)
  assert.deepEqual(again.errors, [])
  assert.deepEqual(
    again.warnings.map((w) => w.code),
    [],
  )
  const s3 = applied.doc.steps?.[2] as Record<string, unknown>
  assert.deepEqual(s3.target, { obj: 'shop', part: 'BtnBuy' })
  assert.equal(s3.timeoutMs, 3)
  assert.equal('obj' in s3, false)
  // 原样的脚本不被改
  assert.equal((doc.steps?.[2] as Record<string, unknown>).obj, 'shop')
})

test('拿不准的不猜：$变量和谁都不像、字段名差太多', async () => {
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [{ id: 's1', action: 'assert', title: 't', note: 'n', cond: { expr: '$zzqqyy > 1' } }],
  } as GtScript
  const r = await check(doc)
  assert.ok(r.errors.some((e) => e.code === 'var_undefined'))
  assert.equal(buildFixes(doc, [...r.errors, ...r.warnings]), undefined)
})

test('UE 报的字段拼错（不认识字段 X（可用：…））也能改', () => {
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [{ id: 's1', action: 'obj.call', title: 't', obj: 'a', function: 'F', saveas: 'r' }],
  } as GtScript
  const fx = buildFixes(doc, [
    {
      id: 's1',
      path: 'steps.0',
      code: 'unknown_field',
      message: 'obj.call 不认识字段 saveas（可用：obj、function、args、saveAs）',
    },
  ])
  assert.deepEqual(fx?.edits, [{ op: 'set', id: 's1', fields: { saveas: null, saveAs: 'r' } }])
})
