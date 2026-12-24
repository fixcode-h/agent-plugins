import type { McpResult } from '../../sdk/server.ts'
import { packageToDisk } from './asset-query.ts'
import { BATCH_HINT, BATCH_PROPS, jobResult, runBatch } from './batch/run.ts'
import { isBatch } from './batch/targets.ts'
import { resumeJob } from './long-ops.ts'
import { runOp, type OpCtx } from './ops.ts'
import { leftOut, resumeSave, savePackages, scopeOf, type SaveOutcome, type Scope } from './safety/save.ts'
import { objectPathOf } from './safety/targets.ts'
import { out, str, TARGET, tool } from './toolkit.ts'
import { mcpText } from './util.ts'

/**
 * 资源和蓝图读写的工具（设计稿「UE 插件扩充设计：资源与蓝图读写」，在仓库 ue/docs/asset-blueprint-design.md）：
 * ue_asset 的通用动作、ue_blueprint、ue_python。各资源类型的专用动作不全写进工具说明，用 ue_asset action=help 现查，
 * 加类型时只加下面 HELP 里的一项和桥接的操作，不改工具定义。
 */

export const ASSET_ACTIONS = [
  'describe',
  'export',
  'refs',
  'validate',
  'create',
  'duplicate',
  'rename',
  'delete',
  'rows',
  'row',
  'set',
  'add',
  'remove',
  'dirty',
  'revert',
  'open',
  'import',
  'reimport',
  'help',
]

const BP_ACTIONS = ['outline', 'graph', 'node_search', 'edit', 'help']

/** 蓝图的几种资源类：它们的专用动作都在 ue_blueprint */
const BLUEPRINT_CLASSES = ['blueprint', 'widgetblueprint', 'animblueprint', 'blueprintgeneratedclass']

/** 多语言文字怎么写：ue_set、蓝图默认值、DataTable 单元格都一样 */
export const TEXT_HINT =
  '多语言文字（FText）只改内容时写普通文字，key 由 UE 处理；要自己定就写 NSLOCTEXT("命名空间", "key", "文字")、LOCTABLE("字符串表路径", "key")，不翻译的写 INVTEXT("文字")。原来来自字符串表的写普通文字会被拒绝：去改表里那一条（UELink 2.29）。'

const HELP: Record<string, unknown> = {
  通用: {
    说明: '对任何资源都能用。属性读写用 ue_get / ue_set（path 写资源路径，prop 写属性路径）',
    动作: {
      describe: 'path',
      export: 'path, depth?, offset?, limit?, file?',
      refs: 'path, direction?(dependencies|referencers|both), hard?, depth?, limit?',
      validate: 'path，或 paths（多个资源一次查，提交前检查用；只回条数和前几条，完整结果写 report 文件）',
      create: 'path, class?(默认 Blueprint), parent?(蓝图父类), rowStruct?(DataTable 行结构), dryRun?',
      duplicate: 'path, to, dryRun?',
      rename:
        'path, to, dryRun?（也用来移动目录）。当场写盘：引用它的资源会一起改写并保存；引用方有没保存的改动、只读、编不过时拒绝并列出（UELink 2.29 起）',
      delete:
        'path, force?, dryRun?。当场删文件（删之前留备份，ue_undo 能还原）；用 select 批量删要先 dryRun 再带 expect=个数',
      dirty:
        'all?：列出改了没保存的，mine=true 是这个对话改的，othersEdited=true 是里面还有用户手动改的；all=true 连面板没经手的也列（这两样要 UELink 2.29，旧版只列面板改过的）',
      revert:
        'packages?（不给就只放弃这个对话改过的）, force?：放弃没保存的改动，找不回来。别的对话改的、里面有用户手动改动的默认不放弃并列出，确实要放弃带 force=true（会请用户确认）；UELink 2.29 之前分不出有没有用户手动改的，每次都会请用户确认。保存用 ue_save 工具',
      open: 'path',
      import:
        'files（磁盘文件路径数组）, to（导到哪个 /Game 目录）, force?（覆盖已有的）, dryRun?：FBX、贴图、音频等，不弹对话框、不自动保存（UELink 2.16）',
      reimport: 'path，或 paths / select 一批：按资源记下的源文件重新导入，dryRun? 先看能不能（UELink 2.16）',
    },
  },
  DataTable: {
    说明: `行编辑；改动包在编辑器事务里，set 可以 ue_undo 撤回。${TEXT_HINT}`,
    动作: {
      rows: 'path, filter?, offset?, limit?',
      row: 'path, row',
      set: 'path, row, column, value, dryRun?',
      'add / remove': 'path, row, dryRun?',
      duplicate: 'path, row, to（带 row 时是复制行）',
      rename: 'path, row, to（带 row 时是行改名）',
    },
  },
  Blueprint: {
    说明: '蓝图的成员、组件和图表用 ue_blueprint；类默认值用 ue_get / ue_set（path 写蓝图资源路径）',
    动作: {
      'ue_blueprint outline': 'path',
      'ue_blueprint graph': 'path, graph?, node?, format?(pseudo|json), around?, hops?, offset?, limit?',
      'ue_blueprint node_search': 'path, graph?, query',
      'ue_blueprint edit': 'path, ops[], dryRun?, compile?',
      'ue_compile（单独的工具）': 'path：编译并给出通过没有，保存前用它确认',
    },
  },
  DataAsset: { 说明: '没有专用动作：describe / export 看内容，ue_get / ue_set 读改属性（ue_set 能 dryRun 演练）' },
}

function help(cls: string) {
  const want = cls.toLowerCase()
  if (!want) return { 类型: Object.keys(HELP), 提示: '给 class 看某个类型的动作；没列出的类型只有「通用」动作' }
  if (BLUEPRINT_CLASSES.includes(want)) return { 通用: HELP.通用, Blueprint: HELP.Blueprint }
  const key = Object.keys(HELP).find((k) => k.toLowerCase() === want)
  return key && key !== '通用'
    ? { 通用: HELP.通用, [key]: HELP[key] }
    : { 通用: HELP.通用, 提示: `${cls} 没有专用动作，用通用动作和 ue_get / ue_set` }
}

/** 长操作交给 UE 当作业跑：20 秒内做完照常返回，没做完回作业号（long-ops.ts） */
const JOB = { job: true }

/** 长操作的说明：几个工具共用 */
export const JOB_HINT =
  '耗时长的操作（编译、改名、删除、批量校验、蓝图修改）在 UE 里作为作业跑：20 秒内做完照常返回；没做完返回 job（作业号），带 job 再调同一个工具接着等，不要重新发起。'

/** ue_asset 的通用动作；不是这里管的 action 返回 undefined，交回 tools.ts 里 DataTable 和保存那几个 */
export async function assetAction(a: Record<string, unknown>, ctx: OpCtx): Promise<McpResult | undefined> {
  const need = (...keys: string[]) => {
    const miss = keys.filter((k) => !a[k])
    return miss.length ? mcpText(`action=${a.action} 要给 ${miss.join('、')}`, true) : undefined
  }
  // 带 job：接着等之前没做完的作业（改名、删除、批量校验……），不管 action
  if (a.job) return jobResult(await resumeJob(ctx.project.id, str(a.job)), 'ue_asset', a.action)
  // 批量（paths / items / select）；validate 的 paths 是它自己的老用法，照旧
  if (isBatch(a) && a.action !== 'validate') return runBatch('ue_asset', a, ctx, ASSET_ACTIONS)
  switch (a.action) {
    case 'help':
      return out(help(str(a.class)))
    case 'describe':
      return need('path') ?? out(await runOp(ctx, 'asset.describe', { path: a.path }, 120000))
    case 'export':
      return (
        need('path') ??
        out(
          await runOp(
            ctx,
            'asset.export',
            { path: a.path, depth: a.depth, offset: a.offset, limit: a.limit, file: !!a.file },
            120000,
          ),
        )
      )
    case 'refs':
      return (
        need('path') ??
        out(
          await runOp(
            ctx,
            'asset.refs',
            { path: a.path, direction: a.direction ?? 'both', hard: !!a.hard, depth: a.depth, limit: a.limit },
            120000,
          ),
        )
      )
    case 'validate':
      // UELink 2.4 起 paths 一次查多个（提交前检查）：只回条数和前几条，完整结果在 report 文件里
      if (Array.isArray(a.paths) && a.paths.length)
        return out(await runOp(ctx, 'asset.validate', { paths: a.paths.map(String) }, 600000, JOB))
      return need('path') ?? out(await runOp(ctx, 'asset.validate', { path: a.path }, 120000))
    case 'create':
      return (
        need('path') ??
        out(
          await runOp(
            ctx,
            'asset.create',
            {
              path: a.path,
              class: a.class ?? 'Blueprint',
              parent: a.parent,
              rowStruct: a.rowStruct,
              dryRun: !!a.dryRun,
            },
            120000,
          ),
        )
      )
    case 'duplicate':
    case 'rename':
      // 带 row 的是 DataTable 的行操作
      if (a.row) return undefined
      return (
        need('path', 'to') ??
        out(await runOp(ctx, `asset.${a.action}`, { path: a.path, to: a.to, dryRun: !!a.dryRun }, 300000, JOB))
      )
    case 'import': {
      const files = Array.isArray(a.files) ? a.files.map(String) : typeof a.files === 'string' ? [a.files] : []
      if (!files.length) return mcpText('action=import 要给 files（磁盘文件路径数组）', true)
      return (
        need('to') ??
        out(
          await runOp(ctx, 'asset.import', { files, dest: a.to, replace: !!a.force, dryRun: !!a.dryRun }, 1800000, JOB),
        )
      )
    }
    case 'reimport':
      return need('path') ?? out(await runOp(ctx, 'asset.reimport', { path: a.path, dryRun: !!a.dryRun }, 600000, JOB))
    case 'delete':
      return (
        need('path') ??
        out(await runOp(ctx, 'asset.delete', { path: a.path, force: !!a.force, dryRun: !!a.dryRun }, 300000, JOB))
      )
    default:
      return undefined
  }
}

const EDIT_HELP = `ops 是操作数组，整批在一个编辑器事务里执行，任一步失败整批取消。每个操作 {op, ...}：
成员：add_variable {name, type, default?, category?, instanceEditable?, replicated?, exposeOnSpawn?}；set_variable {name, type?, rename?, default?, …同上}；remove_variable {name, force?}；add_function {name, inputs?:[{name,type}], outputs?:[{name,type}], pure?}（和父类可重写的函数同名就是重写它，回 override: true，这时不能给 inputs / outputs）；remove_function {name, force?}。
类设置：add_interface {interface}；remove_interface {interface, keepFunctions?}（keepFunctions: true 留下已经实现的函数）；reparent {parent, force?}（换到不是原父类子类的类时会丢继承来的变量和组件，默认失败并列出，看过确认再 force: true，换完丢了什么在 dataLoss；控件、动画、接口、函数库、Actor、普通对象之间不能换，force 也不行）；set_default {prop, value}（类默认值，prop 同 ue_get）。
组件：add_component {name, class, parent?, asRoot?}（不写 parent 挂在场景根下面，parent 可以是父蓝图或 C++ 的组件；要换掉场景根才写 asRoot: true）；remove_component {name, force?}；set_component {name, prop, value}（继承来的组件也能改，只影响这个蓝图）。
一条改多个：set_variable / remove_variable / remove_function / set_component / remove_component 的 name 可给数组，每项可写通配符（* ?，不分大小写）；组件另可 componentClass（组件类，含子类），不写 name 就是这个类的全部组件；remove_node 的 node 可给 id 数组。展开后在同一个事务里逐个做，任一个失败整批取消；结果带 count 和 each。
改属性（set_component / set_default）：props {属性路径: 值} 一次改多个属性；where 是期望的当前值（用 props 时写 {属性路径: 期望值}），对不上的跳过（skipped）；结果带 prev 和 value，演练也有，可以先看改前改后。改默认值时子蓝图和已放好的实例会跟着变（propagated 是个数），notPropagated 列的是自己单独改过、没跟着变的：要一起改就单独改它们。
没有才加：add_variable / add_function / add_component / add_interface 加 ifMissing: true，已经有了就跳过，同一组操作可以重跑。
节点（graph 不写是事件图）：add_node {graph?, as?, spawner 或 kind, x?, y?, comment?, pins?:{引脚名:默认值}}，kind 有 call {function:"类名.函数名"}、get / set {variable}、branch、sequence、cast {class}、self、event {name:"BeginPlay"}、custom_event {name, inputs?}、macro {macro:"ForEachLoop"}，其余先 node_search 拿 spawner；remove_node {node, force?}；set_pin {pin:"节点.引脚", value}；connect {from:"节点.引脚", to:"节点.引脚", replace?}；disconnect {from, to?}（不写 to 断开全部连线）；move {node, x, y}；comment {graph?, text, nodes?:[节点]}。add_node 给了 pins 时回 defaults（写进去之后的值）；set_pin 的引脚连着线时回 note：写的默认值要断开那条线才起作用。
不弄断原来的逻辑（下面说的默认失败、existing、broke 要 UELink 2.29；旧版直接断掉、直接删，不报，也不认 replace / force / asRoot。结果带 note 说是旧版时，没报错不等于没断，按它说的读回来核对）：
- 执行线一个输出只能接一处。connect 会顶掉原来的执行线时默认失败并说原来接着谁：先把新节点插进去再接回原来那个（A→新、新→原来的），确实不要原来那条才 replace: true；顶掉的写在 broke 里，要检查。
- 一个蓝图里同名事件只有一个。add_node event 时已经有了就返回原来那个节点（existing: true），then 是它现在接着谁：接在那条线的末尾或中间，不要直接从事件重新接一条把它顶掉。
- 删变量、组件、函数、节点或改变量类型时，有节点在用会失败并列出图名和节点 id：先改掉那些用处再删；确实要连着断掉才 force: true，结果里 removedNodes / brokenLinks 是断了哪些；stillUsedBy 是别的蓝图里还在用它的地方，force 不会改它们，它们会编不过，要接着去改。
- 删节点时执行线一进一出的会自动把前后接上，接了什么在 reconnected。
- 正在 PIE 时 edit、编译都会拒绝，演练也拒绝：先停 PIE（ue_editor pie_stop）。
类型：bool、int、int64、float、byte、name、string、text、结构体名（Vector、Transform、自定义结构）、枚举名、类名（对象引用）、class<类>、soft<类>，可套 array<> / set<> / map<键,值>。类名写短名对上好几个类时会报错并列出路径（加组件、换父类、转换节点、变量类型、类名.函数名都一样）：照列出来的完整路径写。
${TEXT_HINT}
节点用 id（graph 结果里 # 后那段）或本批 add_node 的 as 名引用；引脚别名 exec / then / self / return；不给位置自动排。
没有加、改、删成的和真改了的都在每步结果里：结果写 unchanged 的是本来就这样，没有动。`

/** 保存的结果给 Agent：没编过的按报错回，还在编的给作业号；实际写回的文件交给面板记成这一轮的改动（进改动卡片和完成依据） */
function saveResult(r: SaveOutcome, left: Pick<Scope, 'others' | 'mixed'> = { others: [], mixed: [] }): McpResult {
  if (r.state === 'blocked') return mcpText(r.message, true)
  if (r.state === 'compiling')
    return out({
      job: r.job,
      status: 'compiling',
      packages: r.packages.length,
      ...leftOut(left, '保存'),
      // 停在断点、卡住时只说「还在编译」，Agent 会一直接着等
      ...(r.stuck && { stuck: r.stuck }),
      note: `还在编译，没有保存：${r.stuck ? '现在问不到进度（原因见 stuck），先按它说的处理，再' : ''}带 job=${r.job} 再调一次 ue_save 接着等，编过了接着存，不要重新发起`,
    })
  const saved = ((r.res.saved as unknown[]) ?? []).map(String).filter(Boolean)
  const removed = ((r.res.removed as unknown[]) ?? []).map(String).filter(Boolean)
  return {
    ...out({ ...r.res, ...leftOut(left, '保存') }),
    changed: [...saved, ...removed],
  }
}

/** ue_compile 的批量：汇总里全部 ok / warnings 才算通过，交给面板的完成依据 */
async function compileBatch(a: Record<string, unknown>, ctx: OpCtx) {
  const r = a.job
    ? await jobResult(await resumeJob(ctx.project.id, str(a.job)), 'ue_compile', undefined)
    : await runBatch('ue_compile', a, ctx)
  if (r.isError) return r
  let sum: { status?: string; items?: number; ok?: number; lines?: string[] } = {}
  try {
    sum = JSON.parse(String((r.content?.[0] as { text?: string } | undefined)?.text ?? '{}'))
  } catch {
    return r
  }
  // 还在编：不给完成依据
  if (!sum.status || sum.status === 'running' || sum.status === 'queued') return r
  return { ...r, verified: { passed: sum.status === 'done' && sum.ok === sum.items, name: '蓝图编译' } }
}

export const ASSET_TOOLS = [
  tool(
    'ue_blueprint',
    '读写蓝图（path 是蓝图资源路径 /Game/...；普通蓝图：Actor、组件、对象、函数库、接口）。由粗到细读：action=outline 大纲（父类、接口、变量、组件树、各张图和函数的入参出参、编译状态和上次的错误；父蓝图的组件在 inheritedComponents，owner 是它的值存在哪个蓝图里、overridden=true 是这个蓝图已经有自己的一份，要改用 edit 的 set_component，只影响这个蓝图；orphan=true 的组件从根走不到，运行时不会创建）；action=graph 读一张图（graph 是图名，不写是事件图）：默认给伪代码（沿执行线一行一句，行尾 #节点id，@id.引脚 指某个节点的输出），format=json 给节点和引脚连线（offset / limit 分页，around=节点id + hops 只取周围几跳），node=节点id 看一个节点的全部引脚。' +
      'action=node_search 按 query 查能放的节点，spawner 给 add_node 用。' +
      'action=edit 按操作列表修改（改完自动编译，返回每步结果、新节点 id、编译错误及节点 id、受影响的子类）；dryRun=true 演练（真实执行和编译后取消，不留改动），复杂修改先演练。正在 PIE 时改不了、演练也不行，先停 PIE。' +
      '修改只在内存里（标脏），ue_save 保存，保存前可 ue_undo 撤回；类默认值用 ue_get / ue_set。' +
      '会断掉原来的连线、删掉还有节点在用的变量或组件、换掉不兼容的父类时默认失败并说明原来是什么样，确认要这样才按 help 里写的加 replace / force；UELink 2.29 之前不拦也不报，结果会带 note，按它说的读回来核对。' +
      '20 秒没做完回 job，带 job 再调接着等。' +
      BATCH_HINT +
      ' compile="end" 整批改完再编译。' +
      '\nedit 的 ops 是 [{op, ...}]，op 有：add_variable / set_variable / remove_variable、add_function / remove_function、add_interface / remove_interface、reparent、set_default、add_component / set_component / remove_component、add_node / remove_node / set_pin / connect / disconnect / move / comment。' +
      '一条可以改多个：name 给数组或通配符（组件可按 componentClass 选），set_component / set_default 用 props 一次改多个属性，where 只改当前值对得上的，add_* 加 ifMissing 已有就跳过。每个 op 的参数和类型写法先 action=help 看一次。',
    {
      action: { type: 'string', enum: BP_ACTIONS },
      path: { type: 'string' },
      graph: { type: 'string' },
      node: { type: 'string' },
      format: { type: 'string', enum: ['pseudo', 'json'] },
      around: { type: 'string' },
      hops: { type: 'number' },
      offset: { type: 'number' },
      limit: { type: 'number' },
      query: { type: 'string' },
      ops: { type: 'array', items: { type: 'object' } },
      dryRun: { type: 'boolean' },
      // true / false，或 "end"（批量时整批改完再统一编译）
      compile: {},
      job: { type: 'string' },
      ...BATCH_PROPS,
      target: TARGET,
    },
    ['action'],
    async (a, ctx) => {
      const path = a.path
      if (a.job) return jobResult(await resumeJob(ctx.project.id, str(a.job)), 'ue_blueprint', a.action)
      if (a.action === 'help') return out(EDIT_HELP)
      if (isBatch(a)) return runBatch('ue_blueprint', a, ctx, BP_ACTIONS)
      if (!path) return mcpText('要给 path（蓝图资源路径），多个用 paths / select', true)
      switch (a.action) {
        case 'outline':
          return out(await runOp(ctx, 'bp.outline', { path }, 120000))
        case 'graph': {
          const r = await runOp(
            ctx,
            'bp.graph',
            {
              path,
              graph: a.graph ?? '',
              node: a.node ?? '',
              format: a.format ?? 'pseudo',
              around: a.around ?? '',
              hops: a.hops,
              offset: a.offset,
              limit: a.limit,
            },
            120000,
          )
          // 伪代码直接给文字：包在 JSON 里换行全成了 \n，读起来费劲
          if (typeof r.pseudo === 'string')
            return out(
              `graph=${r.graph} kind=${r.kind} nodes=${r.total}${r.more ? '（太长截断了，用 format=json 分页看后面的）' : ''}\n${r.pseudo}`,
            )
          return out(r)
        }
        case 'node_search':
          return out(
            await runOp(ctx, 'bp.node_search', { path, graph: a.graph ?? '', query: a.query, limit: a.limit }, 120000),
          )
        case 'edit':
          if (!Array.isArray(a.ops) || !a.ops.length) return mcpText('action=edit 要给 ops（操作数组）', true)
          const compile = a.compile !== false
          return out(await runOp(ctx, 'bp.edit', { path, ops: a.ops, dryRun: !!a.dryRun, compile }, 300000, JOB))
        // 编译拆成了 ue_compile（面板据此把编译结果算进完成依据）；老会话里还按旧说明调的，指过去
        case 'compile':
          return mcpText('只编译改用 ue_compile 工具（path 参数不变）', true)
        default:
          return mcpText(`不认识的 action：${a.action}`, true)
      }
    },
  ),
  tool(
    'ue_save',
    '保存资源：把编辑器里改了没保存的包写回磁盘。packages 不给时只存这个对话改过的，别的没保存的（用户手动改的、别的对话改的）列在 others 里不动，自己改过但里面还有用户手动改的列在 mixed 里也不动；要存哪几个就写明，写明的里面有别的对话或用户改过、还没保存的，会先请用户确认。按「权限与设置」的资源权限请用户确认；P4 项目先签出、新文件 add，都进默认变更列表不提交。写盘前自动留一份原来的文件，存错了用 ue_undo 能还原。默认先把要保存的蓝图一起编译一遍，全部通过才写盘，有没编过的、或用到它们的蓝图编不过，整批不保存、P4 也不签出，按返回的错误修好再 ue_save；改完蓝图直接 ue_save 一步到位，不用先 ue_compile。编译 20 秒没完返回 job，带 job 再调接着等、编过了接着存。ignoreAffected=true 只在那些用到它的蓝图本来就编不过时用；compile=false 跳过编译，只在用户明确要求时用。',
    {
      packages: { type: 'array', items: { type: 'string' } },
      job: { type: 'string' },
      ignoreAffected: { type: 'boolean' },
      compile: { type: 'boolean' },
      target: TARGET,
    },
    [],
    async (a, ctx) => {
      if (a.job) return saveResult(await resumeSave(ctx, str(a.job)))
      const { packages, ...left } = await scopeOf(ctx, a.packages, '保存')
      const opts = { compile: a.compile !== false, ignoreAffected: a.ignoreAffected === true }
      return saveResult(await savePackages(ctx, packages, opts), left)
    },
    {
      effect: 'edit',
      // 守卫判断要改哪些文件：给了 packages 就按 /Game 换成 Content 下的文件；不给（保存全部）算不出
      targets: (a, root) =>
        (Array.isArray(a.packages) ? a.packages : []).map((p) => packageToDisk(root, String(p))).filter(Boolean),
    },
  ),
  tool(
    'ue_compile',
    '编译蓝图（path 是蓝图资源路径 /Game/...），返回编译状态（ok / warnings / error）、错误和警告（带图名和节点 id）、受影响的子类和调用方。改完蓝图、保存之前用它确认通过；有错按节点 id 用 ue_blueprint edit 修，再编译。正在 PIE 时不能编译，先停 PIE。' +
      '大蓝图编译久：20 秒内没编完返回 job，带 path 和 job 再调一次接着等。一次编多个蓝图用 paths / select（结果按蓝图汇总，全部通过才算通过）。',
    { path: { type: 'string' }, job: { type: 'string' }, ...BATCH_PROPS, target: TARGET },
    [],
    async (a, ctx) => {
      if (isBatch(a) || (a.job && !a.path)) return compileBatch(a, ctx)
      if (!a.path) return mcpText('要给 path（蓝图资源路径），多个用 paths / select', true)
      const res = a.job
        ? await resumeJob(ctx.project.id, str(a.job))
        : await runOp(ctx, 'bp.compile', { path: objectPathOf(str(a.path)) }, 300000, JOB)
      // 还在编：不给完成依据，等带 job 再调拿到结果
      if (res.job && !res.compile) return out(res)
      const status = String((res.compile as { status?: string } | undefined)?.status ?? '')
      const file = packageToDisk(ctx.project.root, str(a.path))
      // 编译结论交给面板的完成依据：通过的蓝图不再要求跑项目的测试步骤，没通过时不让对话结束
      return {
        ...out(res),
        verified: {
          passed: status === 'ok' || status === 'warnings',
          name: '蓝图编译',
          ...(file && { files: [file] }),
        },
      }
    },
    { effect: 'verify' },
  ),
  tool(
    'ue_python',
    '在 UE 编辑器里执行 Python（兜底用：别的 ue_* 工具做不到的编辑器操作）。按 UE 页「权限与设置」的「执行 Python」：默认直接执行，用户也可设成每次确认或不允许；项目要启用引擎的 Python Editor Script Plugin。code 是完整脚本（import unreal），print 的内容和执行期间的日志在 output 里。能用 ue_asset、ue_blueprint、ue_get / ue_set 做的不要用它（批量也一样：那些用 select 一次选一批、不限个数，有演练、逐项结果和编译回读）。面板自动把整段包进一个编辑器事务：改了资源时返回 changed（改了哪些包）和 tx，ue_undo 能整次撤回。会改资源的脚本必须：DRY_RUN=True 先演练打印改前改后；不保存、不签出、不改名删除，改完用 ue_save 存（默认先编译通过才写盘）；每项 try/except，结尾只打印一行 JSON 汇总，长明细写 Saved/AgentPanel/py-out/ 只打印路径；单次不超过 600 秒。细则见技能 ue-asset-authoring「MCP 还是 Python」。',
    { code: { type: 'string' }, timeoutMs: { type: 'number' }, target: TARGET },
    ['code'],
    async (a, ctx) => {
      const timeoutMs = Math.min(Math.max(Number(a.timeoutMs) || 60000, 1000), 600000)
      const r = await runOp(ctx, 'python', { code: str(a.code) }, timeoutMs)
      return { ...out(r), ...(r.failed === true && { isError: true }) }
    },
  ),
]
