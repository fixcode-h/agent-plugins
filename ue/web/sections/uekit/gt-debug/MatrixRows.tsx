import { useEffect, useState } from 'react'
import type { LuaGmBinding } from '../../../../server/lua-gm/types.ts'
import { useUe } from '../../../ctx.tsx'
import { h, t } from '../../../host.ts'
import { searchRows } from '../../gm/tables.ts'
import type { GmData } from '../../gm/use-gm.ts'
import { paramBindKey } from './ParamTable.tsx'

/** 按表跑的一行：行名（进历史的键「脚本#行名」）和这一行的参数 */
export interface MatrixRow {
  label: string
  params: Record<string, unknown>
}

/** GameTest 一次按表跑最多几行（和 GameTestRpc 的 GMatrixMaxRows 一致） */
export const MATRIX_MAX = 200

/**
 * JSON 数组 → 行：数字 / 字符串一项是「按哪个参数变」的一个值；对象一项是一整组参数，`label` 当行名。
 * 出错返回原因给界面，不猜
 */
export function rowsFromJson(text: string, param: string): { rows?: MatrixRow[]; error?: string } {
  if (!text.trim()) return { rows: [] }
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch (e) {
    return { error: t('不是合法的 JSON：{e}', { e: (e as Error).message }) }
  }
  if (!Array.isArray(v)) return { error: t('要写成数组：[1001, 1002] 或 [{"label": "金币", "itemId": 1001}]') }
  const rows: MatrixRow[] = []
  for (const [i, x] of v.entries()) {
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      const { label, ...params } = x as Record<string, unknown>
      rows.push({ label: typeof label === 'string' && label ? label : t('第 {n} 行', { n: i + 1 }), params })
    } else if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') {
      if (!param) return { error: t('数组里是单个值时，先选按哪个参数变') }
      rows.push({ label: String(x), params: { [param]: x } })
    } else return { error: t('第 {n} 项既不是值也不是对象', { n: i + 1 }) }
  }
  return { rows }
}

/**
 * 运行弹窗的「按表跑」（GameTest 全面审视 M6）：选一个参数，值从它关联的表格取（按筛选词，最多 30 行），
 * 或者贴一个 JSON 数组；其余参数用上面填的值。脚本不用改，结果在批量结果里按行列出
 */
export function MatrixRows({
  gm,
  scenario,
  params,
  base,
  onRows,
}: {
  gm: GmData
  scenario: string
  /** 脚本声明的参数名 */
  params: string[]
  /** 其余参数这次用的值（运行弹窗上面填的） */
  base: Record<string, unknown>
  onRows: (rows: MatrixRow[] | undefined, note?: string) => void
}) {
  const { ui } = h()
  const project = useUe().project.id
  const [param, setParam] = useState(params[0] ?? '')
  const binding = gm.gm.tableBindings?.[paramBindKey(scenario, param)] as LuaGmBinding | undefined
  const [source, setSource] = useState<'table' | 'json'>(binding ? 'table' : 'json')
  const [filter, setFilter] = useState('')
  const [json, setJson] = useState('')

  useEffect(() => {
    let off = false
    const done = (rows: MatrixRow[] | undefined, note?: string) =>
      !off && onRows(rows?.map((r) => ({ ...r, params: { ...base, ...r.params } })), note)
    if (source === 'json') {
      const r = rowsFromJson(json, param)
      done(r.rows, r.error)
    } else if (!binding) done(undefined, t('「{p}」还没关联表格：在上面这个参数旁点表格按钮关联，或改用 JSON', { p: param }))
    else
      searchRows(project, binding, filter).then(
        (r) => done(r.rows.map((x) => ({ label: x.label ? `${x.key} ${x.label}` : x.key, params: { [param]: x.key } }))),
        (e: Error) => done(undefined, e.message),
      )
    return () => {
      off = true
    }
    // base 每次渲染是新对象：按内容比
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [source, json, filter, param, binding?.table, binding?.key, JSON.stringify(base)])

  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <div className="ue:grid ue:grid-cols-[140px_1fr] ue:items-center ue:gap-3">
        <span className="ue:text-footnote ue:text-muted">{t('按哪个参数变')}</span>
        <ui.Select
          size="sm"
          aria-label={t('按哪个参数变')}
          value={param}
          options={params.map((p) => ({ value: p, label: `$${p}` }))}
          onChange={(e: { target: { value: string } }) => setParam(e.target.value)}
        />
        <span className="ue:text-footnote ue:text-muted">{t('值从哪来')}</span>
        <ui.Segmented
          size="sm"
          label={t('值从哪来')}
          value={source}
          onChange={setSource}
          options={[
            { id: 'table', label: t('关联表格') },
            { id: 'json', label: 'JSON' },
          ]}
        />
      </div>
      {source === 'table' ? (
        <div className="ue:grid ue:grid-cols-[140px_1fr] ue:items-center ue:gap-3">
          <span className="ue:text-footnote ue:text-muted">{t('筛选')}</span>
          <ui.Input
            size="sm"
            value={filter}
            placeholder={t('按主列、描述列包含的字筛；空着取前 30 行')}
            onChange={(e: { target: { value: string } }) => setFilter(e.target.value)}
          />
        </div>
      ) : (
        <ui.Textarea
          rows={5}
          spellCheck={false}
          className="ue:font-mono ue:text-footnote"
          value={json}
          placeholder={'[1001, 1002, 1003]\n[{"label": "金币", "itemId": 1001, "count": 5}]'}
          onChange={(e: { target: { value: string } }) => setJson(e.target.value)}
        />
      )}
    </div>
  )
}
