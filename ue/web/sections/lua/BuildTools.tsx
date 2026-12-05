import { Sparkles, Wrench } from 'lucide-react'
import { useEffect } from 'react'
import { ppost, useAction } from '../../api.ts'
import { useToChat } from '../../chat.tsx'
import { useUe } from '../../ctx.tsx'
import { h, t } from '../../host.ts'
import { ErrorText, LinkBtn, Note } from '../../ui.tsx'
import { loadBuild, loadTools, useLuaBuild, type BuildSnap } from './build-store.ts'

/**
 * 「增量编译」「全编译」各用哪个项目工具（用户 2026-11-26：按钮直接绑 /createtool 做的工具，不再单独配命令行）。
 * 编译页左边和「权限与设置 → Lua 编译」共用这一个：选了马上存（团队共用，存项目文档根）。
 * 项目里还没有合适的工具时，「让 Agent 做一个」把 /createtool 的要求放进新对话的输入框，以前配过的命令行一起带上。
 * 「重载取脚本」（用户 2026-12-05）：挂了项目工具后 Lua 重载（ue_lua action=reload、编完自动重载）先跑它拿到要加载的文件（可以是它编出来的 luac），
 * 再交给 UELink 加载；不挂时 UELink 按 require 加载
 */
type Mode = 'incremental' | 'full' | 'reload'
const KEY: Record<Mode, 'incrementalTool' | 'fullTool' | 'reloadTool'> = {
  incremental: 'incrementalTool',
  full: 'fullTool',
  reload: 'reloadTool',
}
/** Select 的值不能是空串：「不用」用这个占位 */
const NONE = '__none'

/** 增量编译的工具要能接改过的文件 */
export const takesFiles = (tool: { params: { name: string }[] }) =>
  tool.params.some((p) => p.name === 'filelist' || p.name === 'files')

export function BuildToolPick({ compact }: { compact?: boolean }) {
  const { project } = useUe()
  const b = useLuaBuild(project.id)
  const { busy, run } = useAction()
  const chat = useToChat()
  const { ui, cn } = h()
  const snap = b.snap
  const loaded = !!snap
  useEffect(() => {
    if (loaded) void loadTools(project.id)
  }, [loaded, project.id])
  if (!snap) return null
  const tools = snap.tools?.tools ?? []
  const pick = (mode: Mode, v: string) =>
    run(`tool:${mode}`, async () => {
      await ppost(project.id, 'lua-build/config', { [KEY[mode]]: v === NONE ? '' : v })
      await loadBuild(project.id)
    })
  const row = (mode: Mode) => {
    const cur = snap.config[KEY[mode]]
    const tool = tools.find((x) => x.id === cur)
    const label = mode === 'incremental' ? t('增量编译') : mode === 'full' ? t('全编译') : t('重载取脚本')
    return (
      <ui.Field
        key={mode}
        label={label}
        hint={
          cur && !tool
            ? undefined
            : mode === 'incremental'
              ? t('改过的文件经工具参数交过去：filelist 是每行一个文件的列表文件，files 是空格隔开的文件')
              : mode === 'reload'
                ? t(
                    '不选时 UELink 按 require 加载；要先编 luac 或另有产物的项目挂一个工具：模块经参数 modules、files、filelist 交过去，工具逐行输出「模块名=文件路径」',
                  )
                : t('不带参数跑工具')
        }
      >
        <ui.Select
          size="sm"
          aria-label={label}
          disabled={!!busy || b.running}
          value={cur || NONE}
          placeholder={t('选一个项目工具')}
          onChange={(e: { target: { value: string } }) => void pick(mode, e.target.value)}
          options={[
            { value: NONE, label: mode === 'reload' ? t('不用（UELink 按 require 加载）') : t('不用（按钮灰掉）') },
            ...tools.map((x) => ({ value: x.id, label: `${x.name} · ${x.id}` })),
            // 选过的工具被删了、改了 id：留在列表里显示成「找不到」，别让下拉框看起来像没选
            ...(cur && !tool ? [{ value: cur, label: t('{id}（项目里找不到了）', { id: cur }) }] : []),
          ]}
        />
        {cur && !tool && <ErrorText>{t('项目里没有 id 为 {id} 的工具了：重新选一个', { id: cur })}</ErrorText>}
        {mode === 'incremental' && tool && !takesFiles(tool) && (
          <ErrorText>{t('这个工具没有 filelist 或 files 参数，拿不到改过的文件：改一下工具，或换一个')}</ErrorText>
        )}
      </ui.Field>
    )
  }
  return (
    <div className={cn('ue:flex ue:flex-col ue:gap-3', compact ? 'ue:px-4 ue:py-3' : '')}>
      {snap.tools?.error && <ErrorText>{t('读不到项目工具：{msg}', { msg: snap.tools.error })}</ErrorText>}
      {!tools.length && !snap.tools?.error && (
        <Note tone="info">{t('项目里还没有工具。用 /createtool 让 Agent 把编译命令做成项目工具，再回来选')}</Note>
      )}
      {row('incremental')}
      {row('full')}
      {row('reload')}
      {(snap.tools?.broken ?? []).map((x) => (
        <ErrorText key={x.file}>{t('{file} 读不进来：{msg}', { file: x.file, msg: x.error })}</ErrorText>
      ))}
      {chat.available && (
        <div className="ue:flex ue:flex-wrap ue:gap-x-4 ue:gap-y-1">
          {(['incremental', 'full', 'reload'] as const).map((m) => (
            <LinkBtn key={m} onClick={() => chat.send(makePrompt(m, snap))}>
              <Sparkles className="ue:h-3.5 ue:w-3.5" />{' '}
              {m === 'incremental'
                ? t('让 Agent 做增量编译工具')
                : m === 'full'
                  ? t('让 Agent 做全编译工具')
                  : t('让 Agent 分析项目做取脚本工具')}
            </LinkBtn>
          ))}
        </div>
      )}
      {chat.dialog}
    </div>
  )
}

/** /createtool 的要求（交给 Agent 的提示词不翻译）：以前配过的命令行照着做，占位符的意思一起说清 */
function makePrompt(mode: Mode, snap: BuildSnap) {
  const dir = snap.config.scriptDir
  if (mode === 'reload') return reloadPrompt(dir)
  const old = snap.legacy?.[mode]
  const what = mode === 'incremental' ? 'Lua 增量编译' : 'Lua 全编译'
  return (
    `/createtool 做一个「${what}」工具，存到项目里（UE 页 Lua「编译」的「${mode === 'incremental' ? '增量编译' : '全编译'}」按钮要绑项目工具，ue_lua action=compile 也跑它，所以不能只用插件自带的工具代替）。` +
    `UnLua 的脚本目录是 ${dir}（相对 UE 项目根）。` +
    (mode === 'incremental'
      ? '改过的文件由 UE 页按参数传入：加参数 filelist（path：每行一个文件的列表文件，路径相对脚本目录），或 files（string：空格隔开的文件，相对脚本目录），二选一。'
      : '全编译时 UE 页不传参数，参数都要有默认值。') +
    '能从输出认出报错行的写 output.errorPattern（命名分组 file、line、msg），编译页靠它列出 文件:行。' +
    (old
      ? `\n\n以前在 UE 页配的命令行是：\n${old}\n其中 {files} 是改过的文件（各自加引号、空格隔开），{filelist} 是文件列表文件，{root} 是 UE 项目根，{scripts} 是脚本目录，照它做。`
      : '')
  )
}

/** 让 Agent 分析一次项目自己的 Lua 热重载方式、做成重载工具（用户 2026-12-05：一个项目分析一次，挂上后就复用） */
function reloadPrompt(dir: string) {
  return (
    '/createtool 做一个「Lua 重载取脚本」工具，存到项目里（UE 页 Lua「编译工具」的「重载取脚本」要绑项目工具，ue_lua action=reload 和编完自动重载都先跑它）。' +
    `UnLua 的脚本目录是 ${dir}（相对 UE 项目根）。` +
    '工具只负责准备好每个要重载的模块该加载的文件，加载、把新函数换进游戏由 UELink 做（按文件加载，.lua 源码和 luac 字节码都认）。' +
    '先分析这个项目运行时实际加载的是什么：package.searchers / 自定义 loader 读的是 .lua 还是编好的 luac、luac 在哪个目录、怎么编（项目里的 HotReload.lua、编译脚本、LuacPacker 之类）、有没有加密；' +
    '要编的就在工具里只编这几个模块，再输出产物路径。' +
    '要重载的模块由 UE 页按参数传入：modules（string：空格隔开的模块名，写法和 package.loaded 里的一样）、files（string：空格隔开的文件，相对脚本目录）、filelist（path：每行一个文件的列表文件），按需要加一个或几个。' +
    '输出里每个模块写一行「模块名=文件路径」（相对 UE 项目根或绝对路径），别的行当日志；失败时退出码非 0、最后几行写清原因。' +
    '加密或格式和游戏里 Lua 版本不一致的 luac UELink 读不了，这种要输出解出来的文件或说明做不到。' +
    '做好后用一个改过的模块试一次 ue_lua action=reload，回包里这个模块的 changed 不为 0 才算生效。只分析这一次：结论写进工具说明，以后直接用。'
  )
}

/** 编译页右边空着时的提示：没选工具时引导去选或做 */
export function BuildToolHint() {
  const { project } = useUe()
  const cfg = useLuaBuild(project.id).snap?.config
  return (
    <>
      <Wrench className="ue:h-6 ue:w-6" />
      {cfg?.fullTool || cfg?.incrementalTool
        ? t('点页头的「增量编译」或「全编译」开始；输出会实时显示在这里')
        : t('先在左边「编译工具」里给增量编译、全编译各选一个项目工具；没有就用 /createtool 做一个')}
    </>
  )
}
