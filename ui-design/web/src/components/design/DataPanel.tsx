import { useLayoutEffect } from 'react'
import { AlertTriangle, Database, FileText, List, Plus, SlidersHorizontal } from 'lucide-react'
import type { DesignImage } from '@shared/design'
import {
  checkData,
  dataUsage,
  findDataSet,
  listWidgets,
  type DataPreset,
  type DataRow,
  type DataSet,
  type DesignData,
} from '@shared/design-data'
import { fieldUsers, type FieldUser } from '@shared/data/usage'
import type { Component, Widget } from '@shared/umg'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { ResizeHandle, usePaneWidth } from '@/components/ui/resize'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { useScopedSetting } from '@/lib/useScopedSetting'
import { SetCard } from './DataSetCard'
import { RecordCard } from './DataRecordCard'
import { PresetCard } from './DataPresetCard'
import { blankRow, uniqueId } from './data-edit'

/** 左栏选中的那一项：按设计各自记住，切回数据页还停在这里 */
const SELECT_KEY = 'design-data-selected'

type Sel = { kind: 'set' | 'preset'; id: string }

/**
 * 数据页：编辑画板用的运行时假数据，画板按它渲染，导出时剔除。
 * 左栏按「单条数据 / 表 / 预设」分组列出，右边一次编辑一项（用户 2026-12-03 要标题、换图、运行状态都能在网页上看到效果）。
 * 数据结构多由 AI 搭界面时给出（design 工具的 set_data），这里直接改值、加行、改字段
 */
export function DataPanel({
  data,
  root,
  components,
  images,
  imageUrl,
  scope,
  focus,
  onChange,
  onBind,
  onPickWidget,
}: {
  data: DesignData
  root: Widget
  components: Component[]
  images: DesignImage[]
  imageUrl: (img: DesignImage) => string | undefined
  /** 选中项按这个范围各自记住（设计 id） */
  scope: string
  /** 从属性面板跳过来时要打开的集合 id */
  focus?: string
  /** key 相同的连续修改合成一步撤销 */
  onChange: (next: DesignData, key: string) => void
  /** 列表控件换绑集合：key 是集合 id，空字符串是解绑 */
  onBind: (where: { tree: string; id: string }, key: string) => void
  /** 点字段下面的控件名：回画板选中它 */
  onPickWidget?: (u: FieldUser) => void
}) {
  const nav = usePaneWidth('design-data-nav', 184, 150, 420)
  const usage = dataUsage(root, components, data)
  const users = fieldUsers(root, components)
  const lists = listWidgets(root, components)
  const setOf = (key: string) => findDataSet(data, key)
  const issues = checkData(data, { imageIds: new Set(images.map((i) => i.id)), root, components })
  const records = data.sets.filter((s) => s.kind === 'record')
  const tables = data.sets.filter((s) => s.kind !== 'record')
  const presets = data.presets ?? []
  const [stored, setStored] = useScopedSetting<Sel | null>(
    SELECT_KEY,
    scope,
    (v) => {
      try {
        const x = JSON.parse(v ?? 'null')
        return x && (x.kind === 'set' || x.kind === 'preset') && typeof x.id === 'string' ? (x as Sel) : null
      } catch {
        return null
      }
    },
    (v) => JSON.stringify(v),
    () => null,
  )
  // 记住的那项被删了就退到第一项
  const exists = (s: Sel | null) =>
    !!s && (s.kind === 'set' ? data.sets.some((x) => x.id === s.id) : presets.some((p) => p.id === s.id))
  const focusId = focus ? (setOf(focus)?.id ?? focus) : ''
  // 跳转带来的集合记成选中项（排版前写，不闪一下旧的那项）；之后在左栏点别的照常切
  useLayoutEffect(() => {
    if (focusId && data.sets.some((s) => s.id === focusId)) setStored({ kind: 'set', id: focusId })
    // 只在跳转目标变了时写一次：data、setStored 每次渲染都是新的，放进来会把之后在左栏点的项又改回去
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId])
  const first: Sel | null = data.sets[0] ? { kind: 'set', id: (records[0] ?? tables[0]).id } : null
  const sel = [stored, first].find(exists) ?? null
  const pick = (s: Sel) => setStored(s)

  /** 改数据时保留预设和当前预设：只换掉改动的那部分 */
  const edit = (fn: (d: DesignData) => DesignData, key: string) => onChange(fn(structuredClone(data)), key)
  const setSet = (id: string, fn: (s: DataSet) => DataSet, key: string) =>
    edit((d) => ({ ...d, sets: d.sets.map((s) => (s.id === id ? fn(s) : s)) }), key)
  const setPreset = (id: string, fn: (p: DataPreset) => DataPreset, key: string) =>
    edit((d) => ({ ...d, presets: (d.presets ?? []).map((p) => (p.id === id ? fn(p) : p)) }), key)

  const addSet = (kind: 'list' | 'record') => {
    const id = uniqueId(
      kind === 'record' ? 'info' : 'data',
      data.sets.map((s) => s.id),
    )
    const name = kind === 'record' ? `Info${id.split('_')[1]}` : `Data${id.split('_')[1]}`
    // 单条数据一开始就有一行：它只有这一行，字段的值都填在里面
    const set: DataSet = { id, kind, name, label: '', fields: [], rows: kind === 'record' ? [{}] : [] }
    edit((d) => ({ ...d, sets: [...d.sets, set] }), 'data:add')
    pick({ kind: 'set', id })
  }
  const addPreset = () => {
    const id = uniqueId(
      'preset',
      presets.map((p) => p.id),
    )
    edit(
      (d) => ({
        ...d,
        presets: [...(d.presets ?? []), { id, name: t('预设 {n}', { n: presets.length + 1 }), rows: {} }],
      }),
      'data:preset:add',
    )
    pick({ kind: 'preset', id })
  }
  const removeSet = (id: string) =>
    edit((d) => {
      const s = d.sets.find((x) => x.id === id)
      // 预设里换掉这个集合的行也一起删，免得留下指向不存在集合的预设
      const presets = d.presets?.map((p) => {
        const rows = { ...p.rows }
        delete rows[id]
        if (s) delete rows[s.name]
        return { ...p, rows }
      })
      return { ...d, sets: d.sets.filter((x) => x.id !== id), ...(presets ? { presets } : {}) }
    }, `data:remove:${id}`)

  const addField = (s: DataSet) =>
    setSet(
      s.id,
      (x) => {
        const key = uniqueId(
          'field',
          x.fields.map((f) => f.key),
          '',
        )
        return { ...x, fields: [...x.fields, { key, label: '', type: 'string', widget: '', note: '' }] }
      },
      `data:field:${s.id}`,
    )
  const setOps = (s: DataSet) => ({
    onRename: (label: string) => setSet(s.id, (x) => ({ ...x, label }), `data:label:${s.id}`),
    onRemove: () => removeSet(s.id),
    addField: () => addField(s),
    removeField: (key: string) =>
      setSet(s.id, (x) => ({ ...x, fields: x.fields.filter((f) => f.key !== key) }), `data:field:${s.id}:${key}`),
    editField: (key: string, patch: Partial<DataSet['fields'][number]>) =>
      setSet(
        s.id,
        (x) => ({ ...x, fields: x.fields.map((f) => (f.key === key ? { ...f, ...patch } : f)) }),
        `data:field:${s.id}:${key}`,
      ),
    renameField: (key: string, next: string) =>
      setSet(
        s.id,
        (x) =>
          x.fields.some((f) => f.key === next)
            ? x
            : {
                ...x,
                fields: x.fields.map((f) => (f.key === key ? { ...f, key: next } : f)),
                rows: x.rows.map(({ [key]: v, ...r }) => (v === undefined ? r : { ...r, [next]: v })),
              },
        `data:rename:${s.id}:${key}`,
      ),
    addRow: () => setSet(s.id, (x) => ({ ...x, rows: [...x.rows, blankRow(x)] }), `data:row:${s.id}`),
    removeRow: (i: number) =>
      setSet(s.id, (x) => ({ ...x, rows: x.rows.filter((_, k) => k !== i) }), `data:row:${s.id}:${i}`),
    setCell: (i: number, key: string, value: DataRow[string]) =>
      setSet(
        s.id,
        (x) => {
          const rows = x.rows.length ? x.rows : [{}]
          return { ...x, rows: rows.map((r, k) => (k === i ? { ...r, [key]: value } : r)) }
        },
        `data:cell:${s.id}:${i}:${key}`,
      ),
  })
  /** 换绑下拉的选项：除了已经绑在这个集合上的控件都能选，选了就从原来的集合挪过来 */
  const bindOptions = (setId: string) =>
    lists
      .filter((w) => setOf(w.set)?.id !== setId)
      .map((w) => {
        const cur = w.set ? (setOf(w.set)?.name ?? w.set) : ''
        return {
          value: JSON.stringify([w.tree, w.id]),
          label: cur ? `${w.label}（${t('当前 {name}', { name: cur })}）` : w.label,
          where: { tree: w.tree, id: w.id },
        }
      })

  const curSet = sel?.kind === 'set' ? data.sets.find((s) => s.id === sel.id) : undefined
  const curPreset = sel?.kind === 'preset' ? presets.find((p) => p.id === sel.id) : undefined
  const common = { images, imageUrl, users, onPickWidget }

  const group = (
    title: string,
    add: () => void,
    addLabel: string,
    items: { sel: Sel; label: string; sub: string; icon: typeof List; active?: boolean }[],
    empty: string,
  ) => (
    <div className="ud:flex ud:flex-col ud:gap-0.5">
      <div className="ud:flex ud:items-center ud:gap-1 ud:px-2 ud:pt-2 ud:pb-1">
        <span className="ud:text-caption ud:font-medium ud:text-subtle">{title}</span>
        <IconButton icon={Plus} size="2xs" label={addLabel} onClick={add} className="ud:ml-auto" />
      </div>
      {items.map((it) => {
        const on = sel?.kind === it.sel.kind && sel.id === it.sel.id
        return (
          <button
            key={it.sel.id}
            type="button"
            onClick={() => pick(it.sel)}
            aria-current={on || undefined}
            className={cn(
              'ud:flex ud:w-full ud:cursor-pointer ud:items-center ud:gap-2 ud:rounded-md ud:px-2 ud:py-1 ud:text-left ud:text-footnote',
              on ? 'ud:bg-accent-soft ud:text-fg' : 'ud:text-muted ud:hover:bg-hover ud:hover:text-fg',
            )}
          >
            <it.icon className="ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:text-subtle" />
            <span className="ud:min-w-0 ud:flex-1 ud:truncate">{it.label}</span>
            {it.active && (
              <span className="ud:shrink-0 ud:rounded-sm ud:bg-accent-soft ud:px-1 ud:text-micro ud:text-accent-text">
                {t('画板在用')}
              </span>
            )}
            <span className="ud:shrink-0 ud:text-micro ud:text-subtle">{it.sub}</span>
          </button>
        )
      })}
      {!items.length && <p className="ud:px-2 ud:py-1 ud:text-caption ud:text-subtle">{empty}</p>}
    </div>
  )

  return (
    <div className="ud:flex ud:min-h-0 ud:min-w-0 ud:flex-1 ud:flex-col ud:bg-bg">
      <div className="ud:flex ud:min-h-10 ud:items-center ud:gap-3 ud:border-b ud:px-4 ud:py-1.5">
        <span className="ud:inline-flex ud:items-center ud:gap-1.5 ud:text-body ud:font-medium">
          <Database className="ud:h-3.5 ud:w-3.5 ud:text-accent-text" />
          {t('运行时假数据')}
        </span>
        <span className="ud:hidden ud:text-footnote ud:text-subtle ud:sm:inline">
          {t('只影响画板预览，导出时剔除')}
        </span>
      </div>
      {!data.sets.length ? (
        <div className="ud:min-h-0 ud:flex-1 ud:overflow-auto ud:p-4">
          <EmptyPanel as="div" size="square" className="ud:mx-auto ud:mt-12 ud:max-w-[460px]">
            <Database className="ud:mx-auto ud:h-6 ud:w-6 ud:text-subtle" />
            <p className="ud:mt-3 ud:text-body ud:font-medium ud:text-fg">{t('还没有运行时数据')}</p>
            <p className="ud:mt-1.5 ud:text-footnote ud:leading-relaxed ud:text-muted">
              {t(
                '让 AI 搭界面时会一起给出这个界面需要的数据。单条数据给标题、金币、头像这类单个控件用；表给列表和网格用，一行出一个条目。也可以先手动新建。',
              )}
            </p>
            <div className="ud:mt-4 ud:flex ud:justify-center ud:gap-2">
              <Button size="sm" onClick={() => addSet('record')}>
                <Plus className="ud:h-3.5 ud:w-3.5" />
                {t('新建单条数据')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => addSet('list')}>
                <Plus className="ud:h-3.5 ud:w-3.5" />
                {t('新建表')}
              </Button>
            </div>
          </EmptyPanel>
        </div>
      ) : (
        <div className="ud:flex ud:min-h-0 ud:flex-1">
          <nav
            aria-label={t('数据列表')}
            className="ud:relative ud:flex ud:shrink-0 ud:flex-col ud:gap-1 ud:overflow-auto ud:border-r ud:p-1.5"
            style={{ width: nav.width }}
          >
            {group(
              t('单条数据'),
              () => addSet('record'),
              t('新建单条数据'),
              records.map((s) => ({
                sel: { kind: 'set', id: s.id },
                label: s.label || s.name,
                sub: t('{n} 个字段', { n: s.fields.length }),
                icon: FileText,
              })),
              t('标题、金币、头像这类单个控件读它'),
            )}
            {group(
              t('表'),
              () => addSet('list'),
              t('新建表'),
              tables.map((s) => ({
                sel: { kind: 'set', id: s.id },
                label: s.label || s.name,
                sub: t('{n} 行', { n: s.rows.length }),
                icon: List,
              })),
              t('列表和网格一行出一个条目'),
            )}
            {group(
              t('预设'),
              addPreset,
              t('新建预设'),
              presets.map((p) => ({
                sel: { kind: 'preset', id: p.id },
                label: p.name,
                sub: '',
                icon: SlidersHorizontal,
                active: data.active === p.id,
              })),
              t('满背包、空背包这类运行状态，画板上一键切换'),
            )}
            <ResizeHandle pane={nav} side="right" label={t('拖动调整数据列表的宽度')} />
          </nav>
          <div className="ud:min-h-0 ud:min-w-0 ud:flex-1 ud:overflow-auto ud:p-4">
            <div className="ud:mx-auto ud:flex ud:max-w-[980px] ud:flex-col ud:gap-4">
              {issues.length > 0 && (
                <div className="ud:flex ud:gap-2 ud:rounded-xl ud:bg-danger/8 ud:px-3 ud:py-2 ud:text-footnote ud:text-danger">
                  <AlertTriangle className="ud:mt-0.5 ud:h-3.5 ud:w-3.5 ud:shrink-0" />
                  <div className="ud:min-w-0">
                    <p className="ud:font-medium">{t('数据绑定有问题')}</p>
                    <ul className="ud:mt-1 ud:list-disc ud:pl-4 ud:leading-relaxed">
                      {issues.map((e, i) => (
                        <li key={`${i}:${e}`}>{e}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
              {curSet?.kind === 'record' && (
                <RecordCard
                  key={curSet.id}
                  set={curSet}
                  where={usage.get(curSet.id) ?? []}
                  {...common}
                  {...setOps(curSet)}
                />
              )}
              {curSet && curSet.kind !== 'record' && (
                <SetCard
                  key={curSet.id}
                  set={curSet}
                  where={usage.get(curSet.id) ?? []}
                  bound={lists.filter((w) => setOf(w.set)?.id === curSet.id)}
                  bindOptions={bindOptions(curSet.id)}
                  onBind={onBind}
                  {...common}
                  {...setOps(curSet)}
                />
              )}
              {curPreset && (
                <PresetCard
                  key={curPreset.id}
                  preset={curPreset}
                  sets={data.sets}
                  active={data.active === curPreset.id}
                  {...common}
                  onActive={(on) => edit((d) => ({ ...d, active: on ? curPreset.id : undefined }), `data:active`)}
                  onChange={(fn, key) => setPreset(curPreset.id, fn, key)}
                  onRemove={() =>
                    edit(
                      (d) => ({
                        ...d,
                        presets: (d.presets ?? []).filter((p) => p.id !== curPreset.id),
                        active: d.active === curPreset.id ? undefined : d.active,
                      }),
                      `data:preset:remove:${curPreset.id}`,
                    )
                  }
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
