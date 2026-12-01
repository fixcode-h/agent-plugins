import {
  Activity,
  CircleDot,
  ListChecks,
  Radio,
  AppWindow,
  Gauge,
  Image as ImageIcon,
  ScanSearch,
  Camera,
  CheckSquare,
  Clock,
  Footprints,
  Keyboard,
  type LucideIcon,
  MousePointer2,
  MousePointerClick,
  Move,
  Play,
  ScrollText,
  Shuffle,
  Square,
  Terminal,
  Type,
  Zap,
} from 'lucide-react'

/** 动作 → 小图标（步骤列表行首、流程图节点）：一眼分出点击、等待、按键，不用读动作名 */
export function actionIcon(a?: string): LucideIcon {
  switch (a) {
    case 'click':
    case 'select':
      return MousePointerClick
    case 'drag':
    case 'scroll':
    case 'wheel':
      return Move
    case 'input.cursor':
      return MousePointer2
    case 'key':
    case 'ability.input':
    case 'input.start':
    case 'input.stop':
      return Keyboard
    case 'type':
      return Type
    case 'wait':
    case 'editor.ensure':
      return Clock
    case 'assert':
    case 'probe':
    case 'net.compare':
      return CheckSquare
    case 'screenshot':
    case 'snapshot':
      return Camera
    case 'shot.match':
      return ImageIcon
    case 'perf.watch':
      return Activity
    case 'perf.check':
      return Gauge
    case 'events.watch':
      return Radio
    case 'events.wait':
      return CircleDot
    case 'events.expect':
      return ListChecks
    case 'ui.lint':
      return ScanSearch
    case 'pie.start':
    case 'level.load':
      return Play
    case 'pie.stop':
      return Square
    case 'console':
      return Terminal
    case 'mark':
      return ScrollText
    case 'move':
      return Footprints
    case 'explore':
      return Shuffle
    case 'editor.open':
    case 'editor.select':
    case 'editor.prop':
    case 'editor.spawn':
    case 'editor.save':
    case 'editor.compile':
    case 'editor.command':
      return AppWindow
    case 'editor.click':
      return MousePointerClick
    case 'editor.assert':
      return CheckSquare
    default:
      return Zap
  }
}
