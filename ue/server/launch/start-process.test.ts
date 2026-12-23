// 编辑器、后台编辑器、Insights 起不来（没执行权限、要管理员权限、项目目录没了）时抛说得清的错，不变成未处理异常带崩面板；
// 后台编辑器起不来记进目标卡，再点一次能重试。
// 用法：node scripts/test.mjs ue server/launch/start-process.test.ts
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import { backgroundState, ensureBackground, launchEditor, stopBackground } from '../editor.ts'
import { captureId } from '../captures.ts'
import { openInInsights } from '../trace-query.ts'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { startProcess, whyNotStarted } from './start-process.ts'
import { stopAllForegroundWatches } from './fg-watch.ts'

const tmp = await mkdtemp(path.join(os.tmpdir(), 'ue-start-'))
setCtx({
  t: (zh: string, vars?: Record<string, string | number>) =>
    zh.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? '')),
  dataDir: path.join(tmp, 'data'),
  config: () => ({}),
  log: { info() {}, warn() {}, error() {} },
  pages: { push: () => 0 },
} as unknown as PluginServerContext)
after(async () => {
  stopAllForegroundWatches()
  await rm(tmp, { recursive: true, force: true })
})

// 假可执行文件是 shell 脚本，Windows 上起不了；Windows 的报错只测 whyNotStarted 的换算
const posix = { skip: process.platform === 'win32' ? '假可执行文件是 shell 脚本' : false }

/** 假引擎 + 假项目；exe 是 UnrealEditor / UnrealInsights 的内容 */
async function fixture(name: string, o: { exe?: string; mode?: number; root?: boolean } = {}) {
  const engine = path.join(tmp, name, 'engine')
  const bin = path.join(engine, 'Engine', 'Binaries', process.platform === 'darwin' ? 'Mac' : 'Linux')
  const files =
    process.platform === 'darwin'
      ? ['UnrealEditor', 'UnrealInsights'].map((n) => path.join(bin, `${n}.app`, 'Contents', 'MacOS', n))
      : ['UnrealEditor', 'UnrealInsights'].map((n) => path.join(bin, n))
  for (const f of files) {
    await mkdir(path.dirname(f), { recursive: true })
    await writeFile(f, o.exe ?? '#!/bin/sh\nexit 0\n')
    await chmod(f, o.mode ?? 0o755)
  }
  const root = path.join(tmp, name, 'Game')
  if (o.root !== false) await mkdir(root, { recursive: true })
  const p = { id: name, root, uproject: path.join(root, 'Game.uproject'), engine: { dir: engine } } as UeProject
  return { p, files, root }
}

test('Windows 的报错换成人话：要提权、被拦、目录没了各说各的', () => {
  const why = (code: string, cwd?: string) => whyNotStarted({ code, message: `spawn ${code}` }, cwd, 'win32')
  assert.match(why('EACCES'), /管理员/)
  assert.match(why('UNKNOWN'), /安全软件拦下/)
  assert.match(why('EPERM'), /安全软件拦下/)
  assert.match(why('ENOENT', path.join(tmp, 'gone')), /项目目录已经不在了/)
  assert.match(why('ENOENT', tmp), /文件不存在/)
  assert.equal(why('EWEIRD'), 'spawn EWEIRD')
})

test('起得来返回子进程，起不来抛带名字、原因和路径的错', posix, async () => {
  const child = await startProcess('小程序', process.execPath, ['-e', ''])
  assert.ok(child.pid)
  const { files } = await fixture('deny', { mode: 0o644 })
  await assert.rejects(
    startProcess('小程序', files[0], []),
    (e: Error) => /^小程序没起来：/.test(e.message) && /执行权限/.test(e.message) && e.message.includes(files[0]),
  )
})

test('后台编辑器起不来：马上报错、记进目标卡，修好后再点一次能起来', posix, async () => {
  // 假的后台编辑器：写一张自己的名片，然后等着被结束
  const card = `{"pid":'$$',"port":1,"kind":"background","token":"x","startedAt":"2026-01-01T00:00:00Z"}`
  const exe = `#!/bin/sh\nmkdir -p Saved/UELink/instances\nprintf '%s' '${card}' > Saved/UELink/instances/$$.json\nexec sleep 30\n`
  const { p, files } = await fixture('bg', { exe, mode: 0o644 })
  const begin = Date.now()
  await assert.rejects(ensureBackground(p), /后台编辑器没起来：.*执行权限/)
  assert.ok(Date.now() - begin < 5000, '不等 10 分钟的名片')
  const bad = backgroundState(p, [])
  assert.match(bad.error ?? '', /执行权限/)
  assert.equal(bad.starting, false)
  await chmod(files[0], 0o755)
  try {
    const got = await ensureBackground(p)
    assert.equal(got.kind, 'background')
    assert.equal(backgroundState(p, [got]).error, undefined)
  } finally {
    stopBackground(p.id)
  }
})

test('项目目录没了时启动编辑器报错，不带崩进程', posix, async () => {
  const { p } = await fixture('gone', { root: false })
  await assert.rejects(launchEditor(p), /编辑器没起来：项目目录已经不在了/)
})

test('Insights 起不来报错，不带崩进程', posix, async () => {
  const { p, root } = await fixture('insights', { mode: 0o644 })
  const trace = path.join(root, 'Saved', 'Profiling', 'a.utrace')
  await mkdir(path.dirname(trace), { recursive: true })
  await writeFile(trace, 'x')
  await assert.rejects(openInInsights(p, captureId(trace)), /Unreal Insights没起来：.*执行权限/)
})
