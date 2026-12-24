import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 单测用的假 P4 工作区：p4 命令是 doc-files/fake-p4.mjs（回的话照真的抄），排在 PATH 最前面；签出、登记的规则走面板真的那一份。
 * 在测试文件顶上调一次；假 p4 是 shell 脚本，Windows 上跳过（FAKE_P4 当 test 的选项）
 */
export const FAKE_P4 = { skip: process.platform === 'win32' ? '假 p4 是 shell 脚本' : false }

interface State {
  root: string
  down?: boolean
  depot: Record<string, string>
  opened: Record<string, { action: string; change: string; from?: string; to?: string }>
  calls: string[][]
}

export function fakeP4() {
  const base = mkdtempSync(path.join(tmpdir(), 'ue-fake-p4-'))
  process.on('exit', () => rmSync(base, { recursive: true, force: true }))
  const bin = path.join(base, 'bin')
  // 面板模块读这两个：数据目录不碰本机真的那份
  process.env.AGENT_PANEL_DATA = path.join(base, 'panel')
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  mkdirSync(bin, { recursive: true })
  copyFileSync(fileURLToPath(new URL('../doc-files/fake-p4.mjs', import.meta.url)), path.join(bin, 'fake.mjs'))
  writeFileSync(path.join(bin, 'p4'), `#!/bin/sh\nexec "${process.execPath}" "${bin}/fake.mjs" "$@"\n`, { mode: 0o755 })
  const file = path.join(bin, 'state.json')
  const state = () => JSON.parse(readFileSync(file, 'utf8')) as State
  const put = (s: State) => writeFileSync(file, JSON.stringify(s))
  return {
    /** 换一个新的工作区：root 下面都归它管 */
    use(root: string) {
      put({ root, depot: {}, opened: {}, calls: [] })
    },
    /** 库里有、没签出的文件：磁盘上是只读的 */
    submitted(f: string, content: string) {
      mkdirSync(path.dirname(f), { recursive: true })
      if (existsSync(f)) chmodSync(f, 0o644)
      writeFileSync(f, content)
      chmodSync(f, 0o444)
      const s = state()
      s.depot[f] = content
      put(s)
    },
    /** 一条命令最多带了多少个参数 */
    longest: () => Math.max(0, ...state().calls.map((a) => a.length)),
    /** 打开着的文件名 → 动作 */
    opened: () =>
      Object.fromEntries(Object.entries(state().opened).map(([f, o]) => [path.basename(f), o.action] as const)),
  }
}
