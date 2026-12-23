import type { McpResult } from '../../../sdk/server.ts'
import { runOp } from '../ops.ts'
import { out, str, tool } from '../toolkit.ts'
import { gtApi, gtValidate, gtVars, gtWidgets, STRUCT_MAX } from './gt-author/tool-actions.ts'
import { gtLibrary } from './gt-author/library.ts'
import { gtEdit } from './gt-author/edit.ts'
import { scenarioRoot } from './gt-disk.ts'
import { gtCovers, notePassOf } from './gt-covers/look.ts'
import { gtProps } from './gt-ref/tool.ts'
import { gtScreen } from './gt-ref/screen.ts'
import { gtVerdict, withBlockedHint } from './gt-verdict.ts'
import { compactRun } from './gt-run-compact.ts'
import { JOB_WAIT_DEFAULT_MS, jobProgress, waitIdle, waitJob } from './gt-job-wait.ts'
import { readLocal } from '../store.ts'
import { refOfRun } from '../../shared/gt-script/gm/ref-of-run.ts'
import { docActions, lookDocs } from './gt-docs/look-docs.ts'
import { recordRun, recordValidate, recordVerdict } from './gt-stats/record.ts'
import { pausedOnFailHint, pendingFailure, resumeFailed, withFailInfo } from './gt-fail.ts'

/**
 * ue_gametest（面板 ADR 0067：GameTest 一个工具，同一对象的操作用 action 区分）。从 tools-ext.ts 分出来：
 * 脚本化（GameTest 1.9.0）加了 vars / widgets / api / validate 四个查和校验的 action（定稿 11 节），
 * 对象引用（GameTest 2.0.0，协议 game-test-ref）加了 props（属性树和推荐标识）；migrate 随 v5 删掉（旧脚本不迁移），
 * 实现在 gt-author/、gt-ref/，这里只做分发。怎么写 v5 脚本放在技能 ue-gametest-authoring 里，说明只写各 action 做什么，免得超长。
 * 0.55.0 起（测试页梳理 B8、ADR 0067 一个工具不超过 10 个 action）：只读的查询并成 look what=…，旧名调用回一句改用什么
 */
const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && v !== '' && v !== undefined ? Number(v) : d)

/** gt.run 的参数：批量（tag / scenarios）、场景文件、临时步骤三选一 */
function runArgs(a: Record<string, unknown>) {
  const delay = a.stepDelayMs !== undefined ? { stepDelayMs: num(a.stepDelayMs, 0) } : {}
  // 失败后原样再跑几次（GameTest 2.13.0）：批量没写时 GameTest 按运行配置（默认 1），单跑默认 0
  const rerun = a.rerunOnFail !== undefined ? { rerunOnFail: num(a.rerunOnFail, 0) } : {}
  if (a.tag) return { tag: a.tag, ...(a.name ? { name: a.name } : {}), ...rerun }
  if (Array.isArray(a.scenarios) && a.scenarios.length)
    return { scenarios: a.scenarios, ...(a.name ? { name: a.name } : {}), ...rerun }
  // 按表跑（GameTest 2.13.0）：同一份脚本按参数表一行跑一次，复用批量
  if (a.scenario && Array.isArray(a.rows) && a.rows.length)
    return { scenario: a.scenario, rows: a.rows, ...(a.name ? { name: a.name } : {}), ...rerun }
  // 随机种子（GameTest 2.13.0）：报告里的 seed 原样传回来，随机出来的结果和那次一样
  const all = {
    ...(a.ignoreSkipIf === true ? { ignoreSkipIf: true } : {}),
    ...(a.seed !== undefined ? { seed: Math.trunc(num(a.seed, 0)) } : {}),
  }
  const v3 = Object.fromEntries(
    ['params', 'from', 'to', 'through'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]),
  )
  // Agent 单跑场景默认失败就停住（全面审视 A5）：现场留着，改好这一步 resume 在现场重做，不用从头跑、不重开游戏
  const pause = { pauseOnFail: a.pauseOnFail !== false }
  if (a.scenario) return { scenario: a.scenario, ...delay, ...all, ...v3, ...pause, ...rerun }
  return { steps: a.steps ?? [], name: a.name || 'agent', ...delay, ...all }
}

/** 上一次 run 最多等它收尾 10 秒（stop、停 PIE 都在下一帧才结束） */
const IDLE_WAIT_MS = 10000

/** gt.job 读不到（编辑器没开、旧版）不挡 run / stop：交给后面那个操作自己报 */
const readJob = (op: Op) => () => op('gt.job', { steps: 0 }, 5000).catch(() => ({ busy: false }))

/** run 前等上一次收尾；等不到不发 run，说清楚该怎么办 */
async function gtRun(op: Op, a: Record<string, unknown>, ctx: Parameters<typeof resumeFailed>[1]) {
  // 停在 to / through 上的 run 接着跑（碰杯复盘 O6）：不重开游戏、不重跑前半段
  if (a.resume === true) {
    const job: Record<string, unknown> = await readJob(op)()
    if (job.status !== 'paused')
      return {
        error: 'not_paused',
        message: '现在没有停住的测试：resume 只接着跑停在 to / through 上、或停在失败上的那次',
      }
    // 停在失败上（pauseOnFail）：按场景文件里这一步现在的写法在现场重做
    const failed = await resumeFailed(op, ctx, a, str(a.scenario) || str(job.scenario))
    if (failed) return failed
    await op('gt.debug', { action: 'resume' })
    return { resumed: true, runId: job.runId, hint: '接着跑了：action=job 等结果' }
  }
  const prev = await waitIdle(readJob(op), { waitMs: IDLE_WAIT_MS })
  if (prev.busy === true)
    return {
      error: 'busy',
      message: `上一次测试（${String(prev.name ?? prev.runId ?? '')}）还在跑：等它跑完（action=job）或先 action=stop，再 run`,
    }
  return op('gt.run', runArgs(a))
}

/** stop 发出后等它真正结束再返回，Agent 接着 run 不会撞上 */
async function gtStop(op: Op) {
  const r = await op('gt.stop')
  const job = await waitIdle(readJob(op), { waitMs: IDLE_WAIT_MS })
  return job.busy === true ? { ...r, stillStopping: true, hint: '还在收尾，过几秒再 run' } : { ...r, stopped: true }
}

const withVerdict = (r: McpResult, verified: McpResult['verified']) => (verified ? { ...r, verified } : r)

type Op = (name: string, args?: Record<string, unknown>, timeout?: number) => Promise<Record<string, unknown>>

/**
 * ue_gametest look what=history：给 scenario 是这个场景的历史；不给时再带上这次会话最近的 run（gt.runs），
 * 临时步骤不进按场景的历史，Agent 只能从这里找回 runId。编辑器没开时 gt.runs 拿不到，只回历史
 */
async function gtHistory(op: Op, a: Record<string, unknown>) {
  if (a.scenario) return op('gt.history', { scenario: a.scenario })
  const [history, runs] = await Promise.all([op('gt.history', {}), op('gt.runs', {}).catch(() => undefined)])
  return runs ? { ...history, recentRuns: runs.runs ?? runs } : history
}

/**
 * look 能看的：原来各自一个 action 的查询，加上 gmRecent（用户最近在 GM 页点过的，转成「执行 GM」步骤）。
 * 0.75.0 起 history 也并进来，腾出位置给 edit（ADR 0067 一个工具不超过 10 个 action）
 */
const LOOK = [
  'status',
  'actions',
  'vars',
  'widgets',
  'api',
  'props',
  'scenarios',
  'library',
  'gmRecent',
  'history',
  'docs',
  'screen',
  'covers',
] as const

/** 用户刚在 GM 页调过的 GM → 能直接放进脚本的 gm.run 步骤（测试页梳理 F5）；对象调用那种记录不是 GM，跳过 */
async function gmRecent(projectId: string, a: Record<string, unknown>) {
  const list = (await readLocal(projectId)).gmRecent ?? []
  const steps = list
    .map((r) => ({ r, gm: refOfRun(r) }))
    .filter((x) => x.gm)
    .slice(0, num(a.limit, 10))
    .map(({ r, gm }) => ({ ok: r.ok, at: new Date(r.at).toISOString(), step: { action: 'gm.run', gm } }))
  return {
    count: steps.length,
    items: steps,
    ...(steps.length ? {} : { note: '用户最近没在 GM 页执行过 GM' }),
  }
}

async function look(op: Op, a: Record<string, unknown>, ctx: Parameters<typeof gtVars>[2]) {
  switch (a.what) {
    case 'status':
      return out(await op('gt.health'))
    case 'actions':
      // 编辑器没开（或旧版 GameTest 没有 gt.actions）时回打包的清单：Agent 照样能查字段，不去翻 C++ 源码
      return out(
        await op('gt.actions').catch((e: unknown) => ({
          ...docActions(str(a.filter) || undefined),
          offline: true,
          note: `编辑器里读不到（${e instanceof Error ? e.message : String(e)}），这是随 UE 插件打包的清单`,
        })),
        STRUCT_MAX,
      )
    case 'vars':
      return out(await gtVars(op, a, ctx))
    case 'widgets':
      return out(await gtWidgets(op, a, ctx))
    case 'api':
      return out(await gtApi(op, a, ctx))
    case 'props':
      return out(await gtProps(op, a), STRUCT_MAX)
    case 'screen':
      return out(await gtScreen(op, a), STRUCT_MAX)
    case 'scenarios':
      return out(await op('gt.scenarios', { query: a.query, limit: 100 }))
    case 'library':
      // 读磁盘：编辑器没开也能查
      return out(await gtLibrary(await scenarioRoot(ctx.project.root), a))
    case 'gmRecent':
      return out(await gmRecent(ctx.project.id, a))
    case 'history':
      return out(await gtHistory(op, a))
    case 'covers':
      return out(await gtCovers(ctx.project.root, a))
    case 'docs':
      // 打包的 GameTest 文档：查写法先用它，不读插件源码（2026-11-30 用户反馈 Agent 去翻 GameTestEventWatch.cpp）
      return out(lookDocs(str(a.query) || undefined), STRUCT_MAX)
    default:
      return out({ error: `look 要给 what：${LOOK.join(' / ')}` })
  }
}

export const GT_TOOL = tool(
  'ue_gametest',
  'GameTest：在 PIE / 游戏进程里跑 UI 和玩法测试脚本（场景根下的 JSON，schemaVersion 5；对象引用 {class, in?, ident}、部件 {obj, part}，属性路径 @/子控件.属性、@.属性、@#Lua字段、@:状态；写法按技能 ue-gametest-authoring）。' +
    'look what=…：status 连接；props 属性树和推荐标识；widgets WBP 控件树；screen 此刻屏上控件（含列表条目），带 node 出它的引用；vars 字段和函数；api 接口库；actions 动作字段；docs 查写法（先查它，别读插件源码）；covers 带 changed（改过的文件）找覆盖它们的回归脚本——验证改动用它（不默认跑：run 前弹卡问用户，子对话等评审修完再问），不用 ue_lua 手搓；scenarios 场景；library 公共库（写前先查）；gmRecent 刚执行的 GM；history 最近结果。' +
    '写测试：look→写文件→validate（能机械改的错回 fix.edits，fix=true 直接改）；新场景先 edit op=scaffold 出三段骨架；改已有场景用 edit 按步骤 id 增删改（改完自动校验），不整份重写。' +
    'run：scenario（可带 params、from / to / through 步骤 id，停住后 resume；失败默认停住，改好文件后 resume 在现场重做这一步）、steps + name、批量 tag / scenarios，或 scenario + rows 按参数表多行跑，马上返回编号；job 等进度（最多 45 秒）；report 报告（截图、日志、坐标）；step 执行一步（只查状态用 ue_lua eval）；resolve 核对引用；inspect 看视口某点；stop 停。' +
    '预备段自动开游戏，不写 pie.start；aborted 就重跑（带 cancelled 的是人停的，先问用户）。编辑器没开时 look、report 读磁盘。跑场景文件通过的 report / job 算完成依据。',
  {
    action: {
      type: 'string',
      enum: ['look', 'validate', 'edit', 'run', 'step', 'resolve', 'inspect', 'job', 'report', 'stop'],
    },
    what: { type: 'string', enum: [...LOOK], description: 'look：看什么' },
    scenario: { type: 'string', description: '场景文件，相对场景根' },
    script: { type: 'object', description: 'validate：没存文件的脚本' },
    fix: {
      type: 'boolean',
      description: 'validate：把回包 fix 里能机械改的错直接改掉（文件写回 / 回 script），回改了什么',
    },
    steps: { type: 'array', items: { type: 'object' }, description: 'run：临时步骤' },
    params: { type: 'object', description: 'run：脚本参数' },
    from: { type: 'string', description: 'run：从这个步骤 id 开始' },
    to: { type: 'string', description: 'run：跑到这个步骤 id 前停（setup / steps = 段末）' },
    through: { type: 'string', description: 'run：执行完这个 id 就暂停' },
    resume: { type: 'boolean' },
    retry: { type: 'boolean', description: 'resume 停在失败上时：true（默认）按文件重做这一步，false 按失败收尾' },
    pauseOnFail: { type: 'boolean', description: 'run 场景：失败停住（默认 true）' },
    rerunOnFail: { type: 'number', description: 'run：失败后原样再跑几次 0–3（批量默认 1）' },
    expect: {
      type: 'string',
      enum: ['red', 'green'],
      description: '子任务 run（交主对话代跑）：red 改前应当失败、green 改后应当通过',
    },
    why: { type: 'string', description: '子任务 run（交主对话代跑）：这次跑为了证明什么' },
    tag: { type: 'string' },
    scenarios: { type: 'array', items: { type: 'string' } },
    rows: {
      type: 'array',
      items: { type: 'object' },
      description:
        'run 按表跑：和 scenario 一起给 [{label, params}]，每行一组参数，结果在 job 的 batch.items（带 row）',
    },
    refs: { type: 'array', items: { type: 'object' }, description: 'resolve：[{id?, ref}]' },
    checks: { type: 'array', items: { type: 'object' }, description: 'resolve：带 skipIf 的步' },
    ignoreSkipIf: { type: 'boolean' },
    seed: { type: 'number', description: 'run：随机种子，传报告里的 seed 重现同一次' },
    name: { type: 'string' },
    step: { type: 'object', description: 'step：{action, target?, …}' },
    edits: {
      type: 'array',
      items: { type: 'object' },
      description:
        'edit：[{op: insert|replace|set|remove|move|doc, id, after|before|section, step(s), fields}]；新场景第一条 {op: scaffold, goal, setup?, teardown?, covers?} 生成三段骨架（接公共库；covers 写这份脚本覆盖的代码路径通配）',
    },
    stepDelayMs: { type: 'number' },
    scope: { type: 'string', description: 'look vars：widget / class / subsystem / player / object / lua' },
    target: { type: 'object', description: 'look vars / props：{obj, part?}' },
    object: { description: 'look vars / props：对象引用' },
    class: { type: 'string' },
    part: { type: 'string', description: 'look props：只看这个部件' },
    module: { type: 'string', description: 'Lua require 路径' },
    which: { type: 'string', description: 'vars player：gi/ps/pc/pawn' },
    asset: { type: 'string', description: 'widgets：WBP 路径' },
    values: { type: 'boolean' },
    filter: { type: 'string' },
    query: { type: 'string', description: 'docs：词或节 id' },
    changed: {
      type: 'array',
      items: { type: 'string' },
      description: 'look covers：改过的文件（相对项目根或绝对路径），回覆盖它们的回归脚本',
    },
    src: { type: 'string', description: 'look api：builtin / cpp / lua' },
    readOnly: { type: 'boolean' },
    rescan: { type: 'boolean' },
    offset: { type: 'number' },
    limit: { type: 'number' },
    runId: { type: 'string' },
    waitMs: { type: 'number', description: 'job：等几毫秒' },
    last: { type: 'number' },
    node: { type: 'string', description: 'look screen：出这个控件的引用' },
    x: { type: 'number', description: 'inspect：视口坐标 0–1' },
    y: { type: 'number' },
  },
  ['action'],
  async (a, ctx) => {
    const op: Op = (name, args = {}, timeout = 60000) => runOp(ctx, name, args, timeout)
    switch (a.action) {
      case 'look':
        return look(op, a, ctx)
      case 'validate': {
        const r = await gtValidate(op, a, ctx)
        // Agent 常错统计（A7）：只记工具返回的错误码
        recordValidate(ctx.project.id, a, r as Record<string, unknown>)
        return out(r)
      }
      case 'run': {
        const r = await gtRun(op, a, ctx)
        recordRun(ctx.project.id, a, r as Record<string, unknown>)
        return out(r)
      }
      case 'step':
        return out(await op('gt.step', { step: a.step ?? {} }, 120000))
      case 'resolve':
        return out(
          await op('gt.resolve', {
            ...(a.scenario ? { scenario: a.scenario } : {}),
            ...(Array.isArray(a.refs) ? { refs: a.refs } : {}),
            ...(Array.isArray(a.checks) ? { checks: a.checks } : {}),
          }),
        )
      case 'inspect':
        return out(
          await op('gt.inspect', a.x !== undefined && a.y !== undefined ? { x: num(a.x, 0.5), y: num(a.y, 0.5) } : {}),
        )
      case 'job': {
        // 等的时候把进度实时报到对话里这次调用那一行（用户 2026-11-30：等 45 秒卡片上只有「没有输出」）；同一行不重复报，秒数每 5 秒更新一次
        let said = ''
        const job = await waitJob(() => op('gt.job', { steps: num(a.last, 20) }), {
          waitMs: num(a.waitMs, JOB_WAIT_DEFAULT_MS),
          onTick: (j, ms, stuck) => {
            if (!ctx.progress) return
            const line = jobProgress(j, Math.floor(ms / 5000) * 5000, stuck)
            if (line !== said) ctx.progress((said = line))
          },
        })
        recordVerdict(ctx.project.id, job as Record<string, unknown>)
        notePassOf(ctx.project.id, job as Record<string, unknown>)
        // 停在失败上：提示换成「改好这一步 resume 在现场重做」
        const fail = job.paused === true ? await pendingFailure(op) : undefined
        const shown = fail ? { ...job, pausedOnFail: fail.at, hint: pausedOnFailHint(fail.at, fail.message) } : job
        return withVerdict(out(compactRun(withBlockedHint(await withFailInfo(op, shown)))), gtVerdict(job))
      }
      case 'report': {
        const report = await op('gt.report', { runId: a.runId })
        recordVerdict(ctx.project.id, report as Record<string, unknown>)
        notePassOf(ctx.project.id, report as Record<string, unknown>)
        return withVerdict(out(compactRun(withBlockedHint(await withFailInfo(op, report)))), gtVerdict(report))
      }
      case 'edit':
        return out(await gtEdit(op, a, ctx))
      case 'stop':
        return out(await gtStop(op))
      case 'migrate':
        // v5 起不迁移（用户 2026-11-21）：旧调用给一句改用什么
        return out({
          error: 'migrate 已删除：旧格式不再支持，请按新写法重写（schemaVersion 5，路径写法见 validate 报的 path_old）',
        })
      default:
        // 0.55.0 并进 look 的旧 action：告诉改用什么，不悄悄吞掉
        if ((LOOK as readonly string[]).includes(str(a.action)))
          return out({ error: `action=${str(a.action)} 已并进 look：改用 action=look what=${str(a.action)}` })
        return out({ error: `不认识的 action：${str(a.action)}` })
    }
  },
  // 跑通过的场景算进完成依据（和 ue_compile 同一套）：只读的 action 不会被守卫挡，verified 只在有结论时给
  { effect: 'verify' },
)
