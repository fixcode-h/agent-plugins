import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { setRegistryDir, vsSituation } from '../vs-debug/instances.ts'
import { unlinkedEditorPid } from './bg-guard.ts'

/**
 * 查进程的开销（UE 页开着、编辑器和 VS 都没开时每 12 秒起一次 PowerShell）：用假的 tasklist / powershell.exe 数起了几次。
 * 假程序是 sh 脚本，只在 Linux / Mac 上跑；platform 改成 win32 让代码走 Windows 那条路
 */
const real = process.platform
const skip = real === 'win32' && '假的 tasklist 是 sh 脚本'
const dir = mkdtempSync(path.join(os.tmpdir(), 'ue-probe-'))
const bin = path.join(dir, 'bin')
const log = path.join(dir, 'log')
const PATH = process.env.PATH

const script = (name: string, body: string) => {
  writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`)
  chmodSync(path.join(bin, name), 0o755)
}

if (!skip) {
  mkdirSync(bin)
  mkdirSync(path.join(dir, 'vs'))
  setCtx({ dataDir: dir, dir, t: (s: string) => s, config: () => ({}) } as never)
  setRegistryDir(path.join(dir, 'vs'))
  Object.defineProperty(process, 'platform', { value: 'win32' })
  process.env.PATH = `${bin}:${PATH}`
  script('tasklist', `case "$*" in */v*) cat '${dir}/titles' ;; *) cat '${dir}/procs' ;; esac`)
  script('powershell.exe', `[ -f '${dir}/ps-fail' ] && exit 1\ncat '${dir}/cim'`)
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
}

after(() => {
  mock.timers.reset()
  Object.defineProperty(process, 'platform', { value: real })
  process.env.PATH = PATH
  setRegistryDir(undefined)
  rmSync(dir, { recursive: true, force: true })
})

const project = {
  id: 'p',
  root: 'C:\\G',
  uproject: 'C:\\G\\G.uproject',
  engine: { dir: 'C:\\UE', version: '5.4' },
} as UeProject
const SLN = 'C:/G/G.sln'

const row = (name: string, pid: number) => `"${name}","${pid}","Console","1","10,240 K"`
/** 系统里的进程；一直有一个不相干的，和真的 tasklist 一样不会是空的 */
const procs = (...rows: string[]) =>
  writeFileSync(path.join(dir, 'procs'), [row('svchost.exe', 4), ...rows].join('\r\n'))
/** PowerShell 查到的命令行：开着这个项目的编辑器 */
const editorCim = (pid: number) =>
  writeFileSync(
    path.join(dir, 'cim'),
    JSON.stringify({
      ProcessId: pid,
      Name: 'UnrealEditor.exe',
      ExecutablePath: 'C:\\UE\\Engine\\Binaries\\Win64\\UnrealEditor.exe',
      CommandLine: '"C:\\UE\\Engine\\Binaries\\Win64\\UnrealEditor.exe" "C:\\G\\G.uproject"',
    }),
  )

const calls = () => {
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  return {
    ps: lines.filter((l) => l.startsWith('powershell')).length,
    v: lines.filter((l) => l.includes('/v')).length,
    all: lines.length,
  }
}
/** 照概况的节奏（3 秒一拍）问一段时间，返回每一拍的结果 */
async function ticks<T>(seconds: number, ask: () => Promise<T>) {
  const out: T[] = []
  for (let s = 0; s < seconds; s += 3) {
    mock.timers.tick(3000)
    out.push(await ask())
  }
  return out
}
/** 一个真的在跑的进程：关掉它就是编辑器 / VS 退出 */
function live() {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' })
  child.on('error', () => undefined)
  const gone = new Promise((r) => child.on('exit', r))
  after(() => child.kill('SIGKILL'))
  return { pid: child.pid!, quit: () => (child.kill('SIGKILL'), gone) }
}

beforeEach(() => {
  if (skip) return
  writeFileSync(log, '')
  writeFileSync(path.join(dir, 'titles'), '')
  writeFileSync(path.join(dir, 'cim'), '')
  procs()
  // 离上一条用例够久，之前记的都过期
  mock.timers.tick(3_600_000)
})

const both = async () => [await unlinkedEditorPid(project), (await vsSituation(SLN, 500)).openWithoutControl] as const

test('编辑器和 VS 都没开：一分钟里不起 PowerShell、不查窗口标题，只隔一拍看一眼有没有进程', { skip }, async () => {
  for (const r of await ticks(60, both)) assert.deepEqual(r, [undefined, false])
  assert.deepEqual(calls(), { ps: 0, v: 0, all: 10 })
})

test('编辑器刚打开：两拍（6 秒）之内认出来；一直开着时不反复起 PowerShell；关掉后下一拍就没了', { skip }, async () => {
  await ticks(12, both)
  const ed = live()
  procs(row('UnrealEditor.exe', ed.pid))
  editorCim(ed.pid)
  assert.ok((await ticks(6, () => unlinkedEditorPid(project))).includes(ed.pid))
  assert.equal(calls().ps, 1)
  for (const pid of await ticks(300, () => unlinkedEditorPid(project))) assert.equal(pid, ed.pid)
  assert.ok(calls().ps <= 6, `五分钟里起了 ${calls().ps} 次 PowerShell`)

  // tasklist 的结果还是旧的（没到下一次探测），也认得出进程已经退出
  await ed.quit()
  const n = calls().ps
  assert.deepEqual(await ticks(3, () => unlinkedEditorPid(project)), [undefined])
  assert.equal(calls().ps, n)
})

test('又开了一个编辑器：进程变了马上重查，不等拉长的间隔', { skip }, async () => {
  const other = live()
  const mine = live()
  // 先开着的是别的项目
  procs(row('UnrealEditor.exe', other.pid))
  writeFileSync(path.join(dir, 'cim'), JSON.stringify({ ProcessId: other.pid, Name: 'UnrealEditor.exe' }))
  for (const pid of await ticks(120, () => unlinkedEditorPid(project))) assert.equal(pid, undefined)
  procs(row('UnrealEditor.exe', other.pid), row('UnrealEditor.exe', mine.pid))
  editorCim(mine.pid)
  assert.ok((await ticks(6, () => unlinkedEditorPid(project))).includes(mine.pid))
})

test('命令行版（-Cmd，后台编辑器和 commandlet）不算编辑器，不为它起 PowerShell', { skip }, async () => {
  procs(row('UnrealEditor-Cmd.exe', process.pid), row('UnrealEditor-Win64-DebugGame-Cmd.exe', process.pid))
  await ticks(30, () => unlinkedEditorPid(project))
  assert.equal(calls().ps, 0)
})

test('tasklist 用不了：不当成「没有编辑器」，照旧用 PowerShell 查', { skip }, async () => {
  writeFileSync(path.join(dir, 'procs'), '')
  editorCim(process.pid)
  assert.deepEqual(await ticks(3, () => unlinkedEditorPid(project)), [process.pid])
})

test(
  'PowerShell 没查成（机器忙，超时）：不当成「没有编辑器」，间隔不拉长，好了就认出来；认出来以后再查不成接着用上次的',
  { skip },
  async () => {
    const ed = live()
    const fail = path.join(dir, 'ps-fail')
    procs(row('UnrealEditor.exe', ed.pid))
    editorCim(ed.pid)
    writeFileSync(fail, '')
    await ticks(120, () => unlinkedEditorPid(project))
    rmSync(fail)
    // 没查成的按最短间隔（10 秒）重来
    assert.equal((await ticks(12, () => unlinkedEditorPid(project))).at(-1), ed.pid)
    writeFileSync(fail, '')
    for (const pid of await ticks(120, () => unlinkedEditorPid(project))) assert.equal(pid, ed.pid)
    rmSync(fail)
  },
)

test('点了启动或关闭（forgetProcs）：不等间隔，下一次问就重新看进程', { skip }, async () => {
  const { forgetProcs } = await import('./proc-probe.ts')
  assert.equal(await unlinkedEditorPid(project), undefined)
  procs(row('UnrealEditor.exe', process.pid))
  editorCim(process.pid)
  assert.equal(await unlinkedEditorPid(project), undefined, '5 秒内用刚才看到的')
  forgetProcs()
  assert.equal(await unlinkedEditorPid(project), process.pid)
})

test('VS：登记了调试控制的不查窗口标题；没登记的查，标题变了 15 秒左右认出来', { skip }, async () => {
  const vs = live()
  const title = (s: string) =>
    writeFileSync(
      path.join(dir, 'titles'),
      `"devenv.exe","${vs.pid}","Console","1","1 K","Running","me","0:00:01","${s}"`,
    )
  procs(row('devenv.exe', vs.pid))
  title('Tools - Microsoft Visual Studio')
  const file = path.join(dir, 'vs', `${vs.pid}.json`)
  writeFileSync(file, JSON.stringify({ pipe: 'x', token: 'x', pid: vs.pid, solution: 'C:/T/Tools.sln' }))
  for (const s of await ticks(30, () => vsSituation(SLN, 500))) assert.equal(s.others.length, 1)
  assert.equal(calls().v, 0)

  rmSync(file)
  for (const s of await ticks(60, () => vsSituation(SLN, 500))) assert.equal(s.openWithoutControl, false)
  assert.ok(calls().v <= 6, `一分钟里查了 ${calls().v} 次窗口标题`)
  title('G - Microsoft Visual Studio')
  assert.equal((await ticks(18, () => vsSituation(SLN, 500))).at(-1)?.openWithoutControl, true)
})
