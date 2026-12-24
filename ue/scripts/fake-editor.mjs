// 单独一个进程的假编辑器：开着两个编辑器时要有两个真的进程号，和冒烟测试同一个进程就分不开（smoke-external.mjs 用）。
// 由父进程 fork：参数是 <项目目录> <2.28|2.29> [点了开始之后多少毫秒 PIE 才起来]；发 {get: ['状态名', …]} 过来，回这几份状态，断言里看真的做了什么
import { startFakeBridge } from './fake-bridge.mjs'
import { fakeExtOps } from './fake-ext-ops.mjs'

const [root, version, slowPie] = process.argv.slice(2)
const old = version === '2.28'
/** Live Coding：只记触发了几次，马上编完（2.28 不回序号） */
let builds = 0
const extraOps = {
  ...fakeExtOps(() => state),
  livecoding: () => (state.calls.push('livecoding'), old ? { started: true } : { started: true, serial: ++builds }),
  ...(!old && { 'livecoding.status': () => ({ serial: builds, phase: 'finished', result: 'success' }) }),
  // 大项目开 PIE 要一两分钟：先回「在启动」，世界过一会儿才出来
  ...(slowPie && {
    pie: (a) => {
      if (a.action === 'start') setTimeout(() => (state.map.pie = true), Number(slowPie))
      else if (a.action === 'stop') state.map.pie = false
      return { running: state.map.pie }
    },
  }),
}
const { state } = await startFakeBridge(root, { extraOps, ...(old ? { v228: true } : { bridge: '2.29.0' }) })
// 没在 PIE 里：开关 PIE、换地图、保存都从停着的样子测起
state.map.pie = false

/** Set 过不了进程间的 JSON */
const plain = (v) => (v instanceof Set ? [...v] : v)
process.on('message', ({ id, get }) =>
  process.send({
    id,
    state: Object.fromEntries(get.map((k) => [k, plain(k.split('.').reduce((o, x) => o[x], state))])),
  }),
)
process.on('disconnect', () => process.exit())
process.send('ready')
