// 面板外的 Agent 冒烟测试里另外勾的三组：GameTest、性能与内存、AssetForge（smoke-external.mjs 调）。
// 查：没勾时不列、勾上才列；跑测试先问、只弹一次、弹窗里看得到临时步骤带的命令；Python 写成一步也绕不过去；
// 录性能不为面板自己发的命令多弹；删抓取先问；导入演练不当真、按段改配置。一起用的 UEToVS、EmmyLua 接上再取消，配置还原
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const TOOLS = ['ue_capture', 'ue_forge', 'ue_gametest', 'ue_perf']
const CONFIG = 'umg/WBP_HUD.json'

/** 只在装了对应扩展的项目里才列 */
function installExtensions(root) {
  for (const name of ['GameTest', 'AssetForge']) {
    mkdirSync(path.join(root, 'Plugins', name), { recursive: true })
    const m = JSON.stringify({ VersionName: '2.21.0', Modules: [] })
    writeFileSync(path.join(root, 'Plugins', name, `${name}.uplugin`), m)
  }
  // P4 项目的文档根在项目外面（面板接入时建好的 ProjectDoc/docs）
  const file = path.join(root, '../ProjectDoc/docs/AssetForge', CONFIG)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, '{\n  "root": { "class": "CanvasPanel" },\n  "styles": {}\n}\n')
  return file
}

async function gametest(cli, ran) {
  const run = { action: 'run', scenario: 'regression/bag.json' }
  const no = await cli.call('ue_gametest', run, 'decline')
  assert.ok(no.isError && no.asked.length === 1 && /跑 GameTest 脚本：regression\/bag\.json/.test(no.asked[0]), no.text)
  assert.ok(!(await ran('gt.')).length, '没同意就不能跑')
  assert.equal((await cli.ok('ue_gametest', run)).asked.length, 1)
  // 等进度、停下来归「查」：不问，也不排在后面
  assert.match(await cli.quiet('ue_gametest', { action: 'job' }), /"succeeded":true/)
  await cli.ok('ue_gametest', run)
  await cli.quiet('ue_gametest', { action: 'stop' })
  assert.match(await cli.quiet('ue_gametest', { action: 'look', what: 'docs' }), /game-test|schemaVersion|脚本/)
  // 临时步骤带着命令：两行一起问，只弹一次，命令看得见
  const step = await cli.ok('ue_gametest', { action: 'step', step: { action: 'console', command: 'stat gpu' } })
  assert.equal(step.asked.length, 1, step.asked.join('\n---\n'))
  assert.match(step.asked[0], /stat gpu/)
  // 执行 Python 默认不许：写成一步也一样
  const steps = [{ action: 'group', steps: [{ action: 'console', command: 'py print(1)' }] }]
  const py = await cli.call('ue_gametest', { action: 'run', steps })
  assert.ok(py.isError && !py.asked.length && /不许/.test(py.text), py.text)
  assert.ok(!(await ran('gt.')).some((x) => x.includes('py print')))
}

async function perf(cli, ran) {
  const from = (await ran()).length
  await cli.quiet('ue_perf', { action: 'start', kind: 'csv', label: 'boss' })
  await cli.quiet('ue_perf', { action: 'mark', name: '开打' })
  const { capture } = JSON.parse(await cli.quiet('ue_perf', { action: 'stop' }))
  assert.deepEqual((await ran()).slice(from), ['CsvProfile Start', 'CsvEvent 开打', 'CsvProfile Stop'])
  assert.match(await cli.quiet('ue_capture', { action: 'summary', id: capture.id }), /boss|frame/i)
  const del = await cli.call('ue_capture', { action: 'delete', id: capture.id }, 'decline')
  assert.ok(del.isError && del.asked.length === 1 && /删除性能抓取/.test(del.asked[0]), del.text)
  assert.ok(existsSync(capture.file))
  assert.equal((await cli.ok('ue_capture', { action: 'delete', id: capture.id })).asked.length, 1)
  assert.ok(!existsSync(capture.file))
  // 步骤里 Agent 自己写的命令要问，录制自己发的不问：一次录完只弹一个窗口
  const rec = await cli.ok('ue_perf', {
    action: 'record',
    steps: [{ mark: 'a' }, { console: 'stat unit' }, { wait: 1 }],
  })
  assert.equal(rec.asked.length, 1, rec.asked.join('\n---\n'))
  assert.match(rec.asked[0], /stat unit/)
  assert.match(rec.text, /"ok":true/)
}

async function forge(cli, ran, file) {
  await cli.quiet('ue_forge', { action: 'import', config: CONFIG, dryRun: true })
  await cli.quiet('ue_forge', { action: 'import', config: CONFIG })
  await cli.quiet('ue_forge', { action: 'job' })
  assert.deepEqual(await ran('forge.'), [`forge.import dryRun ${CONFIG}`, `forge.import ${CONFIG}`])
  assert.match(await cli.quiet('ue_forge', { action: 'describe', config: CONFIG, section: 'root' }), /CanvasPanel/)
  const text = '"root": { "class": "Overlay" }'
  await cli.quiet('ue_forge', { action: 'describe', config: CONFIG, section: 'root', text })
  assert.match(readFileSync(file, 'utf8'), /Overlay/)
}

/** 一起用的独立工具（UEToVS、EmmyLua）：装过才能接，写进 Agent 配置的和它自己的安装器一样，取消就删掉 */
export async function companions({ api, home }) {
  const row = async (id) => (await api('GET', '/mounts/companions')).list.find((x) => x.id === id)
  assert.equal((await row('uetovs')).installed, false)
  assert.equal((await row('emmylua')).installed, false)
  mkdirSync(path.join(home, '.emmylua'), { recursive: true })
  writeFileSync(path.join(home, '.emmylua/mcp-plugin.json'), JSON.stringify({ v: 1, port: 9330 }))
  assert.equal((await row('emmylua')).installed, true)
  const config = path.join(home, '.codex/config.toml')
  const before = existsSync(config) ? readFileSync(config, 'utf8') : ''
  await api('POST', '/mounts/companions', { id: 'emmylua', cli: 'codex', on: true })
  assert.match(readFileSync(config, 'utf8'), /\[mcp_servers\.emmylua\]\nurl = "http:\/\/127\.0\.0\.1:9330\/mcp"/)
  assert.equal((await row('emmylua')).on.codex, true)
  await api('POST', '/mounts/companions', { id: 'emmylua', cli: 'codex', on: false })
  assert.equal(existsSync(config) ? readFileSync(config, 'utf8') : '', before)
}

/** open 开一个新会话：一个会话里的工具清单从头到尾不变，勾上以后要重开 */
export async function extensionTools({ open, ue, root, pick }) {
  const file = installExtensions(root)
  const listed = async (cli) => (await cli.names()).filter((n) => TOOLS.includes(n)).sort()
  const before = await open()
  assert.deepEqual(await listed(before), [], '没勾的不列')
  before.close()
  await pick({ 'tool:ue.gametest': true, 'tool:ue.perf': true, 'tool:ue.forge': true })
  const cli = await open()
  assert.deepEqual(await listed(cli), TOOLS)
  const ran = async (head = '') => (await ue.look('calls')).calls.filter((x) => x.startsWith(head))
  await gametest(cli, ran)
  await perf(cli, ran)
  await forge(cli, ran, file)
  cli.close()
  await pick({ 'tool:ue.gametest': false, 'tool:ue.perf': false, 'tool:ue.forge': false })
}
