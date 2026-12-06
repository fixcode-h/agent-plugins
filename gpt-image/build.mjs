// GPT 生图插件的构建钩子（scripts/build.mjs 在通用步骤之后调用 extra(out)）：
// - 把浏览器扩展 extension/ 原样放进包里，插件启动时再复制到数据目录、写配对文件（server/gpt-image/extension-files.ts）；
// - 把面板外用的入口（server/standalone/main.ts）打成一个不依赖面板的单文件 host/gpt-image-mcp.mjs：
//   面板没开时它也要能跑，所以插件里用到的面板模块（mcp-endpoint、open、image……）直接从 .panel 的源码打进来，
//   而不是像插件本体那样运行时向面板要（server/gpt-image/host-files.ts 把它放到数据目录）。
import { cpSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PANEL = path.join(HERE, '..', '.panel')

/** 插件里没有的相对路径（照面板源码布局写的 ../image.ts 这类）接到 .panel 里同一位置的源码 */
const fromPanelSource = {
  name: 'panel-source',
  setup(b) {
    b.onResolve({ filter: /^\./ }, (a) => {
      if (a.namespace !== 'file') return undefined
      const abs = path.resolve(a.resolveDir, a.path)
      if (existsSync(abs)) return undefined
      const rel = path.relative(HERE, abs)
      if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined
      const p = path.join(PANEL, rel)
      if (!existsSync(p)) return { errors: [{ text: `插件和 .panel 里都没有 ${a.path}（先 npm run panel）` }] }
      return { path: p }
    })
  },
}

export async function extra(out) {
  cpSync(path.join(HERE, 'extension'), path.join(out, 'extension'), { recursive: true })
  await build({
    entryPoints: [path.join(HERE, 'server', 'standalone', 'main.ts')],
    outfile: path.join(out, 'host', 'gpt-image-mcp.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: [fromPanelSource],
    logLevel: 'warning',
  })
}
