// 假桥接里 UELink 2.29 加的字段和行为（protocol.md「改东西的共同规则」「改蓝图」「资源」）：继承来的组件（owner / overridden）、
// 没跟着变的（notPropagated）、撤回后要再存（needSave）、编不过的拦住 PIE（brokenBlueprints）、漏给的参数（defaulted）、批量作业。
// 单独一个文件，fake-bridge.mjs 只在不是 2.28 时盖上去。默认什么都不拦，要拦的场景由用的脚本改 state.v229
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const pkgOf = (p) => String(p).split('.')[0]
const p = (name, type, value, o = {}) => ({ name, type, value, edit: true, readOnly: false, ...o })
/** 失败的回包：2.29 起带上操作已经填好的字段 */
const failWith = (error, fields) => Object.assign(new Error(error), { fields })

/** 父蓝图：BP_Hero 继承它的组件 */
const PARENT = '/Game/BP_HeroBase'
const parentOf = (name) => `${PARENT}.BP_HeroBase_C:${name}_GEN_VARIABLE`
const ownOf = (BP, name) => `${BP}.BP_Hero_C:${name}_GEN_VARIABLE`

const mesh = (path, name, loc) => ({
  object: { path, name: `${name}_GEN_VARIABLE`, class: 'StaticMeshComponent' },
  kind: 'asset',
  props: [
    p('RelativeLocation', 'FVector', loc, { category: 'Transform', displayName: 'Location' }),
    p('BoundsScale', 'float', 1, { category: 'Rendering', displayName: 'Bounds Scale' }),
    p('CastShadow', 'bool', true, { category: 'Lighting', displayName: 'Cast Shadow' }),
    p('ComponentTags', 'TArray<FName>', ['weapon', 'metal'], {
      ...{ category: 'Tags', displayName: 'Component Tags', container: 'array', count: 2, inner: 'FName' },
    }),
  ],
})

/** 细节面板用的对象（makeDetails 的第二个参数）：父蓝图和 BP_Hero 自己的组件模板、BP_Hero 的类默认值 */
export const objects229 = (BP) => ({
  [`${BP}.BP_Hero`]: {
    object: { path: `${BP}.BP_Hero`, name: 'BP_Hero', class: 'Blueprint' },
    kind: 'asset',
    props: [p('MaxHP', 'float', 120, { category: 'Stats', displayName: 'Max HP' })],
  },
  [parentOf('Weapon')]: mesh(parentOf('Weapon'), 'Weapon', { x: 10, y: 0, z: 40 }),
  [ownOf(BP, 'Shield')]: mesh(ownOf(BP, 'Shield'), 'Shield', { x: -10, y: 0, z: 40 }),
  [ownOf(BP, 'Health')]: {
    object: { path: ownOf(BP, 'Health'), name: 'Health_GEN_VARIABLE', class: 'BP_HealthComponent_C' },
    kind: 'asset',
    props: [
      p('MaxHealth', 'float', 120, { category: 'Health', displayName: 'Max Health' }),
      p('RegenPerSecond', 'float', 5, { category: 'Health', displayName: 'Regen Per Second' }),
    ],
  },
})

/** base：2.29 之前就有的那份操作，这里只补新的行为，其余交给它 */
export function ops229(base, { state, root, bp: BP, details }) {
  const v = (state.v229 = {
    /** 有自己一份的继承组件 */
    owned: new Set(['Shield']),
    /** 编不过的蓝图：开 PIE 被它们拦下 */
    broken: [],
    /** 改这些属性时没跟着变的：属性名 → 几处 */
    behind: {},
    /** 每个包最后一次存盘是第几次 */
    savedAt: {},
    undone: new Set(),
    steps: 0,
    jobs: new Map(),
  })

  /** 记一步能撤的修改：undo 之后要不要再存，看这一步之后这个包存没存过 */
  const step = (pkg, undo) => {
    const id = `edit${++v.steps}`
    state.bp.tx.push({ id, undo, pkg, at: state.assets.saves })
    state.bp.dirty.add(pkg)
    return id
  }
  const setAsset = (a) => {
    const o = details.objs[a.path]
    const before = structuredClone(o.props)
    const r = base.set(a)
    const behind = v.behind[a.prop]
    return {
      ...r,
      tx: step(pkgOf(a.path), () => (o.props = before)),
      ...(behind && { propagated: 2, notPropagated: behind }),
    }
  }
  /** 改继承来的组件：先在当前蓝图留一份自己的，父蓝图那份不动 */
  const setComponent = ({ name, prop, value }) => {
    const own = ownOf(BP, name)
    const fresh = !details.objs[own] && details.objs[parentOf(name)]
    if (!details.objs[own] && !fresh) throw new Error(`没有组件 ${name}`)
    if (fresh) {
      details.objs[own] = { ...structuredClone(fresh), object: { ...fresh.object, path: own } }
      v.owned.add(name)
    }
    const o = details.objs[own]
    const before = structuredClone(o.props)
    const { prev, value: now } = base.set({ path: own, prop, value })
    const undo = () => {
      o.props = before
      if (fresh) v.owned.delete(name)
      if (fresh) delete details.objs[own]
    }
    const behind = v.behind[prop]
    return { undo, res: { op: 'set_component', name, prev, value: now, ...(behind && { notPropagated: behind }) } }
  }
  const undoOne = (a) => {
    const top = state.bp.tx.at(-1)
    // 别的假操作按栈的长度编号，会和撤掉的重号：先看栈顶
    if (top?.id !== a.tx) throw new Error(v.undone.has(a.tx) ? '这一步已经撤掉了' : '这一步不在撤销栈顶')
    state.bp.tx.pop().undo()
    v.undone.add(a.tx)
    const needSave = (v.savedAt[top.pkg] ?? 0) > (top.at ?? Infinity)
    if (needSave) state.bp.dirty.add(top.pkg)
    return { undone: true, needSave }
  }
  /** paths / items：逐个做，马上回作业号，结果写进 Saved/UELink/jobs（和真桥接一样，回包里只有汇总） */
  const batch = (op, one) => (a) => {
    if (!a.items) return one(a)
    const id = `uelink-${v.jobs.size + 1}`
    const steps = a.items.map((args, item) => {
      try {
        return { op, item, phase: 'apply', state: 'ok', args, result: one(args) }
      } catch (e) {
        return { op, item, phase: 'apply', state: 'failed', args, error: e.message }
      }
    })
    const list = steps.map((s) => ({ path: s.args.path, item: s.item, state: s.state, error: s.error }))
    const failed = list.filter((x) => x.state === 'failed').length
    const sum = { op, items: list.length, ok: list.length - failed, failed, list }
    const report = path.join(root, 'Saved', 'UELink', 'jobs', `${id}.json`)
    mkdirSync(path.dirname(report), { recursive: true })
    writeFileSync(report, JSON.stringify({ steps, batch: sum }))
    v.jobs.set(id, { id, status: 'done', total: steps.length, finished: steps.length, report, batch: sum })
    return { job: id }
  }

  const comp = (name, cls, o) => ({
    name,
    class: cls,
    parent: '',
    root: false,
    scene: true,
    created: 'blueprint',
    ...o,
  })
  const inherited = (name) => ({
    ...(v.owned.has(name)
      ? { path: ownOf(BP, name), owner: `${BP}.BP_Hero`, overridden: true }
      : { path: parentOf(name), owner: `${PARENT}.BP_HeroBase` }),
    inherited: true,
  })
  const ROOT = `${BP}.Default__BP_Hero_C:CapsuleComponent`

  return {
    components: (a) =>
      pkgOf(a.path) !== BP || a.path.includes(':')
        ? base.components(a)
        : {
            scs: true,
            items: [
              comp('CapsuleComponent', 'CapsuleComponent', { path: ROOT, root: true, created: 'native' }),
              comp('Weapon', 'StaticMeshComponent', { parent: ROOT, ...inherited('Weapon') }),
              comp('Shield', 'StaticMeshComponent', { parent: ROOT, ...inherited('Shield') }),
              comp('Health', 'BP_HealthComponent_C', { path: ownOf(BP, 'Health'), scene: false }),
            ],
          },
    'bp.outline': (a) => {
      const o = base['bp.outline'](a)
      return {
        ...o,
        components: [
          ...o.components,
          { name: 'OldTrail', class: 'NiagaraComponent', template: ownOf(BP, 'OldTrail'), orphan: true },
        ],
        inheritedComponents: ['Weapon', 'Shield'].map((name) => {
          const { path: template, owner, overridden } = inherited(name)
          return { name, class: 'StaticMeshComponent', template, owner, ...(overridden && { overridden }) }
        }),
      }
    },
    'bp.edit': (a) => {
      if (!a.ops.every((o) => o.op === 'set_component')) {
        const r = base['bp.edit'](a)
        if (r.tx) Object.assign(state.bp.tx.at(-1), { pkg: BP, at: state.assets.saves })
        return r
      }
      const done = a.ops.map(setComponent)
      const tx = step(BP, () => done.reverse().forEach((x) => x.undo()))
      const compile = { status: 'ok', errors: 0, warnings: 0, messages: [], nodes: [], affected: [] }
      return { path: a.path, dryRun: false, results: done.map((x) => x.res), compile, tx }
    },
    set: batch('set', (a) =>
      details.objs[a.path] && !a.path.includes(':PersistentLevel') ? setAsset(a) : base.set(a),
    ),
    'asset.save': (a) => {
      const r = base['asset.save'](a)
      for (const x of r.savedPackages) v.savedAt[x] = state.assets.saves
      return r
    },
    'asset.undo': batch('asset.undo', undoOne),
    'job.wait': (a) => v.jobs.get(a.id) ?? { status: 'failed', error: `没有这个作业 ${a.id}` },
    pie: (a) => {
      if (a.action === 'start' && v.broken.length && !a.force) {
        const names = v.broken.map((x) => x.split('.').pop()).join('、')
        throw failWith(
          `有 ${v.broken.length} 个蓝图编不过，没有启动 PIE（${names}）：先用 ue_compile 看错误、修好，或者带 force=true 照样启动`,
          { brokenBlueprints: v.broken },
        )
      }
      return base.pie(a)
    },
    functions: (a) => ({
      ...base.functions(a),
      items: [
        ...base.functions(a).items,
        {
          name: 'ApplyDamage',
          owner: 'BP_Hero_C',
          category: 'Health',
          tooltip: '扣血',
          params: [
            { name: 'WorldContextObject', type: 'UObject*', worldContext: true },
            { name: 'Amount', type: 'float' },
            { name: 'Multiplier', type: 'float', default: '1.000000' },
            { name: 'DamageKind', type: 'EDamageKind', enum: ['Physical', 'Fire'], default: 'Physical' },
          ],
          ret: 'float',
          access: 'public',
          blueprint: true,
        },
        {
          name: 'QuitGame',
          owner: 'BP_Hero_C',
          category: '',
          tooltip: '',
          params: [],
          ret: '',
          access: 'public',
          blueprint: true,
          instead: '要停 PIE 用 ue_editor action=pie_stop；关编辑器由用户自己来，没保存的改动会丢',
        },
      ],
    }),
    call: (a) => {
      if (a.function !== 'ApplyDamage') return base.call(a)
      state.calls.push(`ApplyDamage(${JSON.stringify(a.args ?? {})})`)
      const amount = Number(a.args?.Amount ?? 0)
      return { ret: amount, out: {}, ms: 0.2, ...(a.args?.Amount === undefined && { defaulted: ['Amount'] }) }
    },
  }
}
