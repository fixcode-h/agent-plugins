/**
 * 检查类节点（GameTest 2.13.0：比图、性能、界面规范）的入口：块 UI 和报告里的显示都在这里注册。
 * gt-blocks/index.ts、gt-debug/views.ts import 这个文件，加新的检查节点：写一个文件、在这里加一行
 */
import './shot-match.tsx'
import './perf.tsx'
import './ui-lint.tsx'
import './events.tsx'
