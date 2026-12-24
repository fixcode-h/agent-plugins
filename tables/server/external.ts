import { t } from '../shared/i18n.ts'
import type { ExternalDecl } from '../../sdk/server.ts'

/**
 * 表格动作对面板外的 Claude Code / Codex 开放（面板插件接口 25，ADR 0114）：由面板把动作包成工具（table.list → table_list），
 * 项目由面板按目录认好再填进 projectId，外面传不了别的项目。
 * table.propose、table.enum_scan_* 不写这个：要用户在表格页上看差异、点确认，外面没有页面
 */

/** 查和检查：默认直接做 */
export const READ: ExternalDecl = { needs: ['project'], perm: 'read' }

/**
 * 改表格。
 * - 跳过结构检查（force）单独一行权限：「改配置表」设成直接做时它照样先问。动作里没有确认可用，只能按参数分到另一行；
 * - exclusive：保存前比对修改时间到真正写进去之间隔着 P4 签出和备份，两个会话同时改同一张表，后写的会盖掉先写的
 */
export const EDIT: ExternalDecl = {
  needs: ['project'],
  perm: (a) => (a.force ? ['write', 'force'] : 'write'),
  ask: editAsk,
  exclusive: 'table-edit',
  guide: {
    title: '改配置表',
    summary: '按主键改一张配置表的格子、增删行、增删改列，写之前按表格结构检查并自动备份',
    useWhen: '用户明确要你改配置表时（改值、增删行、增删改列都用它），不要用脚本整本重写',
    avoidWhen: '用户只是问、还没说要改时，先说清打算改哪些行和值，等用户同意；挪列请用户在 Excel / WPS 里拖',
    group: '表格',
  },
}

/** 弹窗里「要做什么」那一句。拿到的是没校验过的参数：写错的不算，不能在这里抛错 */
export function editAsk(a: Record<string, unknown>) {
  const len = (v: unknown) => (Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0)
  const cols = len(a.addColumns) + len(a.removeColumns) + len(a.renameColumns)
  const parts = [
    len(a.set) && t('改 {n} 行', { n: len(a.set) }),
    len(a.add) && t('新加 {n} 行', { n: len(a.add) }),
    len(a.remove) && t('删掉 {n} 行', { n: len(a.remove) }),
    cols && t('改 {n} 列', { n: cols }),
    a.force && t('跳过结构检查，不合规的值也照写'),
  ].filter(Boolean)
  // 路径太长时留后面的文件名
  return t('改配置表 {path}：{what}', { path: String(a.path ?? '').slice(-100), what: parts.join(t('、')) })
}
