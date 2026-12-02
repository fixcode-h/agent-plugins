# GPT 生图

借用浏览器里已登录的 ChatGPT 网页（GPT 生图）生图、改图，不用 API。改自 ChatGPT Image Bridge：原来是单独的 stdio MCP 进程 + 浏览器拉起的本机服务，
搬进面板后本机服务跑在面板进程里，工具由面板挂进对话，UI 设计这类插件出图也经面板的网页生图提供方注册表（`server/image-gen/providers.ts`）走它。

```
Agent ──面板 MCP── gptimage_* 工具 ─┐
UI 设计插件 ──imageProvider('gpt-image')─┤→ 插件的本机服务（127.0.0.1:17871，面板进程里）──WebSocket──浏览器扩展── chatgpt.com 页签
```

## 用法

1. 设置 → 插件 → GPT 生图：点「安装到 Chrome / Edge」。面板打开扩展管理页、在文件管理器里选中扩展文件夹、把路径复制到剪贴板；
   打开「开发者模式」，点「加载已解压的扩展程序」选它（或把文件夹拖进页面）。扩展文件夹在插件数据目录里，路径一直不变，以后插件升级时扩展自己重新加载。
2. 打开 chatgpt.com 并登录。扩展图标显示 ON 就是连上了。
3. 在对话里让 Agent 画图：它按技能 `gpt-image` 写需求单，调 `gptimage_generate`（单张、`items` 批量、`parallel` 并发）、`gptimage_edit`（局部修改、去背景），
   出错时调 `gptimage_status` 查原因。进度实时显示在工具那一行，图片默认存到对话目录的 `images/`，卡片上直接看缩略图。
4. 自带两个技能：`gpt-image`（需求单、提示词规范、照参考图出图，带 `tools/imgtool.py` 裁图对比量色查接缝）和
   `material-from-reference`（照参考图做可平铺材质，带贴图烘焙、打分和 Blender 预览脚本）。面板里的对话按需自动带上；
   要在面板外直接用 Claude Code，在插件页「自带技能」里一键装进 `~/.claude/skills`。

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
