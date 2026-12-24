// 单独一个进程的 UELink 2.28 假桥接：node fake-228.mjs <项目目录> <editor|background> [没保存的包…]
// 关后台编辑器要真的结束进程、等它退出，和冒烟测试同一个进程就没法测；前台、后台各一个 PID 也只有这样才分得开
import { startFakeBridge } from './fake-bridge.mjs'

const [root, kind, ...dirty] = process.argv.slice(2)
const bridge = await startFakeBridge(root, { kind, v228: true })
// 没在 PIE 里：PIE 正在跑时不肯还原，是另一条用例（smoke-safety.mjs）
bridge.state.map.pie = false
for (const p of dirty) bridge.state.bp.dirty.add(p)
process.send?.('ready')
