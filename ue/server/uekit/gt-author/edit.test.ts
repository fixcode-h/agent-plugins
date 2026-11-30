// ue_gametest action=edit（gt-author/edit.ts）：按 id 改场景、改完校验、有错不写。
// 用法：node scripts/test.mjs ue server/uekit/gt-author/edit.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { scenarioRoot } from '../gt-disk.ts'
import { gtEdit } from './edit.ts'

async function project() {
  const root = await mkdtemp(path.join(tmpdir(), 'gt-edit-'))
  const scen = await scenarioRoot(root)
  await mkdir(scen, { recursive: true })
  const file = path.join(scen, 'a.json')
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [{ id: 's1', action: 'wait', until: 'seconds', seconds: 1 }],
  }
  await writeFile(file, JSON.stringify(doc, null, '\t'))
  return { ctx: { project: { id: 'p', root, name: 'p' } } as never, file }
}

// 编辑器没开：校验走离线检查
const op = async () => {
  throw new Error('编辑器没开')
}

test('edit：改完写回文件，回新步骤的 id', async () => {
  const { ctx, file } = await project()
  const r = await gtEdit(
    op,
    {
      scenario: 'a',
      edits: [
        { op: 'set', id: 's1', fields: { seconds: 2 } },
        { op: 'insert', after: 's1', step: { action: 'mark', name: 'x' } },
      ],
    },
    ctx,
  )
  assert.equal(r.saved, 'a.json')
  assert.deepEqual(r.changed, [['s1'], ['s2']])
  const doc = JSON.parse(await readFile(file, 'utf8')) as { steps: { id: string; seconds?: number }[] }
  assert.deepEqual(
    doc.steps.map((s) => s.id),
    ['s1', 's2'],
  )
  assert.equal(doc.steps[0].seconds, 2)
})

test('edit：改法做不了或校验有错时不写', async () => {
  const { ctx, file } = await project()
  const before = await readFile(file, 'utf8')
  const r = await gtEdit(op, { scenario: 'a', edits: [{ op: 'remove', id: 'nope' }] }, ctx)
  assert.equal(r.saved, false)
  assert.match(String(r.error), /找不到步骤 nope/)
  // 表达式写坏了：校验报错，文件不动
  const bad = await gtEdit(
    op,
    { scenario: 'a', edits: [{ op: 'insert', step: { action: 'assert', cond: { expr: '1 +' } } }] },
    ctx,
  )
  assert.equal(bad.saved, false)
  assert.ok('errors' in bad && Array.isArray(bad.errors) && bad.errors.length > 0)
  assert.equal(await readFile(file, 'utf8'), before)
  assert.match(String((await gtEdit(op, { scenario: 'nope', edits: [] }, ctx)).error), /不存在/)
})

test('edit scaffold：新建三段骨架，预备段接公共库的进地图、结束段接回主界面；已有场景不覆盖', async () => {
  const { ctx } = await project()
  const scen = await scenarioRoot((ctx as { project: { root: string } }).project.root)
  const lib = async (rel: string, doc: object) => {
    await mkdir(path.dirname(path.join(scen, rel)), { recursive: true })
    await writeFile(path.join(scen, rel), JSON.stringify({ kind: 'gametest-scenario', schemaVersion: 5, ...doc }))
  }
  await lib('common/地图/进入主城并等就绪.json', {
    title: '进主城',
    params: { map: { note: '地图名' } },
    steps: [{ action: 'mark', text: 'x' }],
  })
  await lib('common/界面/回主界面.json', { title: '回主界面', steps: [{ action: 'mark', text: 'x' }] })
  const r = await gtEdit(op, { scenario: '背包/使用道具', edits: [{ op: 'scaffold', goal: '测背包使用道具' }] }, ctx)
  assert.equal(r.saved, '背包/使用道具.json', JSON.stringify(r))
  const doc = JSON.parse(await readFile(path.join(scen, '背包/使用道具.json'), 'utf8')) as {
    setup: { do: { script?: string; note?: string }[] }[]
    steps: { title: string }[]
    teardown: { script?: string }[]
  }
  assert.equal(doc.setup[0].do[0].script, 'common/地图/进入主城并等就绪')
  assert.deepEqual((doc.setup[0].do[0] as { with?: unknown }).with, { map: '$map' })
  assert.equal(doc.teardown[0].script, 'common/界面/回主界面')
  assert.ok(doc.steps.every((s) => s.title.startsWith('待填')))
  const again = await gtEdit(op, { scenario: '背包/使用道具', edits: [{ op: 'scaffold', goal: 'x' }] }, ctx)
  assert.match(String(again.error), /已经有了/)
})
