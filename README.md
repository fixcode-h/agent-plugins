# Agent 面板插件

[Agent 面板](https://github.com/fixcode-h/agent-panel) 的插件仓库，也是面板默认的插件市场：面板「设置 → 插件」读这里的 `plugins.json`，
按里面写的 Release 附件下载插件包安装。

| 插件                     | 说明                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [UE](ue/)                | 按项目连接运行中的 UE 5.4+：控制台、GM、找 Actor、读改运行时属性、DataTable 和资源（编辑器没开也能读）、日志；带 UE 端桥接插件              |
| [UI 设计](ui-design/)    | 用对话设计游戏界面和网页：控件树、原画、切图和还原、标注、版本、导出；原来是面板自带的「设计」模式                                          |
| [视频截帧](video/)       | 视频拖进输入框截帧：手动 / 自动截帧、选段、标注、去重、画面增强，发送时换成帧图片；Agent 也能自己截帧；原来是面板自带的视频截帧             |
| [表格](tables/)          | 游戏配置表（xlsx / CSV）的浏览、搜索、在线改格子、结构检查、版本差异、跨项目对比；Agent 能按主键查改，评审按格子比；原来是面板自带的表格页  |
| [GPT 生图](gpt-image/)   | 借浏览器里已登录的 ChatGPT 网页生图、改图：Agent 按需求单出图（单张、批量、并发）、局部修改、去背景；一键装配套浏览器扩展；带技能 gpt-image |

## 插件是什么

插件是一个自包含的包（面板 ADR 0059），装在面板数据目录的 `plugins/<id>/`，删掉不影响面板：

- `plugin.json`：清单。名字、版本、参数（在插件页上生成表单）、技能触发说明、角色、工作流、MCP 服务名、工具显示名、入口；
- `server/index.js`：服务端入口，默认导出 `activate(ctx)`，返回插件接口（`fetch`）、每轮对话挂哪些 MCP 工具（`tools`）、参数变化（`onConfig`）、状态和停止；
- `web/index.js`、`web/index.css`：网页入口，默认导出 `activate(host)`，返回图标栏里的整页、对话右栏页签、插件页状态面板；
- `skills/<分类>/<名字>/`、`locales/en.json` 和插件自己的资源。

平时只有干活的对话用得上、说明又长的 MCP 工具，在 `McpTool` 上写 `deferFor: ['coordinate']`：协调器（只分派子对话的父对话）里不直接列出，收进面板的 more_tools，要用时照样能调；用法说明按 `run.parentMode` 换一份，别叫协调器直接调收起来的工具。参照 `ue/server/coordinator.ts`。旧面板不认这两个字段，全部直接列出。

要让面板外的 Claude Code、Codex 也能用一个工具（面板 ADR 0114），三处一起写：工具（或面板动作）上的 `external`（归哪一行权限、离不离得开项目、对外的说明；`catalog()` 里的定义也要带），清单 `mount.tools` 里归进一组，清单 `mount.perms` 里有它那一行。执行中要确认的，`PluginConfirm.perm` 写同一行；必须每次单独问的不写。外面没有对话：先看 `run.origin`，不要拿 `taskId` 去读对话。旧面板忽略这些字段，不用为它升 `api`。参照 `ue/server/external/`、`tables/server/external.ts`。

接口的类型在 `sdk/`（面板 `server/plugins/sdk.ts`、`web/src/plugins/sdk.ts` 的副本；`sdk/reconnect.ts` 是本仓库自己的：推送断过又连上时补取一次）。网页部分和面板共用 React：
构建时把 `react` 系的 import 换成面板放在 `globalThis.__agentPanel` 上的那一份；样式只出用到的 Tailwind 工具类，颜色用面板的主题变量（`sdk/theme.css`）。
类名要带插件自己的前缀（UE 插件是 `ue:`，写成 `ue:flex`、`ue:md:flex-row`）：插件样式表在面板之后加载，不带前缀的同名类会盖掉面板的响应式类，把面板的布局弄乱。构建时会检查：`index.css` 要写 `prefix(<前缀>)`，产物里的类只能是 `<前缀>:…` 或插件自己写的 `<前缀>-…`，不然构建失败。

## 开发

```bash
npm install
npm run check                 # 类型检查、漏翻检查、plugins.json 和各插件对得上；有 .panel 时再核对 sdk/ 副本、UE 手写的面板模块声明和面板一致
npm run build                 # 所有插件 → dist/<id>/ 和 dist/<id>-<版本>.zip
npm run build -- ue           # 只构建一个
npm run panel                 # 准备 .panel（面板源码）：所有插件的单测、ui-design 这类照面板源码布局放文件的插件的类型检查要用
npm test                      # 所有插件的单测：自动找 *.test.ts，新加的不用登记；npm test -- ue 只跑一个插件，后面还可以跟测试文件
```

在面板「设置 → 插件 → 其他来源」里选「链接本机目录」，填 `dist/<id>` 就能直接试；改完重新构建，在插件页关掉再打开即可。
也可以把 `dist/<id>-<版本>.zip` 用「从压缩包安装」装上。

## 发布

推到 `main` 后 GitHub Actions（`.github/workflows/release.yml`）检查、构建，每个插件的包发到 Release：标签 `<id>-v<版本>`，附件 `<id>-<版本>.zip` 和校验文件 `<id>-<版本>.zip.sha256`（面板下载后核对，对不上不装）。
同一版本号的 Release 已经有了时不覆盖：内容一样就跳过，内容变了只出警告，要发布就升版本号。
要让用户收到新版本，同时改插件的 `plugin.json` 和根上 `plugins.json` 里的版本号（`npm run check` 会核对）。

## 市场里的包装配方

`wraps/` 里的配方（面板「从 GitHub 链接包装…」用，见 [wraps/README.md](wraps/README.md)）想让用户在插件页直接看到的，在 `plugins.json` 的 `wraps` 数组里加一项（`repo`、`id`、`name`、`description`、`icon`、`homepage`，`id` 和 `name` 和配方一致）。
面板把它列在「可安装」里、标「包装」，点安装走包装预览；它没有版本号、不参加检查更新。旧面板只读 `plugins`，看不到这一组。现在列着 Archify（诊断报告的「架构页」用它画）。

## 新增插件

1. 新建 `<id>/`，写 `plugin.json`（`id` 和目录名一致，`api` 写面板的插件接口版本），按需要加 `server/index.ts`、`web/index.tsx`、`web/index.css`、`skills/`、`locales/en.json`；
2. 有特别的资源要放进包里，写 `<id>/build.mjs` 导出 `extra(out)`；
3. 在 `plugins.json` 里加一项；
4. `npm run check && npm run build`，链接 `dist/<id>` 到面板试装、试删除（删除后面板要照常工作）。

界面文案用 `t('中文原文')`，英文写进 `locales/en.json`；发给 Agent 的提示词不翻译。
