---
name: ue-gametest-verify
description: 用 GameTest 回归脚本验证 UE 的玩法、界面、C++ 或 Lua 改动：找覆盖这块代码的脚本、经授权卡问用户后照原样跑，按 report 的结论判断通过没有，不用 ue_lua 手搓调接口。脚本不默认跑：用户要「验证改动 / 确认功能没坏 / 跑一下测试」时用；要新写或大改脚本时再看 ue-gametest-authoring。
user-invocable: true
compatibility: 核心步骤用 UE 插件经面板提供的 ue_* 工具，离开面板基本用不了
metadata:
  agent-panel: panel-only
  agent-panel-tools: create_conversation,submit_merge,ue_console,ue_gametest,ue_get,ue_gm,ue_lua
---

# 用 GameTest 脚本验证改动

要确认功能对不对时，**有脚本就用脚本**。脚本是按正常游戏流程走一遍、每步有断言的完整验证；`ue_lua` 调一下接口、看个返回值只能说明「这个函数能调」，说明不了玩家那条流程通了。

## 不默认跑，也不默认问（用户 2026-12-05、2026-12-09 定）

GameTest 测试脚本**只在用户明确要求时跑**，UE 项目的验证默认到编译通过为止：

- 用户没要你在游戏里验证，就不跑、也不调 `run` 去问；改到被脚本 `covers` 写明覆盖的代码时，面板会提示有哪份脚本，收尾回复里写一句「改到的代码有回归脚本 X，要在游戏里验证就说一声」。
- 用户在 UE 插件设置里把「改完后问要不要跑 GameTest 脚本」开成「收尾前问一次」时，面板会在收尾前（子对话在评审修完、`submit_merge` 前）拦一次提醒你调 `run`，`run` 弹的授权卡就是那一问；用户不同意就不跑，不换工具绕过去。
- **子对话**：评审没修完就调 run 会被拦下；用户这一轮明确要你现在就跑时，用 `request_override` 请用户放行再调。
- 没写 `covers`、只按 `tags` 猜中的脚本，和示例脚本（tags 带 `sample`）都不算覆盖：别因为它们去跑或去问。

## 父对话不跑（用户 2026-12-03 定）

GameTest **在子对话里跑**，父对话（项目里的顶层对话）不跑：父对话里 `ue_gametest action=run` / `step` 会被拒。父对话要验证时，可以先 `look what=covers` 找出该跑哪份脚本，然后交给子对话——改这块代码的子对话还在就用 `send_to_conversation` 让它跑，没有就 `create_conversation` 开一个，写明 `ue_gametest action=run scenario=…` 和要看的结果。不要换 `ue_lua`、`ue_gm`、`ue_console` 在父对话里做同样的验证。用户没要求时父对话也不主动派人跑。子对话、派出的子任务、Bug 对话、工作流在用户同意后照下面的流程自己跑。

## 流程

1. **找脚本**：`ue_gametest action=look what=covers changed=[改过的文件，相对项目根]`，回覆盖这些文件的回归脚本（脚本顶层 `covers` 写的路径通配；没写 covers 的按 `tags` 里的模块名猜，标 `by: "tags"`，多半不相干，先看一眼脚本是不是测这块）。没找到再 `look what=scenarios query=<模块名>` 按名字找一遍。改代码时面板也会提示「改到的文件有回归脚本覆盖」，用它给的脚本。
2. **编译 / 重载**：C++ 先编译通过；Lua 改完 `ue_lua action=check` → `reload`。
3. **跑**（时机见上一节）：`ue_gametest action=run scenario=<脚本>`，弹卡用户同意后跑，`job` 等结果（工具里会等，不用自己反复调），完了 `report`。预备段会自己开游戏，不手动开 PIE、不手动准备状态。
4. **看结论**：只认 `report.succeeded`（`true` 才算通过）和 `outcome`：
   - `failed`：先看最前面的 `failures`（失败步骤、消息、`payload`），有 `fix` 先看它。判断是**功能 bug**（改代码再跑）还是**脚本过时**（功能按需求变了，用 `edit` 按步骤 id 改脚本，在交付里写明改了什么、为什么）。
   - `blocked`：预备没过、测试没开始。回包的 `next` 会说是「等得不够」还是「缺前置」，照它改；不改开始段、不在运行时改配置绕过。
   - `aborted`：游戏中途被停了，直接重跑。
   - `flaky` / 现场改过才过（`patched`）：不算通过，修好从头整份再跑。
5. **交付**：写清跑了哪份脚本、几次、`succeeded` 是什么；没通过就写失败步骤和判断。用户没同意、编辑器没开、跑不了时写明没跑、为什么、该跑哪份。

## 什么时候才用 ue_lua

- 脚本失败后在现场看某个值（`ue_get` 能读的先用 `ue_get`）。
- 排查一个函数为什么返回这个值：读值、打快照点（`ue_lua action=snap`）、看 `errors`。

**不要**：用 `ue_lua` 调业务接口（开界面、发协议、改数据）代替跑脚本；自己看返回值宣布「验证通过」；脚本跑挂了就换成手搓。改了覆盖文件后第一次这样调会被拦一次提醒。

## 没有脚本时

覆盖这块的脚本确实没有：用户要在游戏里验证时，按 `ue-gametest-authoring` 写一份（新场景 `edit op=scaffold`，带上 `covers`），跑通后放进 `regression/<模块>/`。临时验证一处小改动也优先写成脚本，而不是 `ue_lua` 拼代码——脚本能留下来下次接着用。用户没要求就不主动新写。

## 要用户先走到玩法点

脚本的「预备」段走不到（要用户账号、手动拿的道具、只有用户知道怎么进的界面）时，用 `request_user_action`（`collect.kind: confirm`）请用户进去，带上 `until` 让面板判断到没到：`{by: "ue", label: "到家装预览界面", pie: true, map: "地图名片段", all: [条件…]}`，条件写法和脚本里的统一条件一样（可以写成 `{label, cond}` 给卡片一个好认的名字），最多 12 条。全部成立时面板替用户点完成、把那一刻的地图和条件结果交给你；用户在卡片上点了「录一段给它」，完成时还会附上录下的场景文件（录成一个步骤段），照着把这段写进脚本的「预备」段，下次就不用再请用户了。

## 脚本里要准备状态

按顺序：项目已有的 GM（`gm.run`，脚本里优先用它，`ue_gm action=list` 看有哪些）→ 对象调用（`obj.call`）→ 最后才是 Lua 代码节点。不往游戏项目里加测试用的 Lua 文件或 C++ 接口。
