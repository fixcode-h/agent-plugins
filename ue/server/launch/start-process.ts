import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { c, t } from '../util.ts'

/**
 * 起一个「起来以后面板不接管输出」的程序（编辑器、后台编辑器、Unreal Insights）：等它真的起来了再返回，起不来抛说得清的错。
 *
 * 为什么不直接 spawn：起不来时 Node 有两种报法——多数经 'error' 事件晚一拍才来（没权限、要提权、目录不存在），
 * 少数当场抛（被安全软件拦下、文件坏了）。没人接 'error' 就成了未处理异常，整个面板跟着退出，
 * 正在跑的对话全断（2026-12-23）。这里两种都接住，换成「原因 + 怎么办」。
 * 要接输出、登记进程的（编译）走面板的 spawnTracked，不用这个
 */
export async function startProcess(
  /** 给用户看的名字，写在报错开头 */
  what: string,
  file: string,
  args: string[],
  opts: SpawnOptions = {},
): Promise<ChildProcess> {
  let child: ChildProcess
  try {
    child = await new Promise<ChildProcess>((resolve, reject) => {
      const p = spawn(file, args, { stdio: 'ignore', ...opts })
      p.once('spawn', () => resolve(p))
      p.once('error', reject)
    })
  } catch (e) {
    throw new Error(
      t('{what}没起来：{why}（{f}）', { what, why: whyNotStarted(e as NodeJS.ErrnoException, opts.cwd), f: file }),
    )
  }
  // 起来以后还可能再报错（例如结束它时系统不让）：没人等这个结果，记日志就行，不能变成未处理异常
  child.on('error', (e) => c().log?.warn('UE：外部进程报错', { file, pid: child.pid, error: e.message }))
  // detached 的跟面板没关系了：不拖着面板进程退不出去
  if (opts.detached) child.unref()
  return child
}

/**
 * 系统的报错换成人话。Windows 上 libuv 把「需要提升权限」（740）报成 EACCES、「拒绝访问」（5）报成 EPERM，
 * 杀毒软件拦下（225）、文件坏了没有对应的码，是 UNKNOWN；工作目录不在和文件不在都是 ENOENT，要自己分
 */
export function whyNotStarted(
  e: Pick<NodeJS.ErrnoException, 'code' | 'message'>,
  cwd?: SpawnOptions['cwd'],
  platform: string = process.platform,
): string {
  const win = platform === 'win32'
  if (e.code === 'ENOENT') {
    const dir = cwd ? String(cwd) : ''
    if (dir && !existsSync(dir)) return t('项目目录已经不在了：{dir}，移动过的话在 UE 页重新接入', { dir })
    return t('文件不存在，可能刚被删掉或移走，确认引擎目录')
  }
  if (e.code === 'EACCES')
    return win
      ? t(
          '它要用管理员权限运行，面板没有这个权限：在这个 exe 的「属性 → 兼容性」里去掉「以管理员身份运行此程序」，或者自己打开它',
        )
      : t('这个文件没有执行权限：用 chmod +x 加上再试')
  if (win && (e.code === 'EPERM' || e.code === 'UNKNOWN'))
    return t('被系统或安全软件拦下了（{msg}）：到杀毒软件的拦截记录里放行它，还不行就自己双击打开看看报什么', {
      msg: e.message,
    })
  if (e.code === 'EMFILE' || e.code === 'ENFILE' || e.code === 'EAGAIN' || e.code === 'ENOMEM')
    return t('系统资源不够，开不了新进程（{msg}）：关掉一些程序再试', { msg: e.message })
  return e.message
}
