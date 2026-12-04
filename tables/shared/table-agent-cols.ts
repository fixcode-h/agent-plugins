/**
 * Agent 改表格的列：加列、删列、改字段名（table.edit / table.propose 的 addColumns 等参数）。
 * 不做挪列：xlsx 只能删了再插、内容重写一遍，日期这类带格式的格子会变成文字，改了存储格式，交给用户在 Excel / WPS 里拖。
 * 换成表格页同一套「列操作 + 格子」（SheetEdit.cols）：服务端照样原地改 xlsx / CSV、读回来逐格比对，文件格式不变。
 * 字段的结构设置（类型、枚举、引用）按字段名记在表格外，插删列不会错位；改名时由调用方把设置跟着挪（renameSchemaColumns）。
 * 全是纯函数，找不到的字段、重名、表头没有字段名行都直接报错，不猜。
 */
import { z } from 'zod'
import type { SheetHeader, SheetRole } from './sheet-header.ts'
import type { ColOp } from './table-edit.ts'
import { colKey, type TableSchema } from './tables.ts'

const Field = z.string().trim().min(1).max(100)
const Where = {
  after: Field.optional().describe('放在这个字段的右边'),
  before: Field.optional().describe('放在这个字段的左边（after、before 写一个）'),
}

export const ColumnEditInput = z.object({
  addColumns: z
    .array(
      z.object({
        field: Field.describe('新字段名（写进表头的字段名那一行）'),
        ...Where,
        header: z
          .record(z.string(), z.string().max(2000))
          .optional()
          .describe(
            '表头其它行的值，键是表头行的角色：type（类型）、comment（注释）、modifier（修饰）、side（导出端）、other；' +
              '没写的 modifier、side 照左边那列抄',
          ),
        value: z.string().max(32_767).optional().describe('给已有的数据行（和这次加的行）填的默认值，不写留空'),
      }),
    )
    .max(50)
    .default([])
    .describe(
      '加列。after / before 都不写时加在最后（xlsx 里有公式、合并单元格、数据验证这些的表只能加在最后，在中间插会被拒绝）',
    ),
  removeColumns: z.array(Field).max(200).default([]).describe('删掉的列：字段名（没有字段名的列写列字母 A、B……）'),
  renameColumns: z
    .record(Field, Field)
    .default({})
    .describe('改字段名：{ "旧名": "新名" }。只改表头的字段名那一格，这个字段在表格结构里的设置跟着改名'),
})
export type ColumnEditInput = z.infer<typeof ColumnEditInput>

/** 一项列的改动（AI 提的改动条按它显示，界面上翻译；给模型的用 columnChangeText） */
export const ColumnChange = z.object({
  kind: z.enum(['add', 'remove', 'rename']),
  field: z.string().max(100),
  to: z.string().max(100).optional(),
})
export type ColumnChange = z.infer<typeof ColumnChange>

export const columnChangeText = (c: ColumnChange) =>
  c.kind === 'add' ? `加列 ${c.field}` : c.kind === 'remove' ? `删列 ${c.field}` : `改名 ${c.field} → ${c.to}`

export const hasColumnEdit = (e: ColumnEditInput) =>
  e.addColumns.length > 0 || e.removeColumns.length > 0 || Object.keys(e.renameColumns).length > 0

/** 一列：orig 是它在原表里的第几列（新加的是 -1） */
interface Col {
  name: string
  orig: number
  /** 新加的列：表头和默认值 */
  add?: ColumnEditInput['addColumns'][number]
}

export interface ColumnPlan {
  /** 依次做的列操作（和 SheetEdit.cols 一样） */
  ops: ColOp[]
  /** 列操作做完、表头写好之后的表（行没动） */
  grid: string[][]
  /** 新加的列在 grid 里第几列 → 默认值（这次加的行也要填） */
  defaults: Map<number, string>
  /** 给用户看的一句一项：加列 X、删列 Y…… */
  summary: ColumnChange[]
  renamed: Record<string, string>
}

export interface ColumnOpts {
  /** 原文件的列一直到第几列（xlsx 带样式的空格子也算）：「加在最后」从这里加 */
  end?: number
  /** xlsx 不能在中间插删列的原因（公式、合并单元格……）；空 = 可以 */
  blocked?: string[]
}

/**
 * 算列的改动：先改名、再删、最后加，每一步的位置按上一步做完的样子定。
 * names 是每列的字段名（没有字段名的是列字母），和 table.query 返回的 fields 一样
 */
export function planColumns(
  rows: string[][],
  header: SheetHeader,
  names: string[],
  e: ColumnEditInput,
  o: ColumnOpts = {},
): ColumnPlan {
  const nameRow = header.roles.indexOf('name')
  const fromRow = header.start + header.roles.length
  const width = Math.max(names.length, o.end ?? 0)
  const cols: Col[] = Array.from({ length: width }, (_, c) => ({ name: names[c] ?? '', orig: c }))
  const ops: ColOp[] = []
  const summary: ColumnChange[] = []
  const list = () => cols.map((c) => c.name).filter(Boolean)
  const find = (f: string) => {
    const i = cols.findIndex((c) => c.name === f)
    if (i < 0) throw new Error(`没有字段「${f}」。这张表的字段：${list().join('、')}`)
    return i
  }
  const fresh = (f: string) => {
    if (cols.some((c) => c.name === f)) throw new Error(`已经有字段「${f}」了，换个名字`)
  }
  const needNameRow = () => {
    if (nameRow < 0) throw new Error('这张表的表头没有字段名那一行（表格页右键表头可以设），不能按字段名加列或改名')
  }
  const target = (w: { after?: string; before?: string }, fallback: number) => {
    if (w.after && w.before) throw new Error('after 和 before 只写一个')
    if (w.after) return find(w.after) + 1
    if (w.before) return find(w.before)
    return fallback
  }

  const renamed: Record<string, string> = {}
  for (const [from, to] of Object.entries(e.renameColumns)) {
    if (from === to) continue
    needNameRow()
    const i = find(from)
    fresh(to)
    cols[i] = { ...cols[i], name: to }
    renamed[from] = to
    summary.push({ kind: 'rename', field: from, to })
  }
  for (const f of e.removeColumns) {
    const i = find(f)
    cols.splice(i, 1)
    ops.push({ at: i, n: -1 })
    summary.push({ kind: 'remove', field: f })
  }
  for (const a of e.addColumns) {
    needNameRow()
    fresh(a.field)
    for (const k of Object.keys(a.header ?? {}))
      if (k === 'name' || !header.roles.includes(k as SheetRole))
        throw new Error(
          `header 里的「${k}」不是这张表的表头行。能写：${header.roles.filter((r) => r !== 'name').join('、') || '（表头只有字段名一行）'}`,
        )
    const to = target(a, cols.length)
    cols.splice(to, 0, { name: a.field, orig: -1, add: a })
    ops.push({ at: to, n: 1 })
    summary.push({ kind: 'add', field: a.field })
  }

  checkBlocked(ops, width, o.blocked ?? [])

  // 按最终的列拼出新表：原有的列照搬，新列先空着
  const grid = rows.map((r) => {
    const out = cols.map((c) => (c.orig >= 0 ? (r[c.orig] ?? '') : ''))
    let n = out.length
    while (n > 0 && !out[n - 1]) n--
    return out.slice(0, n)
  })
  const put = (r: number, c: number, v: string) => {
    if (!v) return
    while (grid.length <= r) grid.push([])
    const row = grid[r]
    while (row.length <= c) row.push('')
    row[c] = v
  }
  const defaults = new Map<number, string>()
  cols.forEach((c, j) => {
    if (nameRow >= 0 && (c.orig < 0 || renamed[names[c.orig] ?? ''] === c.name)) put(header.start + nameRow, j, c.name)
    if (!c.add) return
    header.roles.forEach((role, i) => {
      if (role === 'name') return
      const given = c.add!.header?.[role]
      // 修饰、导出端通常和旁边一样：没写就照左边那列（和表格页的插列弹窗一样）
      const v =
        given ?? ((role === 'modifier' || role === 'side') && j > 0 ? (grid[header.start + i]?.[j - 1] ?? '') : '')
      put(header.start + i, j, v)
    })
    if (c.add.value) {
      defaults.set(j, c.add.value)
      for (let r = fromRow; r < grid.length; r++) if (grid[r].some((x) => x)) put(r, j, c.add.value)
    }
  })
  return { ops, grid, defaults, summary, renamed }
}

/** xlsx 有公式、合并单元格这些时，原有的列中间不能插删（会让它们指错位置），只能在最后加 */
function checkBlocked(ops: ColOp[], width: number, blocked: string[]) {
  if (!blocked.length) return
  let last = width - 1
  for (const op of ops) {
    if (op.at <= last)
      throw new Error(
        `这张表有${blocked.join('、')}，不能在中间插入或删除列（会让它们指错位置）。` +
          '加列不写 after / before（加在最后），删列请用户在 Excel / WPS 里做',
      )
    last += op.n
  }
}

/** 改了字段名：这个字段在表格结构里的设置（按「文件#工作表#字段名」记）跟着改名；没有设置的返回 null */
export function renameSchemaColumns(
  schema: TableSchema,
  file: string,
  sheet: string,
  renamed: Record<string, string>,
): TableSchema | null {
  const columns = { ...schema.columns }
  let moved = false
  for (const [from, to] of Object.entries(renamed))
    for (const s of [sheet, '*']) {
      const a = colKey(file, s, from)
      const b = colKey(file, s, to)
      if (!columns[a] || columns[b]) continue
      columns[b] = columns[a]
      delete columns[a]
      moved = true
    }
  return moved ? { ...schema, columns } : null
}
