---
name: ue-gametest-authoring
description: 给 UE 功能写、校验、跑和维护 GameTest 回放测试（v5 脚本：对象引用 + 部件、对象判断、块、表达式、守护、执行 GM、对象调用、节点内 Lua 和函数库）。新写脚本、改已有脚本、复现用户说的操作、把录制整理成带循环和分支的流程、补回归测试时使用；不用等用户录制，从项目代码直接写。只是验证改动、已经有覆盖这块的回归脚本时先用 ue-gametest-verify 跑现成的。
user-invocable: true
compatibility: 核心步骤用 UE 插件经面板提供的 ue_* 工具，离开面板基本用不了
metadata:
  agent-panel: panel-only
  agent-panel-tools: ue_call,ue_console,ue_gametest,ue_gm,ue_lua
---

# 写 GameTest 测试

**只是验证改动**：先 `look what=covers changed=[改过的文件]` 找现成的回归脚本跑（技能 `ue-gametest-verify`），有就不新写。

GameTest 是项目 `Plugins/` 里的 UEKit 扩展，在 PIE 或游戏进程里按 JSON 脚本操作界面、调函数、检查状态。脚本放在场景根（`look what=status` 的 `scenarioRoot`），格式是 **v5**（`schemaVersion: 5`）。这里只放核心流程和硬规则，**细节按需查**：

- **`ue_gametest action=look what=docs query=…`**：GameTest 文档、配方、写测试的做法都随 UE 插件打包，编辑器没开也能查。`query` 给词回最相关的几节；给小节 id 只回那一节；不给 query 回目录。
  - `recipe#…`：**可直接抄的片段**，写之前先查（`列表里点某一条`、`点弹窗里文字是「确定」的按钮`、`不定时弹出的界面`、`等到某个状态`、`同一时刻的几项检查合成一步`、`三段骨架`、`公共库：进地图并等就绪`、`收尾：先判断再退出`…）。
  - `guide#…`：写测试的做法（`三段怎么分`、`写紧凑：一个意图一个节点`、`公共库`、`收尾段，能连着重复跑`、`先补前置，再按正常流程测`、`什么时候调函数、什么时候走界面`、`用日志和快照点分析代码`、`失败了怎么判断`、`录制「整理成流程」`、`从 OpenSpec 规范写`）。
  - `ref#…` 对象引用和属性路径（以它为准），`script#…` 块、条件、表达式、守护，`test#…` 动作和运行配置。动作的字段清单 `look what=actions`。
- **不读 GameTest 插件源码**（项目 `Plugins/GameTest/Source` 是实现不是用法）。文档里查不到、或 `validate` 的报错和文档对不上：交付时写清是哪条写法、报了什么，交给用户，不绕开改写法。

## 一句话记住 v5

脚本里**只存「类 + 唯一标识」**，不存选择器字符串、运行时名字（`WBP_Item_C_12`）、序号：

- **对象引用**：`{"class": "WBP_Shop", "ident": [{"prop": "@.ShopId", "op": "eq", "value": 1001}]}`；`in` 写在哪找（`screen` / `world` / `lua`，可写数组，都不限写 `all`，省略按类推）；`class` 也能写 `lua:模块名`；常用的写进顶层 `objects` 起名，别处写名字 `"shop"`；`obj.find` 存下的写 `"$变量"`。
- **部件**：落在对象里某个控件上时 `{"obj": "shop", "part": "BtnBuy"}`，嵌套 WBP 用 `.`（`Header.BtnClose`）。落在控件上的动作写 `target: {obj, part}`，不把 `obj` 平铺在步骤上。
- **判断**：`{"obj": "shop", "prop": "@/TxtTitle:text", "op": "contains", "value": "杂货铺"}`。属性路径从 `@`（对象自己）或 `@item`（列表条目的数据对象）出发，每段一个符号：`/名字` 子控件或组件、`.名字` 反射属性、`.名字()` 取值函数、`#名字` Lua 字段、`:名字` 算出的状态（只在最后：`:exists` `:onScreen` `:text` `:count` `:checked`…）、`[0]` / `["键"]` 下标。
- **三段**：`setup`（预备：准备环境、检查前置）→ `steps`（开始：按正常游戏流程操作，最后检查）→ `teardown`（结束：收拾现场，能连着再跑）。

## 流程

0. **授权卡**：UE 项目的验证默认到编译为止。第一次 `run` / `step`、执行或保存 GM、开 PIE 时工具会弹授权卡请用户确认，**不用自己先问**；`look`、写脚本、`validate` 不弹。用户拒绝了就到编译为止，不换 `ue_lua` / `ue_console` / `ue_call` 绕过去。「UE 游戏内测试」工作流自带这个授权。
1. **弄清要测什么**：一句话写下「玩家做了什么之后，应该看到什么」。读改动的代码（C++、蓝图名、Lua）和模块文档的接入时序，找到入口界面、点击处理、改的数据在哪。
2. **排正常流程和前置清单，缺的先补**（`guide#先补前置，再按正常流程测`）。配置不齐时测出来的结果没有意义，先补齐、导表，再往下写。
3. **查**（不开游戏也行）：
   - `look what=library`：**先查本项目的公共库**（场景根 `common/`：进地图等加载完、登录、走到 NPC 旁交互…），有就 `call`。
   - `look what=screen`（游戏开着时）：此刻屏上的控件树（含列表条目和文字），`node=n12` 出这个控件的引用，照抄进脚本。
   - `look what=widgets asset=/Game/UI/WBP_Bag`：WBP 的控件树（部件名）；`look what=props class=WBP_Shop`：属性树，每项给能直接写的 `prop`、`kind`、当标识的推荐分 `score`，游戏开着时还有此刻的值和 `suggest`；界面绑了 Lua 加 `module=`。
   - `look what=vars`（字段和函数签名）、`look what=api query=…`（自带接口和面板的 Lua 函数库）、`ue_gm action=list source=custom`（项目的自定义 GM 和对象列表）。
4. **写**：
   - **新场景先出骨架**：`action=edit scenario=<模块>/<名字> edits=[{"op": "scaffold", "goal": "测背包使用道具"}]`，按三段生成：预备段接公共库里「进地图并等就绪」、结束段接「回主界面」（认不出时留待填的 mark，`setup` / `teardown` 可直接给库脚本路径），开始段留「待填」。再把待填的换成真实步骤。
   - **改已有场景用 `edit` 按步骤 `id` 改**：`insert`（`after` / `before` / `section`）、`set`（`fields`，值写 `null` 删字段）、`replace`、`remove`、`move`、`doc`（改 `objects`、`vars`、`params` 这些顶层字段）。改完自动校验，有错整份不写；不要为了改一两步把整份 JSON 重写一遍。
   - 每一步写 `title`（很短的一句中文说做什么）和 `note`（为什么这样做、判断的依据，一两句）。写之前先查对应的 `recipe#`，按下面「写简洁」和 `guide#写紧凑：一个意图一个节点` 写。
5. **打快照点**：跑之前在被测链路的关键函数上加 Lua 快照点或 C++ 日志断点（`guide#用日志和快照点分析代码`）。
6. **校验**：`action=validate scenario=…`（或 `script=` 整份 JSON）。错误按步骤 `id` 和错误码返回。**能机械改的错**（旧路径写法、字段名或 `$变量` 拼错、`obj` 平铺在步骤上、没写 `title`）回包里有 `fix.edits`，直接交给 `edit` 套上，或 `validate fix=true` 一次改好（回 `fixed` 列出改了什么，带 `review` 的再看一眼）。`style_*` 警告是写法建议，照提示改；确实不该改的在交付时写明理由。`offline: true` 说明编辑器没开、只查了结构，开着编辑器再校验一次。
7. **跑**：`action=run scenario=…`（可带 `params`），`job` 等进度（工具里等到有变化才返回，不用自己反复调），`report` 取报告。只跑一部分：`from` / `to`（`to=setup` 只跑预备）/ `through`。拿不准引用命中几个：`action=resolve refs=[{"ref": "shop"}]`。**交结果前自己再跑两遍**：`scenarios=[...]` 批量连着跑一次；再让上一份停在中途后紧接着跑下一份——两次都过才算过（`guide#收尾段，能连着重复跑`）。
8. **分析和改**：先对照快照点记录和日志，写出代码实际走了哪条路（通过了也要写）。再读失败步骤的 `payload.evidence`、`payload.cond`、`payload.ref`，有 `fix` 候选先看它。判断是**功能 bug** 还是**脚本写错**（`guide#失败了怎么判断`）：功能 bug 告诉用户、按要求改代码；脚本问题改脚本再跑。`outcome: "blocked"` 是前置不满足、测试没开始：回去补前置再跑，不改开始段。
9. **进回归**：通过后放进 `regression/<模块>/`，`tags` 写模块名、`regression` 和 `agent`，顶层写 `covers`（这份脚本覆盖的代码和配置，相对项目根的路径通配，如 `["**/Clink/**", "Source/Game/Clink*.cpp"]`）：以后改到这些文件，面板会提示跑这份脚本。交付时说清：脚本路径、验证了什么、跑了几次、结果。

**不要**让用户去录制、去点界面；能从代码写就自己写。

## 写简洁

脚本是给人看、给下一个 Agent 接着用的，越短越好维护。`validate` 的 `style_*` 警告会指出下面这些：

1. **等一个值用 `wait until=cond`**：`{"action": "wait", "until": "cond", "cond": {"obj": "cg", "prop": "@#State", "equals": 2}, "timeoutMs": 10000}`（`cg` 是 `objects` 里的 `{"lua": "@luaG.…"}`）。不写「`loop` + Lua 节点读值 + 存变量」的轮询（`style_loop_poll`）：loop 没写 `gapMs` 时每帧一轮，`max` 是轮数不是时间，180 轮可能只撑几秒。
2. **Lua 节点不超过 10 行**（`style_lua_long`）：取对象写进 `objects`（`{"lua": "路径"}`），读值写进条件，调函数用 `obj.call`；剩下确实要写的放函数库（`luafn`），节点里只调它。不在 Lua 里存全局变量（`_G.xxx`）在步骤间传值，用 `saveAs` / `vars`。
3. **准备状态先用 GM**：项目已有的 GM（`gm.run`）能做到的不写 Lua。
4. **note 一两句**（`style_note_long`，超过 120 字报）：只写这一步为什么这样做；实测经过、版本差异、踩坑写进提交说明或场景根 README。
5. **重复的准备提进公共库**（`common/`）或 `setup`，不在每份脚本里复制。
6. **回归脚本写 `covers`**（`style_no_covers`）。

## 准备状态的顺序

执行 GM（`gm.run`，项目已有的 GM）→ 对象调用（`obj.call` / `obj.do`，调项目实际的业务接口）→ 都不行才写 Lua 代码节点（`lua`）或函数库函数（`luafn`）。走得了界面的流程走界面（`guide#什么时候调函数、什么时候走界面`）。游戏（PIE）由 GameTest 管：预备段自动开，普通测试不写 `pie.start`。

## 不许做的事

- 不往游戏项目里加测试 Lua 文件、不存成 `.lua`、不为测试写 C++ 接口；Lua 只写在节点里或面板的函数库里（不许有类结构）。项目测试接口（`项目.…`）不认了，不写。
- 不用 `ue_lua` / 控制台临时拼代码代替脚本里的节点；不用表达式调会改状态的函数。
- 不用 `disabled`、`onFail: continue`、放宽断言、删掉检查、改成 `many: "first"` 来让失败「通过」。跑不过就报告。
- 不在对象调用、Lua 或脚本里直接调被测链路上的函数、替玩家操作、运行时改配置来绕开缺的前置配置；缺什么先补什么。
- 不写固定等待（`wait seconds`）代替条件；`click` 本身会等部件可点。
- 等一闪而过的状态（动画中、切换中这类只停一会的）不用轮询的 `wait`、不加大 `timeoutMs`：触发前 `events.watch` 录下来，再 `events.wait` 从录像带里找，要马上操作用守护 `on`（`guide#一闪而过的状态：先录再触发`）。失败类别是 `missed_transient` 时同样照这个改。
- 普通测试不手写 `pie.start`，不在 run 前后自己停开 PIE；跑着的时候不停 PIE。
- 每份测试脚本顶层写测试地图 `"pie": {"map": "/Game/…"}`：跑之前 GameTest 自己检查编辑器开的是不是这张图、不是就打开（`guide#游戏（PIE）由 GameTest 管`）。不知道是哪张先问用户。
- 断言写实际要的值（数量、状态、金额），不只断言「界面打开了」「调用没报错」；能从界面走的流程不直接调接口绕过界面。
- 不把准备环境、前置检查写进开始段；前置检测不过时不在脚本里绕过去。
- 不把同一时刻的几项检查拆成一项一个节点，不把准备步骤复制粘贴进每份脚本（提进公共库或 `setup`）。
- 不写 v4 以前的写法（选择器字符串、`invoke`、`find`、`widget.close` / `widget.call`、`text(sel)`、`@self.X`、`@部件.X`），旧脚本按当前写法重写，不只改版本号（`guide#旧脚本`）。
- 改已有场景不整份重写 JSON，用 `edit` 按 id 改。不改别人录的段、别人写的脚本的行为（只在整理、修复时改，并说明改了什么）；不删别人的回归脚本。
- 不编类名、部件名、属性路径、接口名：都从 `widgets` / `props` / `vars` / `api` / `screen` 的返回里抄。
