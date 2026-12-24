import { formatLuaPath, type LuaKey } from './luapath.ts'
import { itemPaths } from './safety/targets.ts'
import { t } from './util.ts'

/** 一次操作的一句话：写进操作记录、显示在确认卡片上 */
export function describe(op: string, args: Record<string, unknown>) {
  const v = (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x))
  // 批量：资源在 paths / items 里，一条记录写清一共几个、头几个是谁
  const many = itemPaths(args)
  if (many.length)
    args = {
      ...args,
      path: `${many.slice(0, 3).join('、')}${many.length > 3 ? ` ${t('等 {n} 个', { n: many.length })}` : ''}`,
    }
  switch (op) {
    case 'console':
      return String(args.command ?? '')
    case 'cvar.set':
      return `${args.name} = ${v(args.value)}`
    case 'gm.run':
      return `${args.name} ${((args.args as unknown[]) ?? []).map(v).join(' ')}`.trim()
    case 'set':
      if (args.array || args.class)
        return `${args.path} · ${args.prop} ${args.array ?? t('新建')}${args.index !== undefined ? ` [${args.index}]` : ''}${args.key !== undefined ? ` ${t('键')} ${v(args.key)}` : ''}${args.class ? ` ${args.class}` : ''}${args.array && args.value !== undefined ? ` = ${v(args.value)}` : ''}`
      // 批量里每项各设各的值：不写成「= undefined」
      if (many.length && args.value === undefined) return `${args.path}${args.prop ? ` · ${args.prop}` : ''}`
      return `${args.path} · ${args.prop} = ${v(args.value)}`
    case 'call':
      return `${args.path} · ${args.function}(${v(args.args ?? [])})`
    case 'datatable.set':
      return `${args.path} · ${args.row}.${args.column} = ${v(args.value)}`
    case 'datatable.rows':
      return `${args.path} · ${args.action} ${args.row}${args.to ? ` → ${args.to}` : ''}`
    case 'asset.save':
    case 'asset.revert':
      return ((args.packages as string[]) ?? []).join('\n')
    case 'asset.create':
      return `${t('新建')} ${args.class ?? 'Blueprint'} · ${args.path}${args.parent ? ` · ${t('父类')} ${args.parent}` : ''}${args.rowStruct ? ` · ${args.rowStruct}` : ''}`
    case 'asset.duplicate':
      return `${t('复制')} ${args.path} → ${args.to}`
    case 'asset.rename':
      return `${t('改名 / 移动')} ${args.path} → ${args.to}`
    case 'asset.delete':
      return `${t('删除')} ${args.path}${args.force ? ` · ${t('强删（引用它的资源会断开）')}` : ''}`
    case 'asset.undo':
      // 批量撤回没有单独的序号
      return `${t('撤回')} ${args.path ?? ''}${args.tx === undefined ? '' : ` · ${args.tx}`}`
    case 'asset.redirectors':
      return `${t('修复重定向器')} ${args.path}`
    case 'asset.import':
      return `${t('导入')} → ${args.dest}${args.replace ? ` · ${t('覆盖已有的')}` : ''}\n${((args.files as string[]) ?? []).join('\n')}`
    case 'asset.reimport':
      return `${t('重新导入')} ${args.path}`
    case 'editor.call':
      return `${args.class}.${args.function}(${v(args.args ?? [])})${args.path ? ` · ${args.path}` : ''}`
    case 'editor.spawn':
      return `${t('在关卡里放')} ${args.class}${Array.isArray(args.location) ? ` @ ${(args.location as unknown[]).join(', ')}` : ''}${args.level ? ` · ${args.level}` : ''}`
    case 'editor.destroy':
      return `${t('从关卡里删掉')}\n${((args.actors as string[]) ?? []).join('\n')}`
    case 'bp.edit':
      return `${args.path}${args.dryRun ? ` · ${t('演练')}` : ''}\n${describeOps(args.ops)}`
    case 'bp.compile':
      return `${t('编译')} ${args.path}`
    case 'python':
      return String(args.code ?? '')
    case 'lua.set':
      return `${args.path || '_G'} · ${formatLuaPath((args.keys as LuaKey[]) ?? [])} = ${v(args.value ?? null)}`
    case 'lua.exec':
      return `${args.snippet ? `-- ${t('片段')} ${args.snippet}\n` : ''}${args.path ? `self = ${args.path}\n` : ''}${String(args.code ?? '')}`
    case 'lua.gm':
      return `Lua GM · ${String(args.code ?? '')}`
    case 'lua.call':
      return `${args.path || '_G'} · ${formatLuaPath((args.keys as LuaKey[]) ?? [])}${args.self ? ' (self)' : ''}(${((args.args as unknown[]) ?? []).map(v).join(', ')})`
    case 'lua.reload':
      return `${t('重载 Lua 模块')} ${args.changed ? t('改过的') : ((args.modules as string[]) ?? []).join(', ')}`
    case 'forge.import':
      return `AssetForge ${t('导入')}${args.dryRun ? ` · ${t('演练')}` : ''}\n${args.pending ? t('全部待导入') : ((args.configs as string[]) ?? []).join('\n')}`
    case 'forge.export':
      return `AssetForge ${t('导出到配置')}\n${((args.assets as string[]) ?? []).join('\n')}`
    case 'gt.run':
      return `GameTest ${t('运行')} ${args.scenario ?? (args.tag ? `tag:${args.tag}` : (args.name ?? ''))}`.trim()
    case 'gt.step': {
      const step = (args.step ?? args) as Record<string, unknown>
      return `GameTest ${step.action ?? ''} ${step.target ?? ''}`.trim()
    }
    case 'gt.record.start': {
      const insert = args.insert as { scenario?: string } | undefined
      return `GameTest ${t('开始录制')} ${args.name ?? ''}${insert?.scenario ? ` · ${t('接着录')} ${insert.scenario}` : ''}`.trim()
    }
    case 'gt.record.mark':
      return `GameTest ${t('检查点')} ${args.text ?? ''}`.trim()
    case 'gt.record.move':
      return `GameTest ${t('录制快捷动作')} ${args.phase ?? 'toggle'}`
    case 'gt.record.stop':
      return `GameTest ${t('停止录制')}${args.save === false ? ` · ${t('不保存')}` : ''}`
    case 'gt.editrec.start':
      return `GameTest ${t('开始录编辑器操作')} ${args.name ?? ''}`.trim()
    case 'gt.editrec.mark':
      return `GameTest ${t('检查点')} ${args.text ?? ''}`.trim()
    case 'gt.editrec.stop':
      return `GameTest ${t('停止录编辑器操作')}${args.save === false ? ` · ${t('不保存')}` : ''}`
    case 'editor.map':
      return `${t('打开地图')} ${args.map ?? ''}${args.unsaved === 'discard' ? ` · ${t('丢掉没保存的关卡改动')}` : ''}`
    case 'pie':
      return `PIE ${args.action}${args.players ? ` × ${args.players}` : ''}${args.netMode ? ` ${args.netMode}` : ''}`
    default:
      return op
  }
}

/** 蓝图操作列表的摘要：一行一个操作，记进操作记录、显示在确认卡片上 */
function describeOps(ops: unknown) {
  if (!Array.isArray(ops)) return ''
  const one = (o: Record<string, unknown>) => {
    const rest = Object.entries(o)
      .filter(([k]) => k !== 'op')
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(' ')
    return `${o.op} ${rest}`.trim().slice(0, 200)
  }
  const lines = ops.slice(0, 40).map((o) => one((o ?? {}) as Record<string, unknown>))
  if (ops.length > 40) lines.push(`… ${ops.length - 40}`)
  return lines.join('\n')
}
