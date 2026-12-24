import { kindOf } from './op-kind.ts'
import { noChange, RESTORE_OP } from './safety/touched.ts'
import { isRuntimePath, packageOf } from './safety/targets.ts'
import { t } from './util.ts'

export type UndoInfo =
  { undo: { op: string; args: Record<string, unknown> }; noUndo?: undefined } | { noUndo: string; undo?: undefined }

/** 改属性后按原值设回去：只留定位用的参数，where、array 这些带着再发会变成又改一次（体检 M05） */
function setBack(args: Record<string, unknown>, res: Record<string, unknown>, world: string): UndoInfo {
  if (args.array || args.class) return { noUndo: t('加删元素、新建子对象不能自动撤回：反向再做一次') }
  if (!('prev' in res)) return { noUndo: t('没有改动，不用撤回') }
  // 资源不属于哪个世界：记下当时的 PIE 世界，停了就找不到、撤不回了
  const at = isRuntimePath(String(args.path)) ? world : ''
  return { undo: { op: 'set', args: { path: args.path, prop: args.prop, value: res.prev, world: at } } }
}

/** 操作记录里这一步怎么撤回；撤不回的写清原因和该怎么办 */
export function undoOf(
  op: string,
  args: Record<string, unknown>,
  res: Record<string, unknown>,
  world: string,
  /** 写盘前留的备份目录（safety/backup.ts） */
  backup?: string,
): UndoInfo {
  // 包在编辑器事务里的修改：按事务 id 撤同一步（之后编辑器里又有别的修改时桥接会拒绝）
  if (typeof res.tx === 'string' && res.tx && op !== 'asset.undo')
    return { undo: { op: 'asset.undo', args: { tx: res.tx, path: args.path } } }
  // 保存、删除写了盘：撤回是把写盘前的文件放回去
  if (backup) return { undo: { op: RESTORE_OP, args: { dir: backup } } }
  // 先于按操作分：没改到东西的 bp.edit、datatable.set 以前落到最后「用放弃改动撤回」，照做会丢掉这个包里别的没保存的改动
  if (noChange(res)) return { noUndo: t('没有改动，不用撤回') }
  // 改资源没有事务 id 的（2.28 及以前只回原值，C++ 类的默认值引擎也不记进撤销）同样按原值设回去：
  // 以前让人用「放弃改动」，那会把这个包里别的没保存的改动一起丢掉
  if (op === 'set') return setBack(args, res, world)
  // 2.4：原值是表、整个换掉的没有 prev，撤不回
  if (op === 'lua.set' && res.undoable === false) return { noUndo: t('原值是表，整个换掉后不能自动撤回') }
  if (op === 'lua.set')
    return { undo: { op: 'lua.set', args: { path: args.path, keys: args.keys, value: res.prev ?? null, world } } }
  if (op === 'lua.call') return { noUndo: t('调用 Lua 函数不能自动撤回') }
  if (op === 'lua.reload') return { noUndo: t('重载的模块不能自动撤回：改回文件再重载一次') }
  if (op === 'lua.exec') return { noUndo: t('执行的 Lua 代码不能自动撤回') }
  if (op === 'lua.gm') return { noUndo: t('命令、GM 和函数调用不能自动撤回') }
  if (op === 'cvar.set') return { undo: { op: 'cvar.set', args: { name: args.name, value: res.prev } } }
  if (op === 'log.clear') return { noUndo: t('清空日志不能撤回') }
  if (op === 'asset.import' || op === 'asset.reimport')
    return { noUndo: t('导入不能自动撤回：没保存前用「放弃改动」丢掉，已有资源被覆盖的用版本管理还原') }
  if (op === 'editor.call') return { noUndo: t('这个函数没有改动能记进撤销栈的对象，不能自动撤回') }
  if (op === 'python') return { noUndo: t('这次 Python 没有改资源，或者没包进事务，不能自动撤回') }
  if (op.startsWith('forge.')) return { noUndo: t('AssetForge 的导入导出不能自动撤回：用版本管理还原文件') }
  if (op.startsWith('gt.')) return { noUndo: t('测试步骤和录制不能撤回') }
  // 改名当场写盘（引用方也一起改写了）：撤回就是改回原来的名字。留着重定向器时原位置还占着，改不回去
  if (op === 'asset.rename' && res.oldRemoved === true)
    return { undo: { op: 'asset.rename', args: { path: packageOf(args.to), to: packageOf(args.path) } } }
  if (op === 'asset.rename') return { noUndo: t('改名已经写盘，不能自动撤回：反向再改一次名') }
  if (op === 'asset.delete') return { noUndo: t('删除已经写盘、又没有留备份，不能自动撤回：用版本管理还原') }
  if (['struct', 'delete'].includes(kindOf(op, args)))
    return { noUndo: t('新建、复制不能自动撤回：没保存前用「放弃改动」，或者删掉它') }
  if (op === 'asset.revert') return { noUndo: t('放弃掉的改动找不回来') }
  if (kindOf(op, args) === 'asset') return { noUndo: t('资源改动用「放弃改动」撤回') }
  if (op === 'asset.save') return { noUndo: t('已经写回磁盘，又没有留备份：用版本管理还原') }
  return { noUndo: t('命令、GM 和函数调用不能自动撤回') }
}
