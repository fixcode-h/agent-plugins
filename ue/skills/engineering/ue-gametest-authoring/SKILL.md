---
name: ue-gametest-authoring
description: 在 UE 项目里用 GameTest 脚本验证玩法和界面：找覆盖改动的回归脚本照原样跑、按报告判断通过没有；没有现成的就从项目代码直接新写、改、校验一份，或把录制整理成带循环和分支的流程。只在用户明确要求在游戏里验证、复现操作、写或改测试脚本时用，没要求不跑也不问；项目要装 GameTest 插件。
user-invocable: true
compatibility: 要接上 UE 插件的 ue_* 工具，项目里还要装 GameTest 插件
metadata:
  agent-panel: needs-tools
  agent-panel-tools: ue_call,ue_console,ue_gametest,ue_get,ue_gm,ue_lua
---

# GameTest：在游戏里验证

GameTest 是项目 `Plugins/` 里的 UEKit 扩展，在 PIE 或游戏进程里按 JSON 脚本操作界面、调函数、检查状态。脚本放在场景根（`ue_gametest action=look what=status` 的 `scenarioRoot`），格式是 **v5**（`schemaVersion: 5`）。没有 `ue_gametest` 工具多半是项目没装 GameTest：告诉用户要先装，不换别的办法代替。

## 什么时候跑

- **只在用户明确要求在游戏里验证时跑**。没要求就不 `run`、也不问要不要跑，UE 项目的验证到编译通过为止；改到有回归脚本覆盖的代码时，收尾回复里提一句「改到的代码有回归脚本 X，要在游戏里验证就说一声」。
- 用户要求了：先找现成的脚本跑，没有才新写。脚本照正常游戏流程走一遍、每步有断言；`ue_lua` 调一下接口、看个返回值只说明函数能调，不算验证。
- `run` 要用户确认时，用户不同意就到编译为止，不换 `ue_lua` / `ue_console` / `ue_call` 绕过去。

## 跑现成的脚本

1. **找**：`look what=covers changed=[改过的文件，相对项目根]` 回覆盖这些文件的脚本。标 `by: "tags"` 的是按模块名猜的，多半不相干，先看一眼是不是测这块；`tags` 带 `sample` 的是示例，都不算覆盖。没找到再 `look what=scenarios query=<模块名>` 找一遍。
2. **编译 / 重载**：C++ 先编译通过；Lua 改完 `ue_lua action=check` → `reload`。
3. **跑**：`action=run scenario=<脚本>` → `job` 等结果（工具里等到有变化才返回，不用反复调）→ `report`。预备段自己开游戏，不手动开 PIE、不手动准备状态，跑着的时候不停 PIE。
4. **看结论**：只认 `report.succeeded`，`true` 才算通过。
   - `failed`：先看 `failures`（失败步骤、消息、`payload`）和 `fix` 候选。判断是**功能 bug**（告诉用户、按要求改代码再跑）还是**脚本过时**（需求变了，用 `edit` 改脚本，交付时写明改了什么、为什么），证据看 `payload.evidence` / `cond` / `ref`，见 `guide#失败了怎么判断`。失败会停在现场，改好那一步可以 `run resume=true` 在现场重做、接着看，最后仍要从头整份跑过。
   - `blocked`：前置不满足、测试没开始。照回包的 `next` 补前置，不改开始段、不在运行时改配置绕过。
   - `aborted`：中途被停了，直接重跑。`flaky`、现场改过才过（`patched`）不算通过，修好从头再跑。
5. **交付**：跑了哪份脚本、几次、`succeeded` 是什么；没通过写失败步骤和判断。编辑器没开、用户没同意、跑不了时写明没跑、为什么、该跑哪份。

`ue_lua` 只用来查原因：失败后在现场看值（`ue_get` 能读的先用它）、打快照点（`action=snap`）、看 `errors`。

## 写法先查，不凭记忆

- **`action=look what=docs query=…`**：文档随 UE 插件打包，编辑器没开也能查。给词回最相关的几节，给小节 id 只回那一节，不给 query 回目录。
  - `recipe#…` 可直接抄的片段，写之前先查（`列表里点某一条`、`点弹窗里文字是「确定」的按钮`、`不定时弹出的界面`、`等到某个状态`、`三段骨架`、`公共库：进地图并等就绪`、`收尾：先判断再退出`……）；`guide#…` 写测试的做法；`ref#…` 对象引用和属性路径；`script#…` 块、条件、表达式、守护；`test#…` 动作和运行配置。动作的字段清单 `look what=actions`。
- 不读 GameTest 插件源码。文档查不到、或 `validate` 的报错和文档对不上：交付时写清是哪条写法、报了什么，不绕开改写法。

脚本里**只存「类 + 唯一标识」**，不存选择器字符串、运行时名字（`WBP_Item_C_12`）、序号：

- **对象引用**：`{"class": "WBP_Shop", "ident": [{"prop": "@.ShopId", "op": "eq", "value": 1001}]}`；`in` 写在哪找（`screen` / `world` / `lua`，都不限写 `all`，省略按类推）；`class` 也能写 `lua:模块名`；常用的写进顶层 `objects` 起名，别处写名字 `"shop"`；`obj.find` 存下的写 `"$变量"`。
- **部件**：`{"obj": "shop", "part": "BtnBuy"}`，嵌套 WBP 用 `.`（`Header.BtnClose`）。落在控件上的动作写 `target: {obj, part}`，不把 `obj` 平铺在步骤上。
- **判断**：`{"obj": "shop", "prop": "@/TxtTitle:text", "op": "contains", "value": "杂货铺"}`。属性路径从 `@`（对象自己）或 `@item`（列表条目的数据对象）出发：`/名字` 子控件或组件、`.名字` 反射属性、`.名字()` 取值函数、`#名字` Lua 字段、`:名字` 算出的状态（只在最后：`:exists` `:onScreen` `:text` `:count`…）、`[0]` / `["键"]` 下标。
- **三段**：`setup`（准备环境、检查前置，不写进开始段）→ `steps`（按正常游戏流程操作，最后检查）→ `teardown`（收拾现场，能连着再跑）。

## 新写或改脚本

不让用户去录制、去点界面，能从代码写就自己写。

1. **弄清要测什么**：一句话写下「玩家做了什么之后，应该看到什么」。读改动的代码和模块文档，找到入口界面、点击处理、改的数据在哪。
2. **排正常流程和前置清单，缺的先补**（`guide#先补前置，再按正常流程测`）：配置不齐时测出来的结果没有意义，先补齐、导表再往下写。
3. **查**（多数不用开游戏）：`look what=library` 先看本项目公共库（场景根 `common/`：进地图等加载完、登录、走到 NPC 旁…），有就 `call`；`what=screen` 此刻屏上的控件树，`node=n12` 出引用照抄；`what=widgets asset=…` 部件名；`what=props class=…` 属性树和当标识的推荐分 `score`（绑了 Lua 加 `module=`）；`what=vars` 字段和函数签名；`what=api query=…` 自带接口和 Lua 函数库；`ue_gm action=list source=custom` 项目的自定义 GM 和对象列表。
4. **写**：
   - 新场景先出骨架：`action=edit scenario=<模块>/<名字> edits=[{"op": "scaffold", "goal": "测背包使用道具"}]`，再把待填的换成真实步骤。
   - 改已有场景用 `edit` 按步骤 `id` 改（`insert` / `set` / `replace` / `remove` / `move` / `doc`），改完自动校验、有错整份不写。不整份重写 JSON。
   - 每步写 `title`（很短的一句中文）和 `note`（为什么这样做，一两句）。写简洁：等一个值用 `wait until=cond` 加 `timeoutMs`，不写 `loop` 轮询；Lua 节点不超过 10 行；同一时刻的几项检查合成一步；重复的准备提进 `common/`（`guide#写简洁`、`guide#写紧凑：一个意图一个节点`）。
   - 顶层写测试地图 `"pie": {"map": "/Game/…"}`，跑之前会自己打开；不知道是哪张先问用户。普通测试不写 `pie.start`（`guide#游戏（PIE）由 GameTest 管`）。
5. **打快照点**：跑之前在被测链路的关键函数上加 Lua 快照点或 C++ 日志断点（`guide#用日志和快照点分析代码`），跑完撤掉。
6. **校验**：`action=validate scenario=…`。能机械改的错带 `fix.edits`，交给 `edit` 套上，或 `validate fix=true` 一次改好。`style_*` 警告照提示改，不该改的交付时写理由。`offline: true` 只查了结构，开着编辑器再校验一次。
7. **跑和分析**：同上一节；只跑一部分用 `from` / `to` / `through`，拿不准引用命中几个用 `action=resolve`。对照快照点和日志写出代码实际走了哪条路，通过了也写。**交结果前再跑两遍**：`scenarios=[...]` 批量连着跑一次；让上一份停在中途后紧接着跑下一份，都过才算过（`guide#收尾段，能连着重复跑`）。
8. **进回归**：放进 `regression/<模块>/`，`tags` 写模块名、`regression` 和 `agent`，顶层写 `covers`（覆盖的代码和配置，相对项目根的通配，如 `["**/Clink/**", "Source/Game/Clink*.cpp"]`）。临时验证一处小改动也写成脚本，下次接着用。

**准备状态的顺序**：项目已有的 GM（`gm.run`）→ 对象调用（`obj.call` / `obj.do`，调项目实际的业务接口）→ 都不行才写 Lua 节点（`lua`）或函数库函数（`luafn`）。走得了界面的流程走界面（`guide#什么时候调函数、什么时候走界面`）。

## 不许做的事

- **绝不往游戏项目里加测试用的 Lua 文件**，任何地方都不存成 `.lua`，也不为测试写 C++ 接口。Lua 只写在脚本的节点里或函数库里（一组普通函数，不许有类结构），可以 `require` 项目已有的模块。
- 不用 `disabled`、`onFail: continue`、放宽断言、删检查、改成 `many: "first"` 让失败「通过」，跑不过就如实报告。
- 不在对象调用、Lua 或脚本里直接调被测链路上的函数、替玩家操作、运行时改配置来绕开缺的前置。
- 不写固定等待（`wait seconds`）代替条件；`click` 本身会等部件可点。等一闪而过的状态不加大 `timeoutMs`：触发前 `events.watch` 录下来，再 `events.wait`（`guide#一闪而过的状态：先录再触发`），失败类别是 `missed_transient` 时同样照这个改。
- 不用 `ue_lua` / 控制台临时拼代码代替脚本里的节点，不用表达式调会改状态的函数，不在 Lua 里存全局变量传值（用 `saveAs` / `vars`）。
- 断言写实际要的值（数量、状态、金额），不只断言「界面打开了」「调用没报错」。
- 不写 v4 以前的写法（选择器字符串、`invoke`、`find`、`widget.*`、`text(sel)`），旧脚本按当前写法重写，不只改版本号（`guide#旧脚本`）。
- 不改别人录的段、别人写的脚本的行为（只在整理、修复时改，并说明改了什么），不删别人的回归脚本。
- 类名、部件名、属性路径、接口名都从工具的返回里抄，不编。
