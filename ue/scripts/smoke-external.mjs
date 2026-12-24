// 冒烟测试：面板外的 Agent 用 ue_* 工具（面板 ADR 0114），整条路都是真的——真面板、真的转接程序 mount/bridge.mjs，
// 本脚本当 CLI；只有 UE 是假的（fake-editor.mjs）。UELink 2.28（用户现在装的）和 2.29 各跑一遍，分别当 Claude Code 和 Codex。
// 查：列出哪些工具；读的不问；要问的只弹一次、弹窗里看得到命令、拒绝和弹不出来都没执行、各说各的下一步；
// 演练不弹也不真做；改完提醒没撤回的；读表格、改格子；保存前从假 P4 签出；换地图、开关 PIE；PIE 起得慢先回编号、再拿得到结果；
// 开着两个编辑器让选；没接入的目录说清楚；改了权限行马上生效；另外勾的 GameTest、性能、AssetForge（smoke-external-ext.mjs）。
// 用法：npm run build -- ue && node ue/scripts/smoke-external.mjs
//       加 --src   直接跑源码，不用先构建
// 面板源码用 .panel（npm run panel）；主目录、数据目录都是临时的，不碰真的 ~/.claude、~/.codex
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { companions, extensionTools } from './smoke-external-ext.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '..', '..')
const PANEL = path.join(ROOT, '.panel')
const fromPanel = (rel) => import(pathToFileURL(path.join(PANEL, rel)).href)
const { startServer } = await fromPanel('scripts/e2e/spawn-server.mjs')
const { openOutsideCli } = await fromPanel('scripts/e2e/outside-cli.mjs')

const tmp = mkdtempSync(path.join(tmpdir(), 'ue-external-'))
const home = path.join(tmp, 'home')
const data = path.join(tmp, 'data')
mkdirSync(home, { recursive: true })
mkdirSync(data, { recursive: true })
/** 收尾：后起的先停 */
const stops = []
/** 一次调用等多久就先回编号（真的是 45 秒）：缩短了才测得起，又要比忙的时候一次普通调用长 */
const CAP_MS = 15_000

/** 假 P4：命令和回的话是单测用的那一份（server/doc-files/fake-p4.mjs），排在面板的 PATH 最前面 */
const p4Dir = path.join(tmp, 'p4')
mkdirSync(p4Dir)
copyFileSync(path.join(ROOT, 'ue/server/doc-files/fake-p4.mjs'), path.join(p4Dir, 'fake.mjs'))
writeFileSync(path.join(p4Dir, 'p4'), `#!/bin/sh\nexec "${process.execPath}" "${p4Dir}/fake.mjs" "$@"\n`, {
  mode: 0o755,
})
const p4State = path.join(p4Dir, 'state.json')
/** 换成 root 这个工作区；submitted 是已经在库里、没签出（只读）的文件 */
function p4Workspace(root, submitted) {
  writeFileSync(path.join(root, '.p4config'), 'P4CLIENT=test\n')
  for (const f of submitted) {
    writeFileSync(f, 'rev 1')
    chmodSync(f, 0o444)
  }
  const depot = Object.fromEntries(submitted.map((f) => [f, 'rev 1']))
  writeFileSync(p4State, JSON.stringify({ root, depot, opened: {}, calls: [] }))
}
/** 现在打开着的文件：相对项目的路径 → 动作 */
const p4Opened = (root) =>
  Object.fromEntries(
    Object.entries(JSON.parse(readFileSync(p4State, 'utf8')).opened).map(([f, o]) => [
      path.relative(root, f),
      o.action,
    ]),
  )

/** 直接跑源码的插件目录：服务端入口换成一个接上解析钩子再加载源码的文件，别的照原样链过去 */
function sourcePlugin() {
  const dir = path.join(tmp, 'ue-src')
  mkdirSync(path.join(dir, 'server'), { recursive: true })
  for (const d of ['bridge', 'skills', 'locales']) symlinkSync(path.join(ROOT, 'ue', d), path.join(dir, d), 'junction')
  const { web: _w, css: _c, ...m } = JSON.parse(readFileSync(path.join(ROOT, 'ue/plugin.json'), 'utf8'))
  writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ ...m, server: 'server/index.mjs' }))
  const url = (p) => JSON.stringify(pathToFileURL(path.join(ROOT, p)).href)
  writeFileSync(
    path.join(dir, 'server/index.mjs'),
    `import { register } from 'node:module'
register(${url('scripts/lib/panel-hooks.mjs')}, { data: ${JSON.stringify({ plugin: path.join(ROOT, 'ue'), panel: PANEL })} })
export default (await import(${url('ue/server/index.ts')})).default
`,
  )
  return dir
}

const pluginDir = process.argv.includes('--src') ? sourcePlugin() : path.join(ROOT, 'dist', 'ue')
if (!existsSync(path.join(pluginDir, 'plugin.json')))
  throw new Error(`没有构建好的插件（${pluginDir}）：先跑 npm run build -- ue，或加 --src 直接跑源码`)

const panel = await startServer({
  root: PANEL,
  shardName: 'ue-external',
  env: {
    AGENT_PANEL_DATA: data,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: '',
    CODEX_HOME: '',
    LANG: 'zh_CN.UTF-8',
    AGENT_PANEL_NO_RESTART: '1',
    AGENT_PANEL_OUTSIDE_CAP_MS: String(CAP_MS),
    PATH: `${p4Dir}${path.delimiter}${process.env.PATH}`,
    // 面板启动时会查新版本、查 CLI 版本：测试不连外网，都指到连不上的本机端口和假 npm
    AGENT_PANEL_RELEASES_URL: 'http://127.0.0.1:9/releases',
    AGENT_PANEL_NPM: path.join(PANEL, 'scripts/fake-cli/fake-npm.mjs'),
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost',
  },
})
const panelGone = new Promise((r) => panel.child.once('exit', r))
// 等它真的退了再删目录：退出时还在写数据，先删的话会又冒出来
stops.push(() => (panel.stop(), panelGone))

async function api(method, url, body, headers = {}) {
  const r = await fetch(panel.baseUrl + url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  })
  const said = await r.text()
  assert.ok(r.ok, `${method} ${url} → ${r.status} ${said}`)
  return JSON.parse(said)
}
/** 「外面能做什么」只收面板页面发来的 */
const setPerm = (id, level) =>
  api(
    'PUT',
    '/mounts/perms',
    { id, level },
    { origin: `http://127.0.0.1:${panel.port}`, 'sec-fetch-site': 'same-origin' },
  )

/** 起一个假编辑器；look 看它里面的状态 */
async function editor(root, version, ...more) {
  const child = fork(path.join(here, 'fake-editor.mjs'), [root, version, ...more.map(String)], { stdio: 'inherit' })
  child.on('error', (e) => console.error('假编辑器出错', e))
  await new Promise((resolve, reject) => {
    child.once('message', resolve)
    child.once('exit', (code) => reject(new Error(`假编辑器没起来（退出码 ${code}）`)))
  })
  const gone = new Promise((r) => child.once('exit', r))
  const stop = () => (child.kill('SIGKILL'), gone)
  stops.push(stop)
  let n = 0
  const look = (...get) => {
    const id = ++n
    return new Promise((resolve) => {
      const on = (m) => {
        if (m.id !== id) return
        child.off('message', on)
        resolve(m.state)
      }
      child.on('message', on)
      child.send({ id, get })
    })
  }
  return { pid: child.pid, look, stop }
}

/** 当一回 CLI（面板的 scripts/e2e/outside-cli.mjs：照挂载写进配置的命令拉起转接程序），再加两个省事的写法 */
async function openCli(cli, cwd) {
  const me = await openOutsideCli(cli, { dataDir: data, homeDir: home, cwd, onExit: (stop) => stops.push(stop) })
  const ok = async (name, a) => {
    const r = await me.call(name, a)
    assert.ok(!r.isError, `${name} ${JSON.stringify(a)}：${r.text}`)
    return r
  }
  /** 不该弹窗的 */
  const quiet = async (name, a) => {
    const r = await ok(name, a)
    assert.deepEqual(r.asked, [], `${name} ${JSON.stringify(a)} 不该问`)
    return r.text
  }
  return { ...me, ok, quiet }
}

const UE_TOOLS = 'status log screenshot find get set lua call console gm asset blueprint compile save undo editor'
  .split(' ')
  .map((x) => `ue_${x}`)
  .sort()
const HERO = '/Game/Maps/UEDPIE_0_Town.Town:PersistentLevel.BP_Hero_C_1'
const BP = '/Game/BP_Hero'
const ITEMS = '/Game/DT_Items.DT_Items'

/** 看得到什么、读的不问、改完能撤回 */
async function readAndUndo(cli, ue, old) {
  assert.deepEqual((await cli.names()).filter((n) => n.startsWith('ue_')).sort(), UE_TOOLS)
  assert.match(cli.hint, /ue_status/)
  const status = await cli.quiet('ue_status', {})
  assert.match(status, new RegExp(`${ue.pid}`))
  // 能升级的提醒放在这里，不占开头那两百多字
  if (old) assert.match(status, /UE 桥接是 2\.27\.0/)
  assert.doesNotMatch(cli.hint, /桥接/)
  assert.match(await cli.quiet('ue_log', {}), /fake bridge up/)
  assert.match(await cli.quiet('ue_find', { kind: 'actor', prefix: 'bp_he' }), /BP_Hero_C_1/)
  assert.match(await cli.quiet('ue_get', { path: HERO, prop: 'Health' }), /80/)
  await cli.quiet('ue_screenshot', {})
  // 2.28 不认单个属性的演练，发过去会真改：拦下来说明白
  if (old) {
    const dry = await cli.call('ue_set', { path: HERO, prop: 'Health', value: 1, dryRun: true })
    assert.ok(dry.isError && /2\.29/.test(dry.text), dry.text)
  }
  assert.equal((await ue.look('hero')).hero.Health, 80)
  assert.match(await cli.quiet('ue_set', { path: HERO, prop: 'Health', value: 10 }), /1 处运行时改动没撤回/)
  assert.equal((await ue.look('hero')).hero.Health, 10)
  const mine = JSON.parse(await cli.quiet('ue_undo', {}))
  await cli.quiet('ue_undo', { id: mine[0].id })
  assert.equal((await ue.look('hero')).hero.Health, 80)
}

/** 要问的：只弹一次、看得到要跑什么；没同意就没执行，三种没同意说的话不一样 */
async function asking(cli, ue) {
  const ran = async () => (await ue.look('calls')).calls
  const no = await cli.call('ue_console', { command: 'stat unit' }, 'decline')
  assert.ok(no.isError && /用户没有同意/.test(no.text), no.text)
  const cannot = await cli.call('ue_console', { command: 'stat unit' }, 'cancel')
  assert.ok(cannot.isError && /弹不出确认窗口/.test(cannot.text), cannot.text)
  assert.ok(!(await ran()).includes('stat unit'))
  const yes = await cli.ok('ue_console', { command: 'stat unit' })
  assert.equal(yes.asked.length, 1, yes.asked.join('\n---\n'))
  assert.match(yes.asked[0], /执行控制台命令：stat unit/)
  assert.ok((await ran()).includes('stat unit'))
  // 收不回的命令有自己的一张确认：开头的窗口里已经写着这条命令，不再弹第二次
  const quit = await cli.ok('ue_console', { command: 'open Arena' })
  assert.equal(quit.asked.length, 1, quit.asked.join('\n---\n'))
  // 执行 Lua、跑 GM：以前在面板外一律报「不在对话里」
  const lua = await cli.ok('ue_lua', { code: 'return 1' })
  assert.equal(lua.asked.length, 1, lua.asked.join('\n---\n'))
  assert.match(lua.asked[0], /return 1/)
  const noLua = await cli.call('ue_lua', { code: 'return 3' }, 'cancel')
  assert.ok(noLua.isError && /弹不出确认窗口/.test(noLua.text), noLua.text)
  const gm = await cli.ok('ue_gm', { action: 'run', name: 'God' })
  assert.equal(gm.asked.length, 1, gm.asked.join('\n---\n'))
  // 清空日志：以前不问就清
  const clear = await cli.call('ue_log', { action: 'clear' }, 'decline')
  assert.ok(clear.isError && clear.asked.length === 1)
  assert.ok((await ue.look('lines')).lines.length > 1)
  // 执行 Python 默认不许：清单里没有，硬调也不行，也不弹窗
  const py = await cli.call('ue_python', { code: 'print(1)' })
  assert.ok(py.isError && !py.asked.length, py.text)
  const viaCmd = await cli.call('ue_console', { command: 'py print(1)' })
  assert.ok(viaCmd.isError && !viaCmd.asked.length && /不许/.test(viaCmd.text), viaCmd.text)
  assert.ok(!(await ran()).some((c) => c.startsWith('py')))
}

/** 设成直接做以后不弹了；收不回的命令照样单独问；改成不许马上不能用 */
async function levels(cli) {
  await setPerm('ue.exec', 'allow')
  await cli.quiet('ue_console', { command: 'stat fps' })
  await cli.quiet('ue_lua', { code: 'return 2' })
  assert.equal((await cli.ok('ue_console', { command: 'open Arena' })).asked.length, 1)
  await setPerm('ue.exec', 'deny')
  const no = await cli.call('ue_console', { command: 'stat fps' })
  assert.ok(no.isError && !no.asked.length && /不许/.test(no.text), no.text)
  await setPerm('ue.exec', null)
}

/** 资源、蓝图、保存；换地图、开关 PIE */
async function assets(cli, ue, root) {
  assert.match(await cli.quiet('ue_blueprint', { action: 'outline', path: BP }), /MaxHP/)
  const ops = [{ op: 'add_variable', name: 'Extra', type: 'float' }]
  await cli.quiet('ue_blueprint', { action: 'edit', path: BP, ops, dryRun: true })
  assert.deepEqual((await ue.look('bp.dirty'))['bp.dirty'], [])
  await cli.quiet('ue_blueprint', { action: 'edit', path: BP, ops })
  await cli.quiet('ue_compile', { path: BP })
  assert.match(await cli.quiet('ue_asset', { action: 'rows', path: ITEMS, filter: '铁剑' }), /"Price":120/)
  assert.match(await cli.quiet('ue_asset', { action: 'row', path: ITEMS, row: 'Sword' }), /120/)
  await cli.quiet('ue_asset', { action: 'set', path: ITEMS, row: 'Sword', column: 'Price', value: 150 })
  assert.match(await cli.quiet('ue_asset', { action: 'row', path: ITEMS, row: 'Sword' }), /150/)
  // 库里有的先签出（没签出的是只读，存不进去）、新的登记成 add
  assert.deepEqual(p4Opened(root), {})
  const saved = await cli.quiet('ue_save', {})
  assert.deepEqual(p4Opened(root), { 'Content/BP_Hero.uasset': 'edit', 'Content/DT_Items.uasset': 'add' })
  assert.match(saved, /BP_Hero/, '外面没有面板替它记改了哪些文件，要写进返回')
  assert.match(readFileSync(path.join(root, 'Content/BP_Hero.uasset'), 'utf8'), /^saved/)
  // 前面改的那处已经撤回了：不能还说没撤回，照着做会把试验值又改回去
  assert.doesNotMatch(saved, /没撤回/)
  // 删除：演练不问也不删，真删先问
  await cli.quiet('ue_asset', { action: 'delete', path: '/Game/Old', dryRun: true })
  const del = await cli.call('ue_asset', { action: 'delete', path: '/Game/Old' }, 'decline')
  assert.ok(del.isError && del.asked.length === 1 && /\/Game\/Old/.test(del.asked[0]), del.text)
  assert.deepEqual((await ue.look('bp.deleted'))['bp.deleted'], [])
  const map = async () => (await ue.look('map')).map
  await cli.quiet('ue_editor', { action: 'open_map', map: '/Game/Maps/Arena' })
  assert.equal((await map()).package, '/Game/Maps/Arena')
  await cli.quiet('ue_editor', { action: 'pie_start' })
  assert.equal((await map()).pie, true)
  assert.match(await cli.quiet('ue_editor', { action: 'pie_status' }), /running|pie/i)
  await cli.quiet('ue_editor', { action: 'pie_stop' })
  assert.equal((await map()).pie, false)
}

/** 别的会话改的不能撤；项目规则不用 Live Coding 的拦下，说用户同意了也要真的问过 */
async function guarded(cli, name, ue, root) {
  await cli.quiet('ue_set', { path: HERO, prop: 'Health', value: 50 })
  const [mine] = JSON.parse(await cli.quiet('ue_undo', {}))
    .filter((x) => x.undo && x.op === 'set')
    .reverse()
  const other = await openCli(name, root)
  assert.deepEqual(JSON.parse(await other.quiet('ue_undo', {})), [])
  const no = await other.call('ue_undo', { id: mine.id })
  assert.ok(no.isError && /不是这次会话做的/.test(no.text), no.text)
  other.close()
  await cli.quiet('ue_undo', { id: mine.id })
  assert.equal((await ue.look('hero')).hero.Health, 80)

  const built = async () => (await ue.look('calls')).calls.filter((x) => x === 'livecoding').length
  writeFileSync(path.join(root, 'AGENTS.md'), '# 约定\n- 改 C++ 后不要用 Live Coding，关编辑器编译\n')
  const ban = await cli.call('ue_editor', { action: 'livecoding' })
  assert.ok(ban.isError && !ban.asked.length && /项目规则不用 Live Coding/.test(ban.text), ban.text)
  const force = await cli.call('ue_editor', { action: 'livecoding', force: true }, 'decline')
  assert.ok(force.isError && force.asked.length === 1, force.text)
  assert.equal(await built(), 0)
  rmSync(path.join(root, 'AGENTS.md'))
  await cli.quiet('ue_editor', { action: 'livecoding' })
  assert.equal(await built(), 1)
}

/**
 * 改过的代码有 GameTest 回归脚本时，手写 Lua 验证要提醒一次：面板外没有改文件的钩子，按版本管理里现在的改动算。
 * 用真的 git；提醒要跟在结果后面，不能拦下这次调用
 */
async function luaCovered(cli, root) {
  const put = (rel, text) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  put('Plugins/GameTest/GameTest.uplugin', JSON.stringify({ VersionName: '1.0.0', Modules: [] }))
  // P4 项目的文档根在项目外面（面板接入时建好的 ProjectDoc/docs）
  put(
    '../ProjectDoc/docs/GameTest/regression/碰杯.json',
    JSON.stringify({ covers: ['Content/Script/Clink/**'], steps: [] }),
  )
  put('Content/Script/Clink/Clink.lua', '-- v1\n')
  // 继承来的 GIT_DIR 会让下面几条落到别的仓库上
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  const git = (...a) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, env, stdio: 'pipe' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'init')
  put('Content/Script/Clink/Clink.lua', '-- v2\n')
  const run = async (code) => (await cli.ok('ue_lua', { code })).text
  assert.doesNotMatch(await run('return Clink:GetState()'), /回归脚本/, '只看一个值的不提醒')
  assert.match(await run('Clink:Start(1)'), /回归脚本覆盖：regression\/碰杯\.json/)
  assert.doesNotMatch(await run('Clink:Start(2)'), /回归脚本/, '一个会话说一次')
}

/** 超过封顶的：先回编号；等的时候状态照样查得了（不排在它后面）；接着等拿到的就是原来那个结果 */
async function slowPie(cli, root, version) {
  const ue = await editor(root, version, CAP_MS + 6000)
  const me = await openCli(cli, root)
  const from = Date.now()
  let first = ''
  const starting = me.quiet('ue_editor', { action: 'pie_start' }).then((x) => (first = x))
  assert.match(await me.quiet('ue_editor', { action: 'pie_status' }), /"running":false/)
  assert.equal(first, '', '查状态不能排在开 PIE 后面')
  await starting
  const took = Date.now() - from
  const id = /\bx_\w+/.exec(first)?.[0]
  assert.ok(id && took >= CAP_MS, `${took} 毫秒就回了：${first}`)
  assert.match(await me.quiet('panel_job', { id }), /"ready":true/)
  me.close()
  await ue.stop()
}

/** 开着两个编辑器：不悄悄挑一个 */
async function twoEditors(cli, one, root, version) {
  const two = await editor(root, version)
  const err = await cli.call('ue_get', { path: HERO, prop: 'Health' })
  assert.ok(err.isError && /开着 2 个编辑器/.test(err.text), err.text)
  for (const e of [one, two]) assert.ok(err.text.includes(String(e.pid)), err.text)
  const pie = await cli.call('ue_editor', { action: 'pie_start' })
  assert.ok(pie.isError && /开着 2 个编辑器/.test(pie.text), pie.text)
  await cli.quiet('ue_set', { path: HERO, prop: 'Health', value: 33, target: { instance: two.pid } })
  const health = await Promise.all([one, two].map(async (e) => (await e.look('hero')).hero.Health))
  assert.deepEqual(health, [80, 33])
  await two.stop()
}

async function runVersion(version, cli) {
  // 各放各的上级目录：项目外面的文档目录（ProjectDoc）不能共用
  const root = path.join(tmp, version, `Game${version.replace('.', '')}`)
  mkdirSync(path.join(root, 'Content'), { recursive: true })
  mkdirSync(path.join(root, 'Saved', 'Logs'), { recursive: true })
  mkdirSync(path.join(root, 'Plugins', 'UELink'), { recursive: true })
  // 项目里的插件文件写成比包里带的旧：看升级提醒出在哪
  const installed = version === '2.28' ? '2.27.0' : '2.29.0'
  writeFileSync(path.join(root, 'Plugins/UELink/UELink.uplugin'), JSON.stringify({ VersionName: installed }))
  const name = path.basename(root)
  writeFileSync(path.join(root, `${name}.uproject`), JSON.stringify({ EngineAssociation: '5.4' }))
  p4Workspace(root, [path.join(root, 'Content/BP_Hero.uasset')])
  // 还没接入：说清楚下一步，不能只是「没有工具」
  await api('POST', '/mounts/mount', { cli })
  const early = await openCli(cli, root)
  const not = await early.call('ue_status', {})
  assert.ok(not.isError && /还没接入/.test(not.text), not.text)
  early.close()

  const [flow] = await api('GET', '/workflows')
  const { id } = await api('POST', '/projects', { name, path: root, workflowId: flow.id })
  await api('POST', '/plugins/ue/api/projects', { id, name, path: root, mode: 'none' })
  // 子目录里开的会话认的也是这个项目
  const ue = await editor(root, version)
  const me = await openCli(cli, path.join(root, 'Content'))
  const step = async (what, fn) => {
    await fn()
    console.log(`  ${version} ${cli} 通过：${what}`)
  }
  await step('列工具、读、改、撤回', () => readAndUndo(me, ue, version === '2.28'))
  await step('先问用户', () => asking(me, ue))
  await step('改权限行', () => levels(me))
  await step('资源、蓝图、P4 签出保存、换地图、PIE', () => assets(me, ue, root))
  await step('别人的改动、Live Coding 禁令', () => guarded(me, cli, ue, root))
  if (version === '2.29') await step('有回归脚本时提醒', () => luaCovered(me, root))
  const pick = (set) => api('PUT', '/mounts/picks', { cli, set })
  const open = () => openCli(cli, root)
  await step('GameTest、性能、AssetForge', () => extensionTools({ open, ue, root, pick }))
  await step('两个编辑器', () => twoEditors(me, ue, root, version))
  me.close()
  await ue.stop()
  await step('PIE 起得慢，先回编号', () => slowPie(cli, root, version))
}

try {
  const { token } = await api('POST', '/plugins/install/dir', { dir: pluginDir })
  await api('POST', '/plugins/install/confirm', { token })
  await runVersion('2.28', 'claude')
  await runVersion('2.29', 'codex')
  await companions({ api, home })
  console.log('  一起用的工具通过：装没装、接上、取消')
  console.log('面板外的 Agent 冒烟测试通过（UELink 2.28、2.29）')
} finally {
  for (const stop of stops.reverse()) await stop()
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
process.exit(0)
