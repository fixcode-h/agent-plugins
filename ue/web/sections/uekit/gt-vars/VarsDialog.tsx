import { AppWindow, Cpu, FileCode2, Info, Terminal, User } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { CondNode } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { useSearchIndex } from '../../../jump/index-data.ts'
import { SearchBox } from '@panel/web/src/components/ui/search-box'
import { CompareEdit } from '../gt-cond/compare.tsx'
import { useEditCtx } from '../gt-edit/ctx.ts'
import { matchWidgets } from '../gt-widget-match.ts'
import type { GmObject } from '../../../../shared/gm/schema.ts'
import { MemberPane, type MemberTab } from '../../../obj-kit/MemberPane.tsx'
import type { FnInfo } from '../../../obj-kit/members.ts'
import type { VarSel } from '../../../obj-kit/VarList.tsx'
import { useVars, type VarGroup, type VarItem, type VarScope } from './model.ts'

const PLAYERS = ['pawn', 'pc', 'ps', 'gs', 'gi', 'gm', 'hud'] as const
const playerLabel = (w: (typeof PLAYERS)[number]) =>
  ({
    pawn: t('玩家角色'),
    pc: 'PlayerController',
    ps: 'PlayerState',
    gs: 'GameState',
    gi: 'GameInstance',
    gm: t('GameMode（服务器 / 单机）'),
    hud: 'HUD',
  })[w]

/** 挑中的字段 → 一条判断（协议 4.1）：界面上的是「对象的属性」（obj + v5 属性路径），其余是 value + 来源路径 */
export function checkOf(scope: VarScope, g: VarGroup, it: VarItem): CondNode {
  const call = it.kind === 'fn' ? '()' : ''
  const strip = (p: string) => p.replace(/^(self|[A-Z]\w*)\./, '')
  const v = it.value
  const simple = typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string'
  if (scope.scope === 'widget') {
    // v5 路径：Lua 字段 @#x，属性 @.X，无参方法 @.X()
    const prop = g.src === 'lua' ? `@#${strip(it.path)}` : `@.${it.path}${call}`
    const c: CondNode = { obj: { class: scope.class }, prop }
    // 有此刻的值时默认「等于此刻的值」，改起来最快；没有值时按真值算
    if (simple) Object.assign(c, typeof v === 'boolean' ? { op: 'is', value: v } : { op: 'eq', value: v })
    else Object.assign(c, { op: 'is', value: true })
    return c
  }
  let c: CondNode
  if (scope.scope === 'player') c = { value: `@${scope.which}.${it.path}${call}` }
  else if (scope.scope === 'subsystem') c = { value: `@sub.${g.class ?? scope.name ?? ''}.${it.path}${call}` }
  else if (scope.scope === 'lua') c = { value: `@luaMod.${scope.module}.${strip(it.path)}` }
  else c = { value: it.path }
  if (simple) c.equals = v
  return c
}

/** 范围 → 成员面板看的对象：界面按类（有引用，游戏开着读实例的值），玩家对象、子系统、Lua 模块按来源（gt.vars 列字段和值） */
function objOf(scope: VarScope): GmObject {
  if (scope.scope === 'widget') return { name: scope.class, ref: { class: scope.class } } as GmObject
  if (scope.scope === 'player') return { name: scope.which, src: `@${scope.which}` } as GmObject
  if (scope.scope === 'subsystem') return { name: scope.name ?? 'sub', src: `@sub.${scope.name ?? ''}` } as GmObject
  if (scope.scope === 'lua') return { name: scope.module, src: `@luaMod.${scope.module}` } as GmObject
  return { name: 'object', src: '@object' } as GmObject
}

/** 成员面板里挑的一行 → gt.vars 里的那一项（拼条件要它的分组：子系统名、C++ / Lua） */
function findItem(groups: VarGroup[], pred: (g: VarGroup, it: VarItem) => boolean) {
  for (const g of groups) for (const it of g.items) if (pred(g, it)) return { g, it }
  return undefined
}

/** 挑的变量 → 条件：gt.vars 里找得到按 checkOf 拼；界面上游戏实例读出来的（gt.props 的路径已经是 v5 写法）直接用 */
export function condOfVar(scope: VarScope, groups: VarGroup[], v: VarSel): CondNode | undefined {
  const name = v.prop.replace(/^@[.#]/, '')
  const hit = findItem(
    groups,
    (g, it) =>
      it.kind === 'prop' && (v.lua ? g.src === 'lua' && it.name === name : g.src !== 'lua' && it.path === v.prop),
  )
  if (hit) return checkOf(scope, hit.g, v.value !== undefined ? { ...hit.it, value: v.value } : hit.it)
  if (scope.scope !== 'widget') return undefined
  // obj.set 认的 Lua 字段写法 @.x，条件里 Lua 字段是 @#x
  const prop = v.lua && v.prop.startsWith('@.') ? `@#${v.prop.slice(2)}` : v.prop
  const val = v.value
  const c: CondNode = { obj: { class: scope.class }, prop }
  if (typeof val === 'boolean') Object.assign(c, { op: 'is', value: val })
  else if (typeof val === 'number' || typeof val === 'string') Object.assign(c, { op: 'eq', value: val })
  else Object.assign(c, { op: 'is', value: true })
  return c
}

/** 挑的函数 → 条件：只认不带参数的（条件里调函数不传参，带参数的先用对象调用存下返回值再判断） */
export function condOfFn(scope: VarScope, groups: VarGroup[], f: FnInfo): CondNode | undefined {
  if (f.params.length) return undefined
  const hit = findItem(
    groups,
    (g, it) => it.kind === 'fn' && it.name === f.name && (g.class ?? g.title) === f.owner && g.src === f.src,
  )
  return hit ? checkOf(scope, hit.g, hit.it) : undefined
}

/**
 * 从代码选变量（定稿 9.5、效果图 4）：左边分类树（界面、游戏对象、子系统、Lua 模块、控制台变量），
 * 右边按 C++ / 蓝图 / Lua 分组的字段表；挑一个字段，下面拼好比较，「用这个」加进条件组。
 * C++ 和蓝图要编辑器开着（反射）；Lua 组面板扫文件，游戏没开也有
 */
export function VarsDialog({ onClose, onPick }: { onClose: () => void; onPick: (c: CondNode) => void }) {
  const { ui, cn } = h()
  const ctx = useEditCtx()
  const index = useSearchIndex(ctx.project)
  const [q, setQ] = useState('')
  const [scope, setScope] = useState<VarScope>()
  const [luaMod, setLuaMod] = useState('')
  const [cvar, setCvar] = useState('')
  const [pick, setPick] = useState<{ key: string; cond: CondNode }>()
  const [tab, setTab] = useState<MemberTab>('props')
  const [hint, setHint] = useState('')
  const vars = useVars(ctx.project, scope, ctx.live)
  const groups = vars.data?.groups ?? []
  const obj = useMemo(() => (scope ? objOf(scope) : undefined), [scope])
  const widgets = useMemo(() => matchWidgets(index.idx, q, 60).rows, [index.idx, q])

  const node = (key: string, label: ReactNode, s: VarScope, icon: ReactNode) => {
    const on = JSON.stringify(scope) === JSON.stringify(s)
    return (
      <button
        key={key}
        type="button"
        onClick={() => {
          setScope(s)
          setPick(undefined)
          setHint('')
        }}
        className={cn(
          'ue:flex ue:h-7 ue:w-full ue:cursor-pointer ue:items-center ue:gap-2 ue:rounded-(--c-row-radius) ue:px-2 ue:text-left ue:text-footnote ue:hover:bg-hover',
          on && 'ue:bg-sel',
        )}
      >
        {icon}
        <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-fg">{label}</span>
      </button>
    )
  }
  const head = (text: string) => <p className="ue:px-2 ue:pt-3 ue:pb-1 ue:text-caption ue:text-subtle">{text}</p>
  const icon = (I: typeof AppWindow) => <I className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />

  return (
    <ui.Modal
      open
      size="xl"
      onOpenChange={(o: boolean) => !o && onClose()}
      title={t('选一个变量当条件')}
      description={t('从 C++、蓝图和 Lua 里列出来：游戏没开也能选，开着时显示此刻的值。只读字段和不带参数的只读函数。')}
      footer={
        <>
          <span className="ue:mr-auto ue:flex ue:items-center ue:gap-1 ue:text-footnote ue:text-subtle">
            <Info className="ue:h-3.5 ue:w-3.5" />
            {t('C++ 和蓝图在编辑器里按反射读；Lua 从项目的 Lua 文件里扫 self.xxx = 和 ---@field')}
          </span>
          <ui.Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </ui.Button>
          <ui.Button disabled={!pick} onClick={() => pick && onPick(pick.cond)}>
            {t('用这个')}
          </ui.Button>
        </>
      }
    >
      <div className="ue:flex ue:h-[60vh] ue:min-h-0 ue:gap-0 ue:overflow-hidden ue:rounded-(--c-row-radius) ue:border ue:border-line">
        <div className="ue:flex ue:w-64 ue:shrink-0 ue:flex-col ue:border-r ue:border-line">
          <div className="ue:p-2">
            <SearchBox live onSearch={setQ} placeholder={t('搜界面名')} />
          </div>
          <div className="ue:min-h-0 ue:flex-1 ue:overflow-auto ue:px-1 ue:pb-2">
            {head(t('界面'))}
            {widgets.map((w) => node(`w:${w.pkg}`, w.name, { scope: 'widget', class: w.value }, icon(AppWindow)))}
            {!widgets.length && (
              <p className="ue:px-2 ue:text-caption ue:text-subtle">
                {index.idx ? t('没有匹配的界面') : t('正在读资源索引…')}
              </p>
            )}
            {head(t('游戏对象'))}
            {PLAYERS.map((w) => node(`p:${w}`, playerLabel(w), { scope: 'player', which: w }, icon(User)))}
            {head(t('子系统'))}
            {node('sub', t('全部子系统'), { scope: 'subsystem' }, icon(Cpu))}
            {head(t('Lua 模块'))}
            <div className="ue:flex ue:gap-1 ue:px-1">
              <ui.Input
                size="sm"
                className="ue:min-w-0 ue:flex-1 ue:font-mono"
                placeholder={t('require 路径')}
                value={luaMod}
                onChange={(e: { target: { value: string } }) => setLuaMod(e.target.value)}
                onKeyDown={(e: React.KeyboardEvent) =>
                  e.key === 'Enter' && luaMod.trim() && setScope({ scope: 'lua', module: luaMod.trim() })
                }
              />
            </div>
            {head(t('控制台变量'))}
            <div className="ue:flex ue:gap-1 ue:px-1">
              <ui.Input
                size="sm"
                className="ue:min-w-0 ue:flex-1 ue:font-mono"
                placeholder="t.MaxFPS"
                value={cvar}
                onChange={(e: { target: { value: string } }) => {
                  setCvar(e.target.value)
                  setPick(
                    e.target.value.trim()
                      ? { key: 'cvar', cond: { value: `@cvar.${e.target.value.trim()}` } }
                      : undefined,
                  )
                }}
              />
              {icon(Terminal)}
            </div>
          </div>
        </div>
        <div className="ue:flex ue:min-w-0 ue:flex-1 ue:flex-col">
          {!scope && (
            <div className="ue:flex ue:flex-1 ue:flex-col ue:items-center ue:justify-center ue:gap-2 ue:text-footnote ue:text-subtle">
              <FileCode2 className="ue:h-6 ue:w-6" />
              {t('在左边挑一个界面、游戏对象、子系统或 Lua 模块')}
            </div>
          )}
          {scope && (
            <>
              {(vars.error || (!ctx.live && scope.scope !== 'lua')) && (
                <p className="ue:border-b ue:border-line ue:px-3 ue:py-1.5 ue:text-caption ue:text-warning">
                  {vars.error || t('编辑器没开：只列得出 Lua 文件里扫到的字段；C++ 和蓝图要编辑器开着按反射读')}
                </p>
              )}
              {obj && (
                <MemberPane
                  project={ctx.project}
                  obj={obj}
                  live={ctx.live}
                  scope={scope}
                  vars={vars}
                  tab={tab}
                  onTab={setTab}
                  tabs={['fns', 'props', 'luaFns', 'luaVars']}
                  fn={pick?.key.startsWith('fn:') ? pick.key.slice(3) : undefined}
                  onFn={(f) => {
                    const cond = condOfFn(scope, groups, f)
                    setHint(
                      cond ? '' : t('带参数的函数不能直接当条件：先用对象调用存下返回值（saveAs），再判断这个变量'),
                    )
                    setPick(cond ? { key: `fn:${f.name}`, cond } : undefined)
                  }}
                  varSel={pick?.key.startsWith('var:') ? pick.key.slice(4) : undefined}
                  onVar={(v) => {
                    const cond = condOfVar(scope, groups, v)
                    setHint(cond ? '' : t('这个字段拼不成条件：换一个，或直接在条件里写路径'))
                    setPick(cond ? { key: `var:${v.prop}`, cond } : undefined)
                  }}
                />
              )}
              {hint && (
                <p className="ue:border-t ue:border-line ue:px-3 ue:py-1.5 ue:text-caption ue:text-warning">{hint}</p>
              )}
            </>
          )}
          {pick && (
            <div className="ue:flex ue:flex-col ue:gap-1.5 ue:border-t ue:border-line ue:p-3">
              <div className="ue:flex ue:items-center ue:gap-2">
                <span className="ue:shrink-0 ue:text-footnote ue:text-subtle">{t('条件')}</span>
                <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-footnote ue:text-fg">
                  {String(pick.cond.field ?? pick.cond.value ?? '')}
                </span>
              </div>
              <CompareEdit value={pick.cond} onChange={(c) => setPick({ ...pick, cond: c })} />
              <code className="ue:truncate ue:font-mono ue:text-caption ue:text-subtle">
                {JSON.stringify(pick.cond)}
              </code>
            </div>
          )}
        </div>
      </div>
    </ui.Modal>
  )
}
