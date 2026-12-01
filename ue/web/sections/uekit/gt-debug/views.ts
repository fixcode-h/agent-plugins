/**
 * 回包专门画法的注册入口（payload-views.ts）：用的地方 import 这个文件，保证都登记过。加新的：在这里加一行
 */
import './explore/ExploreView.tsx'
// 检查类动作（比图、性能、界面规范）的回包画法
import '../gt-checks/index.ts'
// 块上的时间缩放（GameTest 2.15.0）
import './StepTiming.tsx'

export { payloadViewsOf, viewedKeys } from './payload-views.ts'
