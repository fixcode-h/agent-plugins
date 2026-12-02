// GPT 生图插件的构建钩子（scripts/build.mjs 在通用步骤之后调用 extra(out)）：
// 把浏览器扩展 extension/ 原样放进包里，插件启动时再复制到数据目录、写配对文件（server/gpt-image/extension-files.ts）
import { cpSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function extra(out) {
  cpSync(path.join(HERE, 'extension'), path.join(out, 'extension'), { recursive: true })
}
