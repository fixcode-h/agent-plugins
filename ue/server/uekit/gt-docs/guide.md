# GameTest 写测试的做法（给 Agent）

技能 ue-gametest-authoring 只放核心流程和硬规则，细的做法在这里，按需用 `ue_gametest action=look what=docs query=guide#<标题>` 读；可直接抄的 JSON 片段在 `recipe#…`（配方）。
这份是面板 UE 插件自己的说明（会提到面板工具 `ue_gametest`、`ue_lua`、`table.*`），GameTest 协议本身在 `test#` / `script#` / `ref#` 那三份。

## 先补前置，再按正常流程测

1. **排正常流程**：从玩家能做的第一步写起——进地图、走近或传送到 NPC 旁、按交互键、看对话、点选项按钮、进玩法、操作、结算、退出。每一步写清走哪个输入或界面、会触发哪个函数或事件（读代码确认）。
2. **排前置清单**：顺着这些步骤列出要用到的配置和资源：NPC 配置（功能 NPC 表、玩法表的行）、NPC 状态蓝图 / 交互组件、对话或剧情（例如 E 类对话、剧情实例、选项按钮节点）、引导、地图点位、要用的 GM。每项去查有没有、字段对不对：表格用 `table.list` / `table.query` / `table.schema` 按主键查，资源用 `ue_asset` / `ue_find`，导出的 Lua 表读 TableData。
3. **补齐**：缺的照同类已有的一条仿写（写清仿的是哪条）。表格用 `table.edit` 加行改格子（新表复制同类表再改），改完 `table.check`；资源、蓝图用 `ue_asset` / `ue_blueprint`，编译通过再保存；要导表的跑项目的导表命令，然后重开 PIE，用 `ue_get` / `ue_lua` 读一下确认新配置已生效。要策划定的数值（奖励、概率、文案）问用户，不自己编。
4. **不绕过**：缺配置时不在运行时临时把配置指向别的行、不跳过入口直接调玩法函数、不把这一段登记延期了事——那样测到的不是玩家会走的那条路。真补不了（缺美术资源、要服务端）才登记延期，写清缺哪张表的哪一行、用户怎么补。

## 什么时候调函数、什么时候走界面

- **被测的操作本身：模拟玩家真实操作**。按玩家实际怎么玩走输入和界面（`key` 按交互键、`click` 对话选项和按钮、`type`、`drag`），这样才测到交互触发、对话选项、按钮绑定、界面刷新、Lua 回调。被测链路上的函数（开始玩法、选择、结算这类）**不直接调**，也不在事件回调里替玩家操作。
- **触屏界面用触摸**：摇杆、触控面板这类只实现了触摸委托（OnTouchStarted / Moved / Ended）的界面，鼠标的 `drag` / `click` 接不住（结果里 `handler` 是游戏视口、提示改用触摸），步骤写 `via: "touch"`（GameTest 2.19.0；推摇杆走一段路用 `drag` 的 `by` + `holdMs`，长按用 `click` 的 `holdMs`，先长按再拖用 `drag` 的 `pressMs`）；`target` 写按下去的那个按钮，别写整屏的触控层（它的中心不在按钮上）；按下被游戏视口接住是正常的（游戏从视口收触摸），拖完一定跟一步等效果的断言；整个项目都是触屏操作就让用户在运行设置里把点击方式改成触摸，不要为此打开项目的「用鼠标模拟触摸」。
- **只有两种情况直接调对外接口**：暂时还没有对应的配置（配置补不了、真没界面），或者依赖别人的功能还没接入——这时调我方模块对外暴露的接口，模拟别的系统调用我方模块，并在报告里写明「这一步跳过了界面层」和原因。
- **准备状态**（等级、道具、任务进度、存档、时间、生成 NPC、传送到附近）和**只读查询**，按这个顺序选，前一种做得到就不用后一种：
  1. **执行 GM**（`gm.run`）：项目已有的 GM（C++ / Lua / 自定义 GM / 宏）。
  2. **对象调用**（`obj.do`）：GM 页对象列表里的对象（或脚本里的对象），调它上面**项目实际的业务接口**（C++ 函数、蓝图函数、Lua 表上的函数）、读写字段。
  3. **自己写 Lua**：Lua 代码节点（`lua`）或面板的 Lua 函数库（`luafn`）。
- **检查结果**：两头都看——数据（`@ps.Gold`、子系统里的值、对象调用读到的字段）和界面（文字、数量、红点是否消失）。只看界面会漏数据没存，只看数据会漏界面没刷新。

## 不往游戏项目里加测试代码

- **不建 .lua 文件**：不许在项目里加 `GameTestApi/…`、`XxxTestApi.lua` 这类测试用的 Lua，也不存成 .lua 文件；面板会拦。Lua 只写在 Lua 代码节点或函数库里，存在 JSON 里。
- **不为测试写 C++ 接口**：测试调项目实际的业务 C++ 接口，不新加 `GameTestApi` 蓝图函数库。GameTest 不认 `项目.…` 接口，用到 validate 报 `api_missing`。
- 以前留下的 `GameTestApi/` 目录：validate 会提醒，把用得着的函数搬进函数库后删掉（删项目文件前先问用户）。

## 三段怎么分

每份脚本固定三段，编辑页和流程图上三个事件节点一直在，哪段没步骤运行时就跳过：

| 段   | 字段       | 放什么                                                                                                                                                                                         | 不放什么                                 | 失败算什么                                                                 |
| ---- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------- |
| 预备 | `setup`    | 等环境就绪（登录、进关卡用公共库 `common/地图/…`；游戏本身和测试地图 GameTest 自动开（顶层 `pie.map`），不写 `pie.start`）、用 GM 准备状态；**只读**的前置检测（配置、模板、剧情、道具在不在） | 被测玩法的操作；改配置、改存档去绕过入口 | **前置不满足**（`outcome: "blocked"`）：测试没开始，开始段不跑，结束照常跑 |
| 开始 | `steps`    | 按正常游戏流程操作，用「等到」条件等状态，最后检查结果                                                                                                                                         | 只是准备或检查前置的步骤                 | 失败                                                                       |
| 结束 | `teardown` | 退出玩法、关界面、恢复状态                                                                                                                                                                     | 结果检查                                 | 只记警告                                                                   |

- 预备写两个 `group`：`title` 分别是「准备环境」「前置检测」；前置检测里全是 `assert` 或只读接口带 `expect`，每条 `title` 写查的是什么（「查前置剧情」）。只有一两步时可以不分组。
- 前置清单（工作流 scope / prep 节点列的）每一项都要在「前置检测」里有一条，下次缺配置直接报「前置不满足：查前置剧情」。
- 检测不过时不许在预备里「修」：不改配置指向、不跳过入口、不直接调玩法开始接口。
- `_settings.json` 的 `setup`（项目通用前置）会自动插在预备最前面，脚本里不重复写。
- 「确保游戏在跑」排在它们前面，也是自动加的，见下一节。

## 游戏（PIE）由 GameTest 管

每次 run，预备段最前面自动加一步「确保游戏在跑」（报告里标「自动」）：没开就开，已经在跑就沿用，地图不对或 Lua 编译 / 导表比这次 PIE 新就重开；开起来后先激活游戏（窗口到前台、焦点给游戏视口），按键不用先点一下画面。所以：

- **每份测试都关联测试地图**：脚本顶层写 `"pie": {"map": "/Game/…/测试地图"}`（编辑页脚本设置里的「测试地图」）。跑之前编辑器开的不是这张图，GameTest 先停游戏、在编辑器里打开它再开游戏（GameTest 2.18.0）；没写就用编辑器当前开着的图，换个时候跑就是另一张，写法检查会报 `style_no_test_map`。不知道用哪张图先问用户或看同目录别的脚本，用 `ue_asset` 按 `class=World` 搜。公共库（`common/`）不写地图，由调用它的测试决定。

- **正常的测试脚本不写 `pie.start`、`wait until=pie`**，也不在跑之前自己 `ue_editor pie_start` / `pie_stop`。改完代码、导完表直接 `run`。
- 脚本顶层 `pie` 改默认：`"pie": "manual"`（多人、独立窗口、先切关卡这类特殊启动，脚本自己写 `pie.start` / `level.load`；写了它们的脚本自动按 manual 算）；`"pie": "none"`（只测编辑器，只有 `editor.*` 的自动按 none 算）；对象写法 `{"map": "/Game/…", "fresh": "code|always|never", "readyWhen": 条件}`：`map` 指定地图，`fresh` 定什么时候重开（默认 `code`，代码更新过才重开），`readyWhen` 是项目自己的「游戏准备好了」条件，写了会多等一步。公共库（例如「进地图并等就绪」）把自己要的条件写在库脚本顶层 `"pie": {"readyWhen": 条件}`，被 `call` 时先等它成立再跑库的 setup，调用方不用再抄一遍。
- 跑的时候 PIE 被停掉（人点了停止、编辑器崩了、你调了 `pie_stop`）：测试马上中止，结果是 `outcome: "aborted"`（游戏被停止），不算通过也不算失败。**不要改脚本**，直接重跑；要停 PIE 就等测试跑完，`ue_editor pie_stop` 会先停掉正在跑的测试。
- 报告的 `pie` 写了这次是沿用、开了还是重开（`why` 写原因），`environment` 记了跑的过程中游戏开停、编辑器失焦这类环境事件，判断失败原因时先看一眼。
- 项目的 Lua 编译要先产物再给游戏读（例如 `Content/ScriptBytecode`）时，在 `_settings.json` 写 `codeDirs`（产物目录）和 `sourceDirs`（源码目录，相对项目根）：产物比这次 PIE 新就重开；开跑时源码比产物新，报告 `environment` 记一条 `codeStale`、分诊判成环境问题。**看到 `codeStale` 先编译 Lua 再重跑，不要改脚本**。
- 跑测试时编辑器别被切到后台：失焦时游戏降速、有的项目直接中断玩法，报告记 `focusLost`，同样是环境问题。
- 每次 run 把场景、被 `call` 的子脚本和 `_settings.json` 拷进 run 目录的 `scenario/`，报告 `snapshot` 记每个文件的 sha1：脚本不在版本管理里时，对比「这次跑的是哪一版」看它。

## 收尾段，能连着重复跑

批量回归时一份脚本失败后玩法还停在中途，下一份一开始状态就不对，会被带着一起失败。每份脚本都要能连着、重复地跑：

- **开头复位**：`setup` 或第一段先把上一份可能留下的状态清掉（玩法进行中就先退出、等回到空闲），清完再开始记录本局的事件和计数（先清后记，不然清的那次退出会被算进本局）。
- **结尾收尾**：顶层写 `teardown`：退出玩法、关界面、删掉测试生成的 NPC、恢复改过的设置。它在主流程跑完、中途失败、第一次按停止后都会执行，里面的失败只记警告、不改结论。收尾段里的步骤要能在任何中途状态下执行（先判断再退出，用 `if`），不依赖主流程跑到哪一步。
- **自测**：交之前批量连着跑一次；再让一份停在中途（`to` 跑到一半）后紧接着跑下一份。两次都过才交。

## 公共库（本项目的 common/）

公共库是**这个项目自己的**一组子脚本，放在场景根 `common/` 下、按功能分文件夹（`common/地图/`、`common/登录/`、`common/NPC交互/`、`common/界面/`…），跟着项目文档提交，换个项目就是另一套；面板不内置任何一份。

- **先查后写**：写脚本前 `look what=library`（可带 `query`）。要走的那段库里有，就写一步 `{"action": "call", "script": "common/地图/进入地图并等加载完", "with": {"map": "$map"}}`，不再自己写一遍。
- **边写边判断要不要提**：写的时候把每一段问一句「别的功能的测试会不会也走这一段」——和这次被测功能无关、换个玩法也一样的（进地图并等 Loading 出现再消失、登录、传送到 NPC 旁按交互键、关弹窗回主界面、翻完引导），就提进公共库；只属于这个功能的操作和检查留在脚本里。拿不准时先留在脚本里，第二份脚本又要用时再提。
- **怎么提**：放进 `common/<功能>/<做什么>.json`（文件名写中文的「做什么」），顶层 `title`、`note` 写清用途、前提（要在什么状态下调）和结束时的状态；会变的值写成 `params`（带 `default`、`note`），对象参数传 `objects` 里的名字；结尾写一步检查确认做到了（例如 Loading 消失后玩家 Pawn 存在）。提完把原脚本里那段换成 `call`，跑一遍。
- **改公共库要小心**：别的脚本也在 `call` 它。只加参数（给默认值）、不改已有参数的意思；要改行为先 `look what=scenarios` 看谁在用。
- **交付时写清**：这次复用了库里哪几份、新提了哪几份进库。

## 写紧凑：一个意图一个节点

画布上一个节点应该是「一件玩家或测试想做的事」，不是一次函数调用。写完对照这几条收一遍（`validate` 的 `style_*` 警告会指出来）：

- **等就等那件事**：「等到某情况出现才继续」写一步 `wait until=cond`（或 `obj.wait`），条件就是你在等的那件事（界面出现、状态变成 X、第 2 回合结算了），超时没等到本身就是失败；不写固定秒数，也不写「循环 + 查一下 + 再等」。
- **等具体那一次，不等累计数**：等第 2 回合就写「第 2 回合的结果不为空」（按回合号、按状态），不写「结算事件累计 ≥ 2」——前一回合提前结算时累计数会误判成后一回合。
- **同一时刻的几项检查合成一步**：连着几步都只是「看一眼」时，写一个 `assert`，`cond: {"all": [每项一个判断]}`，`title` 写这组检查想确认什么。失败时报告的 `payload.cond` 照样列出每一项的实际值，合并不丢信息。
- **调接口顺带判断**：调接口拿返回值只为了紧接着断言，直接在这一步写 `expect`（`{"equals": 1}`），不要 `saveAs` 再加一步 `assert $v == 1`。
- **等待和检查能合就合**：等到某状态后马上要核对同一时刻的其他几项，写一步 `wait until=cond` 等主条件，下一步一个 `assert all` 查其余；不要每项一步。
- **分段**：主流程超过十几步时按阶段包 `group`（准备、进入玩法、每个测试点一段、收尾），`title` 写阶段名；重复几轮的同一组操作用 `loop`（`until` + `max`），不展开写。
- **值进 params**：Id、配置行、模板号、地图这些写进顶层 `params` 并在 `note` 说清是什么，步骤里写 `$名字`；状态枚举不要写裸数字（`4`、`8`），用接口返回名字（`GetStateName`）或在 `note` 写明数字的意思。

改前（一项一个节点、固定等待、存变量只为断言，6 步）：

```json
[
  {
    "id": "s1",
    "action": "obj.call",
    "obj": "@sub.ClinkSubsystem",
    "function": "GetStateName",
    "expect": { "equals": "AwaitGuide" }
  },
  { "id": "s2", "action": "assert", "cond": { "value": "@events.clink.counts.GuideRequired", "equals": 1 } },
  { "id": "s3", "action": "assert", "cond": { "value": "@events.clink.counts.RoundStarted", "equals": 0 } },
  { "id": "s4", "action": "wait", "until": "seconds", "seconds": 3 },
  {
    "id": "s5",
    "action": "obj.call",
    "obj": "@sub.ClinkSubsystem",
    "function": "GetRoundResult",
    "args": { "Round": 2 },
    "saveAs": "r2"
  },
  { "id": "s6", "action": "assert", "expr": "$r2 == 'Win'" }
]
```

改后（3 步，每步一个意图）：

```json
[
  {
    "id": "s1",
    "action": "assert",
    "title": "进入等待引导",
    "note": "开始玩法后应先停在等引导：引导请求恰好一次、状态是 AwaitGuide、还没开第一回合",
    "cond": {
      "all": [
        { "value": "@events.clink.counts.GuideRequired", "equals": 1 },
        { "expr": "@sub.ClinkSubsystem.GetStateName() == 'AwaitGuide'" },
        { "value": "@events.clink.counts.RoundStarted", "equals": 0 }
      ]
    }
  },
  {
    "id": "s2",
    "action": "wait",
    "until": "cond",
    "title": "等第 2 回合结算",
    "note": "按回合号等，不按累计事件数，免得第 1 回合的结算被算进来",
    "cond": { "expr": "@sub.ClinkSubsystem.GetRoundResult(2) != ''" }
  },
  {
    "id": "s3",
    "action": "obj.call",
    "obj": "@sub.ClinkSubsystem",
    "function": "GetRoundResult",
    "args": { "Round": 2 },
    "expect": { "equals": "Win" },
    "title": "第 2 回合判赢",
    "note": "第 2 回合出了相同的手势，应判 Win"
  }
]
```

## 写简洁

脚本是给人看、给下一个 Agent 接着用的。碰杯那份脚本 38 KB，大半是「循环 + Lua 节点 + 存变量」的轮询、十几行的 Lua 节点和几百字的调试日记式 `note`，跑挂了谁都看不懂。写完对照这几条（`validate` 的 `style_*` 警告会指出来）：

- **等一个值用 `wait until=cond`**（`style_loop_poll`）：不写 `loop` 里放一个 Lua 节点读值、`saveAs`、`until $x`。`loop` 没写 `gapMs` 时每帧跑一轮，`max` 是轮数不是时间，`max: 180` 可能只撑几秒，异步加载慢一点就「循环跑满」，看上去像缺前置。
- **Lua 节点不超过 10 行**（`style_lua_long`）：取对象写进顶层 `objects`（`{"lua": "@luaG.路径"}`），读值写进条件（`prop: "@#字段"`），调函数用 `obj.call`；确实要写的放函数库（`luafn`），节点里只调它。不在 Lua 里用全局变量（`_SP.__X`、`_G.x`）在步骤之间传值，用 `saveAs` / `vars`。
- **准备状态先用 GM**：项目已有的 GM 用 `gm.run`（`ue_gm action=list` 看有哪些），比在 Lua 节点里拼同样的逻辑短，也和用户在 GM 页点的是同一个入口。
- **`note` 一两句**（`style_note_long`，超过 120 字报）：只写这一步为什么这样做、判断依据。实测经过、版本差异、踩过的坑写进提交说明或场景根 README，写进 `note` 版本一变就过时。
- **回归脚本写 `covers`**（`style_no_covers`）：顶层 `"covers": ["**/ClinkGlasses/**", "Source/Game/Clink*.cpp"]`，相对项目根的路径通配，写这份脚本覆盖哪些代码和配置。改到这些文件时面板提示 Agent 跑这份脚本（`look what=covers changed=[…]` 也能查）。

改前（轮询，5 个节点，没写 `gapMs`）：

```json
{
  "id": "p_obj",
  "action": "loop",
  "max": 180,
  "until": { "expr": "$ready == true" },
  "do": [
    {
      "id": "p_read",
      "action": "lua",
      "code": "local m = _SP.ModuleManager.CurrentModule\nlocal cg = m and m:GetSubModule('ClinkGlasses')\n_SP.__CGT = cg\nreturn cg ~= nil and cg.State == 2",
      "saveAs": "ready"
    }
  ]
}
```

改后（1 步，按时间收口）：

```json
{
  "id": "p_obj",
  "action": "wait",
  "until": "cond",
  "title": "等碰杯模块就绪",
  "note": "进图后碰杯子模块异步创建，State=2 才能开始",
  "cond": { "obj": "cg", "prop": "@#State", "equals": 2 },
  "timeoutMs": 15000
}
```

`cg` 写在顶层 `objects`：`{"cg": {"lua": "@luaG._SP.ModuleManager.CurrentModule:GetSubModule('ClinkGlasses')"}}`，每次用到时现取。

## 对象调用（`obj.do`）

```json
{
  "id": "bag",
  "action": "obj.do",
  "obj": "BagMgr",
  "title": "发两件测试道具",
  "ops": [
    { "kind": "call", "function": "AddItem", "args": { "ItemId": "$itemId", "Count": 2 }, "saveAs": "added" },
    { "kind": "get", "prop": "@.ItemCount", "saveAs": "count0" },
    { "kind": "set", "prop": "@.bAutoSort", "value": false }
  ]
}
```

- `obj` 是脚本 `objects` 里的名字、对象库里的对象（GM 页「对象列表」，`ue_gm action=list source=custom` 能看到）或前面「找对象」存的 `$变量`。函数名、参数名、字段路径从 `look what=vars` / `look what=props` 的返回里抄。
- 参数写常量、`$变量`、`= 表达式`；对象参数写 `{"$obj": "对象名"}`。`call` 的 `expect` 照 `obj.call` 写。
- 面板存盘、运行前把 `ops` 展开成 `run`（`obj.call` / `set` / `obj.set`），**`run` 不要手写**。整份传 `validate script=` 时面板先展开再查。
- 一个对象上要连着调几个函数时用它；只调一个也可以直接写 `obj.call`。
- **Lua 框架自己 new 的对象**（子模块、门面，按 `lua:模块` 类找不到实例的）：照游戏里取它的那条链写成 `{"lua": "@luaG._SP.ModuleManager.CurrentModule:GetSubModule('ClinkGlasses')"}`，放进脚本 `objects` 或直接写在 `obj` 上，每次现取；要反复用就先 `{"action": "obj.find", "obj": {"lua": …}, "saveAs": "sub"}` 存进 `$sub`。链上的函数一律按 `:` 调（把前面的表当 self），链式取对象要 UELink 2.26.0。不要为了拿对象往游戏全局表里塞辅助函数。

## 自己写 Lua（`lua` / `luafn`）

GM 和对象调用都做不到时才写。代码存在脚本 JSON 或函数库 JSON 里，绝不落成 .lua 文件。

```json
{ "id": "q1", "action": "lua", "title": "取任务状态", "args": { "questId": "$questId" },
  "code": "local Quest = require('Game.Quest.QuestMgr')\nreturn Quest.GetState(questId)", "saveAs": "state" }
{ "id": "q2", "action": "luafn", "fn": "任务.完成到", "args": { "questId": "$questId", "step": 3 } }
```

- **Lua 代码节点**（`lua`）：`code` 写一段 Lua，可以是表达式或语句（最后 `return`）；多行代码可以写成字符串数组，一行一个元素（`["local Bag = require(\"Game.Bag\")", "return Bag.Count()"]`），免得在一个 JSON 字符串里写一堆 `\n` 和转义；`args` 每项在外层求值后成为代码里的同名局部变量；可以 `require` 项目已有模块。返回值转成 JSON 存 `saveAs`，`expect` 对它判断；`gt.log(...)` 写输出、`gt.fail(消息)` 让这一步失败；默认 2 秒超时（`timeoutMs` 最多 10 秒）。
- **函数库**（`luafn`）：面板的 Lua 函数库存在文档根的 `AgentPanel/UE/gametest-lua.json`（`look what=api` 的 `luaFns` 给出路径和已有函数）：`{"kind": "gametest-lua", "version": 1, "fns": [{"name": "库.名字", "params": ["a", "b"], "body": "return …", "note": "做什么、返回什么"}]}`。一组普通函数，**不许有类结构**（`setmetatable`、`__index`、`class(…)`、`function A:b()`），不许写文件。几份脚本都要用的 Lua 才放函数库，只用一次的写在节点里。直接改这个 JSON 加函数，改完 `validate`。
- `luafn` 的 `args` 按参数名给；Lua 代码节点里调函数库写 `fn["库.名字"](…)`。存盘、运行前面板把用到的函数写进步骤的 `lib`，**`lib` 不要手写**。
- **别改游戏的全局表**：代码节点里给已有全局表的字段赋值（`_SP.X = …`、`function _SP.Helper()`）会改到游戏本身，`validate` 报 `lua_global_write` 警告，运行时报告里 `globalsTouched` 列出改了哪些键。临时值用 `local`，要跨步骤传就 `return` 存进 `saveAs`。
- 用户的 UnLua 是二次开发版：Lua 里取游戏对象、调 C++ 的写法照项目里已有代码抄，不要套官方 UnLua 的 API。

## 用项目的 GM

- **执行 GM**：`{"action": "gm.run", "gm": {"kind": "cpp|lua|custom|macro|console", "name": …, "args": …}, "saveAs"?: …}`，`gm` 照 GM 页的条目写（C++ 带 `owner`，自定义 GM 的 `name` 是它的 id，宏是宏 id）。面板存盘、运行前按 GM 库展开成 `run` 步骤，**`run` 不要手写**。C++ GM、自定义 GM 的参数能写 `$变量` / `=表达式`；Lua、控制台的参数会拼进代码，只能写常量。
- 用户刚在 GM 页点过、想写进测试：`look what=gmRecent` 直接给出 `gm.run` 步骤，照抄就行。
- **附带 GM**：一步要在前后顺手跑 GM（发道具、打日志、截图）时挂 `hooks`：`{"before": [...], "after": [...], "fail": [...]}`，每项是一个 `gm.run`，可加 `once: true`（循环里只第一次）和 `onError: "fail"`（默认 `note`：出错只记一笔、报告标 `warn`、不算失败）。`after` / `fail` 里能用 `$ret` 拿到这一步 `saveAs` 的值。准备状态的主线步骤别藏进 hooks，写成正常步骤。

## 结合真实工作的写法

- **刚改的界面功能**（例：背包加了「一键出售」）：执行 GM 或对象调用发几件可售道具 → 记 `$gold0` 和背包列表的 `@:count` → 打开背包、点一键出售、确认 → `assert` 金币涨了、`@:count` 少了、`Log.Errors` 为空。
- **Lua 逻辑改动**（例：任务追踪改了排序）：`vars scope=lua module=…` 找存数据的表 → 用 GM 或对象调用造几条不同状态的任务（都没有时写 Lua 代码节点）→ 打开追踪栏 → `loop each: {"obj": "tracker", "part": "List"}` 逐条检查（条目在 `$item`，读 `prop($item, "@item#questId")`），`assert expr` 比较相邻两条。
- **引导、弹窗打断**：写全局守护，`when` 用 `@:onScreen` 的对象判断，`do` 调 `common/翻完引导` 或 `obj.close`；主流程照常写，不为它加分支。
- **翻页数不固定**：`loop until` + `max`，条件挑「最后一页才出现 / 才可点」的部件状态或 Lua 字段（`@#isLast`），别写死次数。
- **列表里找某一条**：写条目引用 `{"class": 条目类, "in": {"obj": 界面, "part": "List"}, "ident": [{"prop": "@item.ItemId", "op": "eq", "value": 1001}]}`，不按第几个找；字段从 `props`（条目类、条目数据那一组）里挑。
- **切地图、加载**：`api Wait.Loading` 或 `obj.wait` / `wait until=cond`，不写固定秒数。
- **随机结果**（抽卡、掉落）：开头 `api Random.Seed`，或用 GM / 对象调用把结果固定；检查只看「数量对、类型在范围内」，不比具体值。
- **多端**（服务器 + 客户端）：同步属性在服务器读改（引用写 `client: "server"`），界面在客户端看。

## 用日志和快照点分析代码

只看事件数对不对，测不出代码走的路对不对。每次跑都要对照代码：

1. **跑之前打点**：按「排正常流程」里写的「每一步触发哪个函数」，在入口、状态切换、判定、结算这些关键函数和分支上加 Lua 快照点：`ue_lua action=snap file=<文件或模块名> line=<行> hits=<次数>`（不暂停游戏，命中时记局部变量和调用栈）。C++ 用 `ue_vs_breakpoints action=add` 带 `message` 的日志断点（不停下），要停下看现场再用普通断点（见 ue-runtime-debug 技能）。
2. **跑完看记录**：`ue_lua action=snap id=<快照点>` 看每次命中的局部变量和调用栈，`ue_log action=tail pie=true` 看这次 PIE 的日志（Lua 报错、Warning、项目自己打的日志）。
3. **写结论**：每个测试点写「实际调用顺序 + 关键值」和模块文档的时序比对：对的写「符合」，不对的写现象、快照点或日志原文，判断是功能 bug 还是配置问题。没命中的快照点说明那段代码没走到，要查前一步为什么没触发。
4. **收尾**：撤掉自己加的快照点（`ue_lua action=snap remove=true`）和 VS 断点，别留给用户。

## 断言实际状态，不靠日志猜

- **位置**：摆位、传送、走到某处后用条件 `{"at": {"obj": 引用, "point": [x, y, z], "tol": 10}}` 断言对象实际在哪（默认按胶囊底部比，`base: "center"` 按原点，`axes: "xy"` 不比高度）。引用命中多个时报告列出每个的位置和距离，照着确认是哪个。失败证据里 `players` 是玩家角色当时的坐标，`object.location` 是用到的对象的坐标。
- **事件发生过**：`{"action": "events.watch", "obj": 引用或 "@sub.X", "events": ["OnQuestFinished"], "as": "quest"}` 从这一步开始记委托触发；Lua 里的事件用 `"log": ["日志里的一段文字"]` 按日志记（日志行里**包含**这段文字就记一次，不分大小写、不是正则；`obj` + `events` 和 `log` 可以一起写，记到同一个 `as`）；`@events.<as>` 是 `{count, seq, counts: {事件名: 次数}, last}`，`seq` 是按发生顺序的事件名（日志记的名字是那段文字），断言顺序写 `"Ready" in @events.evs.seq`。之后 `{"value": "@events.quest.count", "gte": 1}` 断言「这段逻辑真的跑了」，不去日志里翻。顺序、没发生过、次数用 `events.expect`（`guide#一闪而过的状态：先录再触发`）。
- **Lua 表上的方法**：表达式里 `@luaMod.Game.Cheers.CheersMgr.Inst:GetState()` 用冒号，把前面的表当 self 传（只读的函数才写进条件）。
- **只是查一下此刻的状态**（不进脚本）：用 `ue_lua action=eval`，不要为了看一个值跑 `step`。
- `wait until=cond` 等的模块、函数、变量根本不存在时，游戏跑了 10 秒还这样就直接失败（`等不到：…多半是名字写错或没注册`）：先 `ue_lua eval` 看实际叫什么再改；确实要等更久写 `failFast: 秒数`。

## 一闪而过的状态：先录再触发

轮询的 `wait` / `obj.wait` / `assert` 只看**此刻**：两秒的开杯动画、只停一两帧的中间状态，常在步间隔和稳住的那几百毫秒里过去，报告只说「超时」。这时**不要加大 `timeoutMs`**（越等越错过），改成录像带：

1. **触发之前** `events.watch` 挂上（一直录到运行结束）。来源按能拿到的选：
   - 状态在 Lua 变量里：`"track": [{"name": "phase", "value": "@luaMod.Game.Clink.ClinkMgr.Phase"}]`，每帧读、变了记 `{from, to}`，一帧的状态也记得到。
   - 状态切换在 Lua 函数里：`"luaFn": ["Game.Clink.ClinkMgr:OnRaise"]`，每调一次记一条（不改游戏的 Lua 文件）。
   - 蓝图事件分发器、动态多播委托：`"obj": 引用, "events": ["OnQuestFinished"]`。
   - 只在日志里有：`"log": [{"has": "ClinkState", "name": "State", "fields": "kv"}]`，把行里的 `键=值` 拆进 `data`。
2. **触发**（点按钮、调接口）。
3. **`events.wait`** 从录像带里找：`{"action": "events.wait", "watch": "clink", "name": "phase", "match": "@e.data.to == 'Opening'"}`。等待开始前已经记下的也算，马上成功；回包 `earlyMs` 说明它比这一步开始早了多少（不录就错过了）。几件事按顺序写 `seq`。
4. **断言**发生过什么用 `events.expect`：`seq`（按顺序发生过）、`none`（一条都没发生过）、`count`（次数）。
5. **要在它出现时马上操作**（开杯时碰杯）：守护写 `on` 代替 `when`：`{"on": {"event": "clink", "name": "phase", "match": "@e.data.to == 'Opening'"}, "do": [...]}`，每条事件触发一次，守护生效前记下的也算。

- 默认每次 `events.wait` 等到后把游标移到那条，下一次从它之后找；同一条要给后面再用写 `consume: false`，要从某一步开始找写 `from: "step:<id>"`，整卷找写 `from: "start"`。
- 报告的「录像带」一行能展开看每条事件的时间、名字、所在步骤和数据；整卷在 `events/<as>.jsonl`。等不到时先看这里：要的那条来没来、什么时候来的。
- 失败类别 `missed_transient`：轮询等待没等到、但录像带里出现过要的值，或要等的事件在这次不看的那段里。照 `triage.next` 改成 `events.wait` / 调 `from`，不改超时。

## 失败了怎么判断

| 现象                                               | 多半是                                                       | 怎么改                                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ref_not_found` / 等对象超时，截图里界面根本没打开 | 前一步没触发（按钮绑定、条件不满足）                         | 看前一步的 `payload` 和日志；是功能问题就报给用户                                                                                                                                                                       |
| 截图里界面开着，但 `ref_not_found`                 | 类名或标识写错、条目的 `in` 不对                             | `props` 看实际的值，`payload.ref.candidates` 看候选；标识值不对就改值，类不对就照 `widgets` / `inspect` 改                                                                                                              |
| `part_missing`                                     | 部件名写错、部件在嵌套 WBP 里                                | `widgets` 重读，嵌套用 `Header.BtnClose`                                                                                                                                                                                |
| `ref_ambiguous`                                    | 标识不唯一                                                   | 照报错里的建议多加一个属性，或加 `near`                                                                                                                                                                                 |
| `op_type`                                          | `op` 和属性类型对不上                                        | 按 `props` 的 `kind` / `opsByKind` 换 `op`                                                                                                                                                                              |
| 条件时成时不成                                     | 界面刚打开数据还没刷                                         | 加大 `settleMs`；反面判断只在所在界面已在屏上时才算                                                                                                                                                                     |
| 很短的状态（几百毫秒）等不到、看到了下一步已经变了 | 节奏慢：步骤间在等步间隔、条件在稳住                         | 看报告每步的 `timing`（`delayMs` 步间隔、`settleMs` 稳住）找时间花在哪；读代码值的条件不用写 `settleMs`（默认 0）；还不够就在那一段的块上写 `"timeScale": 0.5` 放慢，**不要用 `console slomo`**（常常没执行、也不还原） |
| 被引导、公告挡住                                   | 缺守护                                                       | 加守护，不要加 `wait seconds`                                                                                                                                                                                           |
| `close_failed`                                     | `how` 里的方式都没关掉                                       | 看 `payload.close` 每种方式的结果，换一种或在 `closeRules` 定好                                                                                                                                                         |
| 断言实际值不对、日志里有 Error / Lua 报错          | 功能 bug                                                     | 给用户看证据（步骤、实际值、快照点记录、日志行、截图），说明判断                                                                                                                                                        |
| 交互没反应、对话没出现、选项点了不进玩法           | 前置配置缺失或不对                                           | 回头查前置清单那几项（表格行、剧情、状态蓝图），补齐、导表后直接重跑（预备段自动重开游戏）                                                                                                                              |
| 摆位、断言对的不是你以为的那个对象                 | 一个东西在游戏里可能对应不止一个 Actor（看业务怎么拆）       | 先 `ue_find` / `resolve` 把候选全列出来，按类和属性确认是哪个再写引用，不按第一个命中下结论                                                                                                                             |
| `wait` 报「等不到：…不存在」                       | 模块没 require、函数 / 字段名写错                            | `ue_lua eval` 看实际有什么，改名字；要等异步加载的写 `failFast: 秒数`                                                                                                                                                   |
| `outcome: "aborted"`（游戏被停止）                 | 跑的过程中 PIE 被停了                                        | 不是脚本的问题，不改脚本，直接重跑                                                                                                                                                                                      |
| 等状态超时，但手动看那个状态确实出现过             | 状态只停了一小会，在等待没看着时过去了（`missed_transient`） | 触发前 `events.watch`，改成 `events.wait`；要马上操作用守护 `on`，不加大 `timeoutMs`                                                                                                                                    |

报告里每一条结论都要有证据：哪一步、实际值、日志行或截图路径。不确定是 bug 还是脚本问题时说清楚还要确认什么。

## 录制「整理成流程」

录制出来的是一个 `group`（平铺步骤），引用已经是 v5 写法。整理时规则先找出这些模式，你在此基础上补充命名、提子脚本、挑条件：

- 同一个对象在好几步里出现 → 提进顶层 `objects` 起个名字；
- 连续按同一个键 / 点同一个按钮 N 次 → `loop until …`（条件挑循环后那一步的部件变得能点、或界面关掉），`max` 给 N 的 3 倍以上；
- 中途弹出又被关掉的界面 → 守护（全局的写进 `_settings.json`），`do` 用 `obj.close`；
- `skipIf` 带 `also` 的几步、「看情况点不同按钮」→ `if` / 按状态分支；
- 和已有脚本一样的一段 → `call` 那个脚本；
- 输入的固定值（账号、数量、Id）→ `params`。

结果是改动列表（`gametest-tidy` 代码块，格式见提示词），用户逐条勾选后才写回；步骤 `id` 不变，原录制备份成 `.json.bak`。

## 从 OpenSpec 规范写

工作流里 acceptance 标了 GameTest 的 Scenario 时：一个 Scenario 一份脚本，放场景根 `openspec/<change>/<Rn>-<场景短名>.json`，`tags` 写 `openspec`、`<change>`、`agent`；GIVEN 写成准备状态（`api` / `obj.call` / GM / `set`），WHEN 写成操作，THEN 每条至少一个判断；第一步 `note` 写需求和 Scenario 名（`title` 照样写短句），报告能对回规范。规范没写清的值先 `look` 查，查不到写进 `params` 并注明是猜的。通过后按上面第 9 步进回归。

## 旧脚本（v1–v4）

只认 v5，读到旧脚本报 `schema_old`，旧的路径写法报 `path_old` 并给出新写法，`_settings.json` 里的 `itemKeys` / `objectKeys` / `blockers` 报 `settings_old`。**不做迁移**，也不要只改版本号：按当前写法重写（`props` 给的 `prop` 就是新写法），重写完 `validate` + `run`。旧写法和新写法的对照在 UEKit `docs/game-test-history.md`（不随插件打包）。
