import type { DataRow, DataSet } from '@shared/design-data'

/** 数据页新建集合、字段、预设时取一个没用过的编号：prefix_1、prefix_2……（字段不带下划线：field1） */
export function uniqueId(prefix: string, used: string[], sep = '_') {
  let n = used.length + 1
  while (used.includes(`${prefix}${sep}${n}`)) n++
  return `${prefix}${sep}${n}`
}

/** 新加的一行：字段有示例值就用示例值，没有按类型给空值 */
export function blankRow(set: DataSet): DataRow {
  const row: DataRow = {}
  for (const f of set.fields) row[f.key] = f.example ?? (f.type === 'boolean' ? false : f.type === 'number' ? 0 : '')
  return row
}
