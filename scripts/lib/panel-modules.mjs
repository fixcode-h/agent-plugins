// ue 插件不照面板源码布局放文件，面板开放给它的模块靠手写声明 ue/server/panel-modules.d.ts。声明没人核对时，面板改了某个函数的
// 参数，插件照旧编译通过，到用户机器上才出错。这里把每个声明的值导出和面板真实的导出（.panel 里的源码）比一遍：
// 1. 真的那个能不能当成声明的那个用（可赋值：参数、返回值、类、常量都算）；
// 2. 声明里写着、插件可能会传的选项，面板的参数里还有没有（可选字段被删、改名时可赋值检查认不出来，传了会被悄悄忽略）；
// 3. 面板那边取到的类型不是 any（取不到类型时前两条会假通过）。
// 做法：按声明生成一份只给 tsc 看的 .tmp/panel-modules/check.ts，一行一个导出，报错的行号对回模块和导出名。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const DECL = 'ue/server/panel-modules.d.ts'
const OUT = '.tmp/panel-modules'

/** 声明文件里的模块和它们的值导出（函数、类、常量）：[{ module, names }]。漏认了会被生成文件里的 allNames 拦下 */
export function declaredModules(src) {
  const out = []
  for (const line of src.split('\n')) {
    const mod = /^declare module '@panel\/([^']+)'/.exec(line)?.[1]
    if (mod) out.push({ module: mod, names: [] })
    const name = /^ {2}export (?:async )?(?:function|const|let|class|enum) ([A-Za-z_$][\w$]*)/.exec(line)?.[1]
    if (name) out.at(-1)?.names.push(name)
  }
  return out
}

/** 面板源码里这个模块的文件（清单里的键不带扩展名） */
const panelFile = (root, mod) =>
  ['.ts', '.tsx'].map((ext) => `.panel/${mod}${ext}`).find((f) => existsSync(path.join(root, f)))

/** 生成给 tsc 看的源码和「行号 → 说的是哪个导出」 */
function generate(mods, root) {
  const lines = [
    `import { allNames, known, options, type Gone } from '../../scripts/sdk-compat/panel-modules/helpers.ts'`,
  ]
  const at = new Map()
  const add = (where, text) => {
    lines.push(text)
    at.set(lines.length, where)
  }
  mods.forEach(({ module, names }, i) => {
    add(module, `import * as D${i} from '@panel/${module}'`)
    add(module, `import * as R${i} from '../../${panelFile(root, module)}'`)
    add(module, `allNames<keyof typeof D${i}, ${names.map((n) => `'${n}'`).join(' | ') || 'never'}>('ok')`)
    for (const n of names) {
      const where = `${module} 的 ${n}`
      add(where, `known<typeof R${i}.${n}>('ok')`)
      add(where, `export const c${i}_${n}: typeof D${i}.${n} = R${i}.${n}`)
      add(where, `options<Gone<typeof D${i}.${n}, typeof R${i}.${n}>>('ok')`)
    }
  })
  return { source: lines.join('\n') + '\n', at }
}

/** 核对手写声明和面板真实导出，返回问题（每条写明模块、导出和 tsc 说的原因）；都对得上为空 */
export function panelModuleProblems(root) {
  const mods = declaredModules(readFileSync(path.join(root, DECL), 'utf8'))
  const missing = mods.filter((m) => !panelFile(root, m.module))
  const problems = missing.map((m) => `${m.module}：面板源码里没有这个模块了`)
  const { source, at } = generate(
    mods.filter((m) => !missing.includes(m)),
    root,
  )
  mkdirSync(path.join(root, OUT), { recursive: true })
  writeFileSync(path.join(root, OUT, 'check.ts'), source)
  const tsc = path.join(root, 'node_modules/typescript/bin/tsc')
  const r = spawnSync(
    process.execPath,
    [tsc, '--noEmit', '--pretty', 'false', '-p', 'scripts/sdk-compat/panel-modules'],
    { cwd: root, encoding: 'utf8' },
  )
  rmSync(path.join(root, OUT), { recursive: true, force: true })

  const found = new Map()
  let why
  for (const line of `${r.stdout}`.split(/\r?\n/)) {
    const [, file, row, message] = /^(?:(\S.*?)\((\d+),\d+\): )?error TS\d+: (.*)$/.exec(line) ?? []
    if (message) {
      const f = file?.replaceAll('\\', '/')
      // 面板自己的源码有没有类型错误由面板的检查管；别的都要报：没有文件名的是配置错，等于没核对
      if (f?.startsWith('.panel/')) {
        why = undefined
        continue
      }
      const where = f === `${OUT}/check.ts` ? at.get(Number(row)) : undefined
      const key = where ?? `核对没跑成（${f ?? 'tsc'}）`
      if (!found.has(key)) found.set(key, [])
      why = found.get(key)
      if (!why.includes(`  ${message}`)) why.push(`  ${message}`)
    } else if (why && line.trim()) why.push(`  ${line}`)
  }
  for (const [where, lines] of found) problems.push(`${where}：\n${lines.join('\n')}`)
  if (r.error || (r.status !== 0 && !r.stdout.includes('error TS')))
    problems.push(`核对没跑成：${r.error?.message ?? (r.stderr || `tsc 退出码 ${r.status}`)}`)
  return problems
}
