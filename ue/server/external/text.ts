import type { ExternalDecl, McpTool, ToolGuide } from '../../../sdk/server.ts'

/**
 * 给面板外的 Agent 看的工具说明和用法（面板 ADR 0114）：原来的说明里提到面板对话、授权卡，和那边没有的工具。
 * 从原文替换出来，不另抄一份：原文改了这边自动跟着；要换的那句被改没了，单测会报出来（external.test.ts）
 */
type Swap = readonly [from: string, to: string]

/** 所有工具都换的说法 */
const COMMON: readonly Swap[] = [
  ['本对话', '这次会话'],
  ['这个对话', '这次会话'],
  ['别的对话', '别的会话'],
]

/**
 * GameTest、性能、AssetForge 三组是另外勾的，常见的是只勾了「UE 编辑器」：别的工具提到它们时要说清没有怎么办，
 * 不然 Agent 会去调一个列表里没有的工具
 */
const IMPORT_HINT = '改配置再导入（有 ue_forge 就用它 import，没有就请用户在 UE 页的 AssetForge 里导入）'

/** 工具名 → 只在它的说明和用法里换的；右边是空串就是删掉这一句 */
export const SWAPS: Readonly<Record<string, readonly Swap[]>> = {
  ue_gm: [
    ['table.query', 'table_query'],
    ['；要写进测试场景、能回放的步骤用 ue_gametest', ''],
  ],
  ue_set: [['改配置再 ue_forge import', IMPORT_HINT]],
  ue_asset: [['改配置再 ue_forge import', IMPORT_HINT]],
  ue_blueprint: [
    [
      '改完用 ue_forge export 写回配置',
      '改完写回配置（有 ue_forge 就用它 export，没有就请用户在 UE 页的 AssetForge 里导出）',
    ],
  ],
  ue_lua: [
    ['（会请用户确认，用户可选本对话不再询问）', '（会请用户确认）'],
    [
      '（平铺总表；要看哪一帧慢、调用关系，改用 ue_perf 录含 Lua 的 trace）',
      '（平铺总表；要看哪一帧慢、调用关系，有 ue_perf 时改用它录含 Lua 的 trace）',
    ],
    ['（/createtool 做的，不经过 UE）', '（不经过 UE）'],
    [
      '用户要求在游戏里验证时用 ue_gametest 跑覆盖它的回归脚本（look what=covers），不在这里调业务接口手搓；',
      '用户要求在游戏里验证、又有 ue_gametest 时，用它跑覆盖改动的回归脚本（look what=covers），不在这里调业务接口手搓；',
    ],
    [
      '（要看哪一帧慢、从哪个 UE 回调进来，用 ue_perf kind=trace lua=true）',
      '（要看哪一帧慢、从哪个 UE 回调进来，有 ue_perf 时用它 kind=trace lua=true）',
    ],
    [
      '；用户要验证改动、又有回归脚本时用 ue_gametest run，不用 exec / call 开界面、发协议、改数据来「试一下」',
      '；不用 exec / call 开界面、发协议、改数据来「试一下」就当验证通过',
    ],
  ],
  ue_screenshot: [['截图要留进测试报告、能回放时用 ue_gametest 的 screenshot 步骤或 Screen.Shot 接口', '']],
  ue_editor: [
    ['（start_editor，或 ue_vs_debug / UEToVS 的 start）', '（start_editor，或在 VS 里启动）'],
    ['完整编译 C++ 用面板的 request_build，结果会推回来', '完整编译 C++ 用项目的编译方式'],
    ['要写进测试场景、能回放的开停 PIE 用 ue_gametest 的 pie.start / pie.stop 步骤；', ''],
  ],
  ue_save: [['要存子对话改好没存的就写明', '要存别的会话改好没存的就写明']],
  ue_python: [
    [
      '按 UE 页「权限与设置」的「执行 Python」：默认直接执行，用户也可设成每次确认或不允许；',
      '每次按用户在面板里的设置问或不问；',
    ],
    ['面板自动把整段包进', '整段会自动包进'],
    ['（面板自动包事务，', '（自动包成一个事务，'],
  ],
  ue_compile: [['C++ 代码用面板的 request_build 编译', 'C++ 代码用项目的编译方式']],
  ue_gametest: [
    // 最前面一句：那边常常只看得到说明的开头
    ['GameTest：在 PIE / 游戏进程里跑', '只在用户明确要求在游戏里测试时才 run / step。GameTest：在 PIE / 游戏进程里跑'],
    ['写法按技能 ue-gametest-authoring）', '写法按技能 ue-gametest-authoring，没有这个技能就 look what=docs 查）'],
    ['（不默认跑：run 前弹卡问用户，子对话等评审修完再问）', '（用户没要求就不跑，提一句有哪份脚本就行）'],
    ['job 等进度（最多 45 秒）', 'job 等进度（没跑完就再调一次接着等）'],
    ['跑场景文件通过的 report / job 算完成依据。', '通没通过只看 report.succeeded。'],
    [
      '用户要求了就直接 run，普通对话里第一次 run / step 会弹授权卡请用户确认，不用再用文字问一遍，拒绝了就只编译',
      '用户要求了就直接 run，要确认时工具会弹窗问他，不用再用文字问一遍，拒绝了就只编译',
    ],
  ],
  ue_forge: [['（正式导入跑完全部成功算进完成依据）', '（正式导入跑完要全部成功才算导好）']],
}

const swap = (text: string, list: readonly Swap[]) => list.reduce((s, [from, to]) => s.replaceAll(from, to), text)

/** 工具的对外说明和用法；用法里整句删空的不带 */
export function outsideText(tool: Pick<McpTool, 'name' | 'description' | 'guide'>) {
  // 工具自己的先换：里面有的原句带着「本对话」
  const say = (s: string) => swap(swap(s, SWAPS[tool.name] ?? []), COMMON)
  const guide =
    tool.guide &&
    (Object.fromEntries(
      Object.entries(tool.guide)
        .map(([k, v]) => [k, typeof v === 'string' ? say(v) : v])
        .filter(([, v]) => v),
    ) as unknown as ToolGuide)
  return { description: say(tool.description), ...(guide && { guide }) } satisfies Pick<
    ExternalDecl,
    'description' | 'guide'
  >
}

/** 开头给一次的用法。Codex 只留最前面两百多字：最要紧的写在第一段 */
export const UE_EXTERNAL_HINT = `## UE 工具
ue_* 直接操作这个项目正在运行的 UE 编辑器和游戏。先 ue_status 看有哪些进程和世界。改 .uasset / .umap 里的东西一律用 ue_*，不要直接改文件；改完 ue_save 才写盘，不存关掉编辑器就没了。找 C++、Lua 代码用 UEToVS、EmmyLua 或自带搜索，不用 ue_*。
- 开着两个编辑器时用 target={instance: 进程号} 指定；同步属性在服务器世界改（target 写 world）。
- 运行时：ue_find 找对象 → ue_get 读 → ue_set 改；ue_call 调函数，ue_gm 跑 GM，ue_console 执行命令。看现象用 ue_log（记下 cursor，下次只取新的）、ue_screenshot。
- 资源：ue_asset describe / export / refs 看，新建、复制、改名、删除先 dryRun=true；蓝图用 ue_blueprint outline → graph → edit（先演练，改完看返回的编译结果）；多个资源做同一件事用 select 一次调，不逐个调。
- 编辑器没开也能读资源；要写或要跑游戏时 ue_editor start_editor，再 wait_ready 等它可用。
- 跑 GM、控制台命令、执行 Lua 和删除会先问用户。用户没同意、或说设成了不许，就停下问他，不要换别的工具做同一件事。
- 试验性的改动验证完用 ue_undo 撤回；工具报错原样告诉用户。验证到编译通过为止，用户没要求就不在游戏里跑测试。`
