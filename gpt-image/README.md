# GPT 生图

借用浏览器里已登录的 ChatGPT 网页（GPT 生图）生图、改图，不用 API。改自 ChatGPT Image Bridge：原来是单独的 stdio MCP 进程 + 浏览器拉起的本机服务，
搬进面板后本机服务跑在面板进程里，工具由面板挂进对话，UI 设计这类插件出图也经面板的网页生图提供方注册表（`server/image-gen/providers.ts`）走它。

```
Agent ──面板 MCP── gptimage_* 工具 ─┐
UI 设计插件 ──imageProvider('gpt-image' / 'gemini')─┤→ 插件的本机服务（127.0.0.1:17871，面板进程里）──WebSocket──浏览器扩展── chatgpt.com / gemini.google.com 页签
```

生图只用这一个插件（用户 2026-12-10 定）：插件登记两个网页生图提供方，`gpt-image`（ChatGPT 网页，能带参考图、接着对话、在原图上改）和
`gemini`（Gemini 网页，2026-12-10 从面板自带扩展搬进来：`extension/gemini.js` + `gemini-content.js`，一次一张排队出，只按文字描述、不带参考图）。
UI 设计在图片来源里选哪个就走哪个；面板的本机 ComfyUI、Codex 图片 CLI 和面板扩展的 Gemini 标签页都删了。

## 用法

1. 设置 → 插件 → GPT 生图：点「安装到 Chrome / Edge」。面板打开扩展管理页、在文件管理器里选中扩展文件夹、把路径复制到剪贴板；
   打开「开发者模式」，点「加载已解压的扩展程序」选它（或把文件夹拖进页面）。扩展文件夹在插件数据目录里，路径一直不变，以后插件升级时扩展自己重新加载。
2. 打开 chatgpt.com 并登录。扩展图标显示 ON 就是连上了。
3. 在对话里让 Agent 画图：它按技能 `gpt-image` 写需求单，调 `gptimage_generate`（单张、`items` 批量、`parallel` 并发）、`gptimage_edit`（局部修改、去背景），
   出错时调 `gptimage_status` 查原因。进度实时显示在工具那一行，图片默认存到对话目录的 `images/`，卡片上直接看缩略图。
4. 自带两个技能：`gpt-image`（需求单、提示词规范、照参考图出图，带 `tools/imgtool.py` 裁图对比量色查接缝）和
   `material-from-reference`（照参考图做可平铺材质，带贴图烘焙、打分和 Blender 预览脚本）。面板里的对话按需自动带上；
   离开生图工具用不了，不单独安装：面板外的 Agent 要用，在面板「设置 → Agent → 挂载到 Agent」勾上「GPT 出图」那一组，工具和技能一起带过去。

## 面板外的 Agent

终端里直接开的 Claude Code、Codex 等也能同时用（2026-12-06）：

1. 插件页「接入其他 Agent」：点某个 CLI 的「接入」，插件发一个接入凭据（唯一 ID），把条目 `gptimage` 写进那个 CLI 的全局 MCP 配置；
   其他 Agent 填名字点「新建凭据并复制配置」，把配置片段粘到它的 MCP 配置里。条目是 `node <插件数据目录>/host/gpt-image-mcp.mjs`，凭据放在 env 的 `GPT_IMAGE_KEY`。
2. 每个接入方只能用自己开的 ChatGPT 对话，任务和结果按凭据记、只回给它；并发名额大家共用，先到先得，做完就放。撤销后马上失效。
3. 外部 CLI 一次调用多半 60 秒就超时：工具最多等 45 秒（`wait_sec`），没出图返回任务号，再用 `gptimage_status action=wait job=<任务号>` 取。
4. 面板没开时，接入程序自己拉起独立主机（同一套代码，`server/standalone/main.ts`），扩展连它；面板后开时请它交接端口：它不再接新任务，手上的做完就退出，面板接过来。
   没有任务、没人调用 10 分钟后独立主机自己退出，日志在 `host/host.log`。
5. 主机重启（面板重启、交接）时扩展手上还在跑的单张任务按原任务号续接，不重发。
6. 转接（stdio ↔ HTTP）和任务箱用的是面板共用的那一份（面板插件接口 25 的 `server/plugins/mcp-endpoint/stdio`、`job-box`，面板 ADR 0114），
   这里只管主机在哪、怎么拉起来。调用送到主机以后断在半路的：查状态、等结果的自动接着来；出图、改图的不重做，
   回一句「不确定做没做成，先 `gptimage_status action=jobs` 看」，免得同一张画两遍。

```
外部 Agent ──stdio── gpt-image-mcp.mjs ──HTTP /mcp（凭据 + 工作目录）──┐
面板对话 / UI 设计 ──面板进程内────────────────────────────────────────┤→ 主机（127.0.0.1:17871，面板里或独立）──WS── 扩展
```

面板自己起的 CLI 读到这个条目时不给工具（环境里有 `AGENT_PANEL_RUN`），面板对话照旧用面板直接挂的 `gpt-image`。

## 和原版的差别

- 五个工具并成三个（批量并进生图、列对话并进状态），返回改成紧凑 JSON（面板 ADR 0067）。
- 没有 peer 模式、本机消息程序和 CLI；连接要带配对令牌（扩展目录里的 `pairing.json`），原版只看 Origin。
- 并发上限、空闲工作页签自动关闭、端口在插件参数里改，连上时下发给扩展（原版在扩展弹窗里改）。
- 对话归属按面板对话认（原版按 MCP 进程），记录在插件数据目录的 `conversations.json`，30 天没用的丢掉。
- 需求单检查里项目专属的角色检查去掉了，提示词规范（`skills/art/gpt-image/prompt-guide.md`）照旧。
- 技能目录换成面板插件的布局（`skills/art/<名字>/`），技能里的工具名、脚本路径改成插件的写法。

## 开发

```bash
npm run panel          # 准备 .panel（面板源码）
npx tsc --noEmit -p gpt-image
node scripts/test.mjs gpt-image
npm run build          # dist/gpt-image，在面板「链接本机目录」装上试
```

扩展的页面操作（`extension/content.js` 顶部的 `UI` 名称表）照原版，ChatGPT 改版时只改那张表，再升扩展版本号（`extension/manifest.json`），插件升级后扩展会自己换过来。
