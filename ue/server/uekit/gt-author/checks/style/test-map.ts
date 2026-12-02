import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pieOf, type GtScript } from '../../../../../shared/gt-script/index.ts'
import { LIBRARY_DIR } from '../../library.ts'
import { issue, type Issue } from '../types.ts'
import { isObj, type StyleRule } from './ctx.ts'

/**
 * 没关联测试地图（GameTest 2.18.0，用户 2026-12-02「一般是要关联测试地图的」）：GameTest 自动管游戏、脚本又没写 pie.map 时，
 * 跑的是编辑器当前开着的那张图，换个人、换个时候跑就是另一张图，预备段等不到要的东西一直卡着。
 * 公共库（common/）、临时脚本、参数 map 有默认值、项目运行配置（_settings.json 的 pie.map）给了地图的不报
 */
export const testMap: StyleRule = {
  name: 'test-map',
  async run({ env }) {
    const doc = env.doc as GtScript
    const self = env.self.replace(/\\/g, '/')
    if (!self || self.startsWith(`${LIBRARY_DIR}/`)) return []
    const pie = pieOf(doc)
    if (pie.mode !== 'auto' || pie.map) return []
    const param = isObj(doc.params) && isObj(doc.params.map) ? doc.params.map.default : undefined
    if (typeof param === 'string' && param) return []
    if (await projectMap(env.scenarioRoot)) return []
    const out: Issue[] = [
      issue(
        { step: {}, path: 'pie', inGuard: false },
        'style_no_test_map',
        '脚本没关联测试地图：跑的是编辑器当前开着的那张图，换张图预备段就等不到要的东西。顶层写 "pie": {"map": "/Game/…/测试地图"}（编辑页脚本设置里的「测试地图」），跑之前编辑器开的不是这张图 GameTest 会先停游戏、自动打开它',
        'warning',
      ),
    ]
    return out
  },
}

async function projectMap(root: string): Promise<boolean> {
  try {
    const cfg = JSON.parse(await readFile(path.join(root, '_settings.json'), 'utf8')) as unknown
    return isObj(cfg) && isObj(cfg.pie) && typeof cfg.pie.map === 'string' && !!cfg.pie.map
  } catch {
    return false
  }
}
