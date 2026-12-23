# agent-plugins · 开发约定

给在这个仓库里工作的 AI 编码助手和开发者看。`CLAUDE.md` 只引用本文件。

- 每个子目录是一个 [Agent 面板](https://github.com/fixcode-h/agent-panel) 插件的源码，插件的约定见 README.md 和面板的 ADR 0059（`docs/adr/0059-plugin-system.md`）。
- `wraps/` 不是插件，是面板「从 GitHub 链接包装…」用的社区配方（面板 ADR 0068），一个上游仓库一个 `<owner>__<repo>.json`，写法和审核要点见 `wraps/README.md`。
- 本仓库也作为子仓库挂在面板仓库的 `plugins/` 下。在面板里改插件时就在 `plugins/` 里改、提交、推本仓库的 `dev`，然后按需在面板那边提交新的子仓库指针（面板 CI 的插件检查按指针取）；`npm run panel` 会直接链接外层的面板。
- **先找能共用的，没有就做成能共用的**（用户 2026-11-23）：做需求前先查面板开放的模块（`sdk/host-modules.json`）、SDK 和面板的共用组件，有就直接用，不在插件里另写一份或照着抄一份（UE 插件以前仿写的菜单、分栏、树就是反例）；面板没有、别的插件也可能用的能力，先在面板做好并开放，再在插件里用。只有这个插件用的，也写成「接口 + 注册表」、能复用的形状。版本管理（p4 / git）、后台作业、缓存和文件监听、外部进程、本机偏好只走面板的统一入口。
- 插件只通过 `sdk/` 里的接口和面板打交道，不 import 面板源码。`sdk/` 是面板 `server/plugins/sdk.ts`、`web/src/plugins/sdk.ts`、`web/src/index.css` 主题块的副本，面板改了要同步。有 `.panel` 时 `npm run check` 会核对 `sdk/server.ts`、`sdk/host-modules.json` 和面板一致（`scripts/check-sdk.mjs`）。
- 面板插件接口 4 起，插件可以直接 import 面板开放的模块（清单 `sdk/host-modules.json`，面板 `shared/plugins/host-modules.json` 的副本）：插件目录照面板源码布局放文件（`web/src/…`、`server/…`、`shared/…`，`@/`、`@shared/` 别名和面板一致），插件里没有的文件构建时接到面板的那一份（`scripts/build.mjs` 的 `panelModules`）。清单外的模块不能用，要用先在面板加进清单。构建时把实际用到的开放模块写进产物 `plugin.json` 的 `hostModules`，面板安装时核对，旧面板缺模块会直接拒装并提示升级面板。这样的插件清单里 `api` 至少写 4（用到更新的接口就写对应的版本，例如 `video` 用了接口 6 的附件认领写 6），目录里放自己的 `tsconfig.json`（参照 `ui-design/`）：类型和单测从仓库根的 `.panel`（面板源码，`npm run panel` 准备，不进仓库）取，`npm test` 跑单测。
- **给 Agent 的 MCP 工具和面板动作必须写全说明**（面板插件接口 8，面板 ADR 0064）：新加或改工具时，`McpTool.guide` 写齐 `title`（几个字的显示名）、`summary`（作用，一句话）、`useWhen`（什么时候该用，写给模型看、具体到能直接照做）、`avoidWhen`（容易和别的工具混用时写清该改用哪个）、`group`；执行前会请用户确认的标 `confirms`，做了收不回的标 `irreversible`（只是徽标，不要为了显示「会改东西」去标 `effect: 'edit'`，那会让只读角色被面板守卫挡住）。面板动作写 `useWhen` / `avoidWhen`。插件还要提供 `catalog()`（服务的 `summary`、`attach`、`hint` 和工具定义），`tools(run)` 不挂时返回 `{ skip: 原因 }`，`run.dryRun` 时不起外部进程、不改数据。面板把 `useWhen` / `avoidWhen` 补在 description 后面交给 Agent，设置 →「MCP」也照它显示，缺了会标黄点。做法参照 `ue/server/tool-guides.ts`；UE 的冒烟测试会核对每个工具都有 `useWhen`。
- **MCP 工具不随手加**（面板 ADR 0067 `docs/adr/0067-mcp-tool-rules.md`）：加工具前先过准入四问——CLI 自带的读文件、跑命令做不到；并不进已有工具（同一对象的操作用一个工具加 `action`，一个工具不超过 10 个 action）；Agent 拿得到结果（结果只能在页面上看的做成按钮，不做成工具）；写得出具体的 `useWhen` / `avoidWhen`。工具名带插件前缀（`ue_`、`gptimage_`），工具定义（说明 + 参数 schema）不设字数上限（用户 2026-11-30），但说明只写 Agent 用得上的；返回默认不超过 4000 字，读结构的（蓝图、属性表）最多 12000 字且要能分页或过滤，日志和长内容写文件只回路径和条数，长任务马上返回编号。删掉或改名的工具让旧调用返回一句「改用哪个」的错误，不悄悄吞掉。
- **插件不往各 Agent（CLI）自己的目录写东西**（面板 ADR 0104，用户 2026-12-16：面板的内容只有面板启动的 Agent 用得到，面板外直接用 Codex / Claude Code 完全不受影响）：技能放插件包的 `skills/`（面板原地读、每轮带给 Agent），MCP 服务在清单里声明（面板启动时带），要装到面板外的 CLI 只走面板的入口（共用的「安装到 Agent」弹窗、SDK 的 `installCliMcp`，都是用户点了才装、面板记账）。源码里不写死 `~/.claude`、`~/.codex`、`~/.agents/skills` 这类目录，`npm run check` 会拦（`scripts/check-outside.mjs`）。
- **起外部进程必须接 `error` 事件**：起不来（没执行权限、要管理员权限、目录不在了、被杀毒软件拦下）时 Node 不抛异常，没人接的 `error` 会让整个面板退出、正在跑的对话全断（新一点的面板兜住了这一类，只弹一句提示，但说不清是哪件事失败了；旧面板照样退）。UE 插件里起不接输出的程序用 `ue/server/launch/start-process.ts` 的 `startProcess`（等起来了再返回，起不来抛「原因 + 怎么办」），别的 `spawn` 自己接 `child.on('error', …)`；`npm run check` 会拦（`scripts/check-spawn.mjs`）。
- **文件流也必须接 `error` 事件**：磁盘满、没权限、文件刚被别的程序换掉时错误发在流上，后果同上。`createWriteStream` 存进变量、马上接 `error`（告诉用户哪份文件没写成，别的照常）；读完再转的用 `node:stream` 的 `pipeline`，不用 `读流.pipe(…)`——读的那头出错不会传过去，读的人和外层的 try/catch 都接不到。同一个检查会拦。
- **用户的 JSON 文件读不出来要报错，不能当成空的**：放在项目里、团队共用的文件会有 git 合并冲突，当成空的读，下一次保存就把整份盖掉。UE 插件用 `ue/server/util.ts` 的 `readJson`（只有文件不存在才给默认值，坏了抛「哪个文件坏了、先修好」）；写之前先把现有的读通，读不通就不写；带版本号的，版本不认识也报错（`badVersion`）。只有本机缓存、运行状态、别的程序写的名片用 `readJsonLoose`。新加一种共用文件就在 `ue/server/json-stores.test.ts` 的 `STORES` 里加一行。
- 网页部分的 Tailwind 类名一律带插件自己的前缀（`index.css` 里 `prefix(…)`，例如 `bl:flex`）：不带前缀时插件样式里的 `.flex-col` 会盖掉面板的 `md:flex-row`，面板整页布局乱掉。
- 界面文案用 `t('中文原文')`，英文写进插件的 `locales/en.json`（`npm run check` 查漏翻）；发给 Agent 的提示词、注释不翻译。注释用中文，写「为什么」。
- 上游代码的副本只改接入的地方，改动记在旁边的 `VENDORED.md`。
- **UE 端的 C++（`ue/bridge/UELink/`）是 UEKit 插件库 [fixcode-h/UEKit](https://github.com/fixcode-h/UEKit) 里 UELink 发布版的副本**：C++ 改动去 UEKit 仓库的 `plugins/UELink` 做、发版，再 `node ue/scripts/sync-uelink.mjs [版本]` 换过来，不在这里改。
- **大文件和长函数只许变小**（`scripts/check-structure.mjs`，`npm run check` 会跑，基线在 `scripts/structure-caps.json`）：文件不超过 1200 行、函数不超过 300 行，已经超过的不许再变长。碰到上限就按功能拆：把职责完整的一块挪进新文件 / 新函数，共享的变量放进显式的上下文对象传进去，不删注释、不合并行凑数。变好了跑 `node scripts/check-structure.mjs --update` 收紧基线，不手改基线放宽。测试、词典、`sdk/` 和带 `VENDORED.md` 的上游副本不算。
- 凭据不进仓库。临时文件放 `.tmp/` 或系统临时目录。
- 提交前：`npm run check && npm run build && npm test`（`npm test` 自动找所有插件的 `*.test.ts`，CI 跑的也是它，不另写清单；平时只跑改到的：`npm test -- <id> <测试文件…>`），用面板「链接本机目录」装 `dist/<id>` 试一遍；改了版本号就同时改 `plugin.json` 和 `plugins.json`。
