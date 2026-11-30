// 把 UEKit 仓库里 GameTest 的文档和动作清单打包进 UE 插件：node ue/scripts/sync-gametest-docs.mjs [UEKit 检出目录]
// 不写目录时找 ../uekit、../UEKit（本仓库挂在面板 plugins/ 下时是 ../../uekit）。
// 为什么要打包：GameTest 的文档只在 UEKit 仓库，装进用户 UE 项目的只有源码，Agent 查不到写法就去翻 C++（2026-11-30 用户反馈）。
// 打包后 `ue_gametest look what=docs query=…` 按小节查，编辑器没开也能用；`look what=actions` 编辑器没开时也回这份清单。
// 动作清单是 UEKit 的 scripts/gt-actions.mjs 从 C++ 登记表生成的 docs/game-test-actions.json，这里只搬不改。
// 升 GameTest 版本后跑一次；产物 ue/server/uekit/gt-docs/bundle.gen.ts 不手改。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const guess = [process.argv[2], '../uekit', '../UEKit', '../../uekit', '../../UEKit']
  .filter(Boolean)
  .map((d) => path.resolve(REPO, d))
const uekit = guess.find((d) => existsSync(path.join(d, 'docs', 'game-test-actions.json')))
if (!uekit) throw new Error(`找不到 UEKit 检出（要有 docs/game-test-actions.json）：试过 ${guess.join('、')}`)

/** UEKit 的文档：短名（查询结果里的前缀）→ 文件；历史和迁移（game-test-history.md）不打包，免得 Agent 照旧写法写 */
const DOCS = {
  test: 'game-test.md',
  script: 'game-test-script.md',
  ref: 'game-test-ref.md',
  recipe: 'game-test-recipes.md',
}
/** 本仓库自己的说明（写测试的做法，技能里只放核心、细节在这里），和 UEKit 的文档一起按小节查 */
const LOCAL = { guide: path.join(REPO, 'ue', 'server', 'uekit', 'gt-docs', 'guide.md') }

/** 按 ## / ### 切小节（代码块里的 # 不算），id = 短名#标题里的编号或标题 */
function sections(short, text) {
  const out = []
  let cur
  let fence = false
  let h2 = ''
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^```/.test(line)) fence = !fence
    const m = !fence && line.match(/^(#{2,3})\s+(.+?)\s*$/)
    if (m) {
      if (m[1] === '##') h2 = m[2]
      const num = m[2].match(/^(\d+(?:\.\d+)*)[.\s]/)?.[1]
      cur = {
        id: `${short}#${num ?? m[2].replace(/（[^）]*）|`/g, '').trim()}`,
        title: m[1] === '###' && h2 ? `${h2} › ${m[2]}` : m[2],
        text: '',
      }
      out.push(cur)
      continue
    }
    if (!cur) cur = out[out.push({ id: `${short}#开头`, title: '开头', text: '' }) - 1]
    cur.text += `${line}\n`
  }
  return out.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text)
}

const actions = JSON.parse(readFileSync(path.join(uekit, 'docs', 'game-test-actions.json'), 'utf8'))
const bundle = {
  version: actions.version,
  common: actions.common,
  actions: actions.actions,
  sections: [
    ...Object.entries(DOCS).map(([short, file]) => [short, path.join(uekit, 'docs', file)]),
    ...Object.entries(LOCAL),
  ].flatMap(([short, file]) => sections(short, readFileSync(file, 'utf8'))),
}
const dest = path.join(REPO, 'ue', 'server', 'uekit', 'gt-docs', 'bundle.gen.ts')
writeFileSync(
  dest,
  `// 生成物：node ue/scripts/sync-gametest-docs.mjs（来源 UEKit 的 docs/game-test*.md、game-test-actions.json 和本目录的 guide.md），不手改\n` +
    `import type { GtDocsBundle } from './types.ts'\n\n` +
    `export const GT_DOCS: GtDocsBundle = ${JSON.stringify(bundle)}\n`,
)
console.log(
  `✓ GameTest ${bundle.version} 的文档 ${bundle.sections.length} 节、动作 ${bundle.actions.length} 个 → ${path.relative(REPO, dest)}`,
)
