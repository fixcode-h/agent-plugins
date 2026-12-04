/** Agent 改表格的列：加列、删列、改名，换成和表格页一样的列操作 + 格子，算出来的结果和服务端照做的一致 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TableEditInput, planEdit } from './table-agent.ts'
import { renameSchemaColumns } from './table-agent-cols.ts'
import { applyOps, gridDiff, setCells } from './table-edit.ts'
import type { TableSchema } from './tables.ts'

const header = { start: 0, roles: ['side', 'type', 'name'] as ('side' | 'type' | 'name')[] }
const rows = [
  ['CS', 'CS', 'C'],
  ['uint32', 'string', 'uint32'],
  ['ID', 'Name', 'Level'],
  ['1', '木剑', '1'],
  ['2', '铁剑', '5'],
  ['3', '木盾', '2'],
]
const e = (x: object) => TableEditInput.parse({ path: 'a.xlsx', ...x })
const plan = (x: object, o = {}) => planEdit(rows, header, 'ID', 'S', e(x), o)
/** 服务端保存时就是这样算「应该是什么样」：结果要和 planEdit 的 after 一样 */
const server = (p: ReturnType<typeof plan>) => setCells(applyOps(rows, p.edit.rows, p.edit.cols ?? []), p.edit.cells)

test('加列：默认加在最后，表头照写、修饰导出端照左边抄，默认值填到已有的行', () => {
  const p = plan({ addColumns: [{ field: 'Price', header: { type: 'int' }, value: '0' }] })
  assert.deepEqual(p.edit.cols, [{ at: 3, n: 1 }])
  assert.deepEqual(
    p.after.map((r) => r[3]),
    ['C', 'int', 'Price', '0', '0', '0'],
  )
  assert.equal(gridDiff(server(p), p.after), null)
  assert.deepEqual(p.columns, [{ kind: 'add', field: 'Price' }])
})

test('加列到中间，同一次给新列填值、加行：set / add 按加列之后的字段名算', () => {
  const p = plan({
    addColumns: [{ field: 'Icon', after: 'Name', header: { type: 'string' }, value: 'none' }],
    set: [{ key: '2', values: { Icon: 'sword' } }],
    add: [{ ID: '4', Name: '铁盾' }],
  })
  assert.deepEqual(p.edit.cols, [{ at: 2, n: 1 }])
  assert.deepEqual(p.after[2], ['ID', 'Name', 'Icon', 'Level'])
  assert.deepEqual(p.after[4], ['2', '铁剑', 'sword', '5'])
  // 加的行没写 Icon：也填默认值
  assert.deepEqual(p.after[6], ['4', '铁盾', 'none'])
  assert.equal(gridDiff(server(p), p.after), null)
})

test('删列、改名：和服务端照做的一致', () => {
  const p = plan({ removeColumns: ['Level'], renameColumns: { Name: 'Title' } })
  assert.deepEqual(p.edit.cols, [{ at: 2, n: -1 }])
  assert.deepEqual(p.after[2], ['ID', 'Title'])
  assert.deepEqual(p.renamed, { Name: 'Title' })
  assert.equal(gridDiff(server(p), p.after), null)
})

test('和删行一起做：删掉的行不会留下默认值', () => {
  const p = plan({ remove: ['1'], addColumns: [{ field: 'X', value: 'v' }] })
  assert.equal(p.after.length, 5)
  assert.deepEqual(p.after[3], ['2', '铁剑', '5', 'v'])
  assert.equal(gridDiff(server(p), p.after), null)
})

test('找不到、重名、表头行写错、中间插删被拦都报错', () => {
  assert.throws(() => plan({ removeColumns: ['Nope'] }), /没有字段「Nope」/)
  assert.throws(() => plan({ addColumns: [{ field: 'Name' }] }), /已经有字段「Name」/)
  assert.throws(() => plan({ renameColumns: { ID: 'Name' } }), /已经有字段「Name」/)
  assert.throws(() => plan({ addColumns: [{ field: 'X', header: { comment: 'c' } }] }), /不是这张表的表头行/)
  assert.throws(() => plan({ addColumns: [{ field: 'X', after: 'ID', before: 'Name' }] }), /只写一个/)
  const blocked = { end: 3, blocked: ['公式'] }
  assert.throws(() => plan({ removeColumns: ['ID'] }, blocked), /公式/)
  assert.throws(() => plan({ addColumns: [{ field: 'X', after: 'ID' }] }, blocked), /不能在中间/)
  // 加在最后可以；原文件带样式的空格子算到第 5 列时，从那后面加
  assert.deepEqual(plan({ addColumns: [{ field: 'X' }] }, { end: 5, blocked: ['公式'] }).edit.cols, [{ at: 5, n: 1 }])
  // 没有字段名行的表不能按字段名加列
  assert.throws(
    () => planEdit(rows.slice(3), { start: 0, roles: [] }, '', 'S', e({ addColumns: [{ field: 'X' }] })),
    /没有字段名那一行/,
  )
})

test('改名时表格结构里按字段名记的设置跟着改名', () => {
  const schema = {
    columns: { 'a.xlsx#*#Name': { type: 'string' }, 'b.xlsx#*#Name': { type: 'int' } },
  } as unknown as TableSchema
  const s = renameSchemaColumns(schema, 'a.xlsx', 'S', { Name: 'Title' })
  assert.deepEqual(Object.keys(s!.columns).sort(), ['a.xlsx#*#Title', 'b.xlsx#*#Name'])
  assert.equal(renameSchemaColumns(schema, 'a.xlsx', 'S', { Level: 'Lv' }), null)
})
