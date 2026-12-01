import { t } from '../../host.ts'
import { targetShort } from './gt-ref/describe.ts'
import { wholeScreenOf } from './gt-selector-tree.ts'
import { hintOf, type GtHint } from './gt-steps.ts'
import { moveTitle } from './gt-move.ts'
import { editorStepTitle, isEditorStep } from './gt-editor-steps.ts'
import { eventSummary } from './gt-checks/events-summary.ts'

/**
 * GameTest 步骤列表每一行的一句中文：只说「这一步在干什么」，选择器、hint、参数原文都留给右边的详情。
 * 先用场景里写的 title（节点名称），再用 note（说明，AI 整理会给每步写一句），没有就按动作 + 控件文字 / 类名 / 选择器末段拼一句；
 * 认不出的动作退回动作名，不编造
 */
export function stepTitle(def?: Record<string, unknown>, fallbackAction?: string, fallbackTarget?: string) {
  return titleOf(def, fallbackAction, fallbackTarget).replace(/\s+/g, ' ').trim()
}

function titleOf(def?: Record<string, unknown>, fallbackAction?: string, fallbackTarget?: string): string {
  // 名称（title，GameTest 2.6.0）是专门给这一行的短句；旧脚本只有 note（说明）时用说明
  const title = typeof def?.title === 'string' ? def.title.trim() : ''
  if (title) return title
  const note = typeof def?.note === 'string' ? def.note.trim() : ''
  if (note) return note
  if (!def)
    return fallbackTarget
      ? t('{a} {w}', { a: fallbackAction ?? '?', w: nameOfTarget(fallbackTarget) })
      : (fallbackAction ?? '?')
  // v4 的落点是 {obj, part}（协议 game-test-ref 第 2 节）：标题里说部件名
  const s = (k: string) =>
    typeof def[k] === 'string'
      ? (def[k] as string).trim()
      : k === 'target' || k === 'toTarget'
        ? targetShort(def[k])
        : ''
  const n = (k: string) => (typeof def[k] === 'number' ? (def[k] as number) : Number.NaN)
  const w = widgetLabel(hintOf(def), s('target'))
  const a = String(def.action ?? '')
  // 录 UE 编辑器操作的步骤（GameTest 1.11.0）没有选择器，按对象和资源说
  if (isEditorStep(a)) return editorStepTitle(def)
  switch (a) {
    case 'click': {
      const b = s('button')
      if (/^Right/.test(b)) return t('右键点击{w}', { w })
      if (/^Middle/.test(b)) return t('中键点击{w}', { w })
      return t('点击{w}', { w })
    }
    case 'drag':
      return s('toTarget') ? t('把{w}拖到{d}', { w, d: widgetLabel(undefined, s('toTarget')) }) : t('拖动{w}', { w })
    case 'wheel': {
      const d = n('delta')
      return Number.isFinite(d) && d < 0 ? t('在{w}上向下滚动', { w }) : t('在{w}上向上滚动', { w })
    }
    case 'type':
      return t('在{w}里输入「{s}」', { w, s: clip(s('text')) })
    case 'key':
      return keyTitle(def, s('target') ? w : '')
    case 'input.cursor':
      return Number.isFinite(n('x')) && Number.isFinite(n('y'))
        ? t('鼠标移到画面 ({x}%, {y}%)', { x: pct(n('x')), y: pct(n('y')) })
        : t('移动鼠标')
    case 'wait':
      return waitTitle(def, w)
    case 'assert':
      if (s('text') || s('textContains'))
        return t('检查{w}的文字是「{s}」', { w, s: clip(s('text') || s('textContains')) })
      if (def.visible === false || def.exists === false) return t('检查{w}已经不在', { w })
      return t('检查{w}', { w })
    case 'select':
      return Number.isFinite(n('index'))
        ? t('在{w}里选第 {i} 项', { w, i: n('index') + 1 })
        : t('在{w}里选中条目', { w })
    case 'scroll':
      return t('滚动{w}', { w })
    case 'set':
      return t('设置{w}', { w })
    case 'find':
      return t('找到{w}', { w })
    case 'probe':
      return t('检查{w}有没有被挡住', { w })
    case 'explore': {
      const where = def.in ? targetShort(def.in) : ''
      const c = n('clicks')
      if (Number.isFinite(c) && c > 0)
        return where ? t('在 {w} 里乱点 {n} 下', { w: where, n: c }) : t('整个画面乱点 {n} 下', { n: c })
      return where ? t('在 {w} 里乱点', { w: where }) : t('整个画面乱点')
    }
    case 'snapshot':
      return t('记录当前界面的控件树')
    case 'screenshot':
      return s('name') ? t('截图「{s}」', { s: s('name') }) : t('截图')
    case 'mark':
      return s('text') ? t('记一笔：{s}', { s: clip(s('text'), 40) }) : t('记一笔')
    case 'console':
      return t('执行控制台命令 {s}', { s: clip(s('command'), 40) })
    case 'ping':
      return t('检查和游戏的连接')
    case 'editor.ensure':
      return t('等编辑器就绪')
    case 'pie.start':
      return s('map') ? t('启动 PIE（{m}）', { m: lastPart(s('map')) }) : t('启动 PIE')
    case 'pie.stop':
      return t('退出 PIE')
    case 'level.load':
      return s('map') ? t('打开地图 {m}', { m: lastPart(s('map')) }) : t('打开地图（还没选）')
    case 'api': {
      // 游戏里切图（打开地图节点的第三种方式，map-open.tsx）：别的接口按接口节点自己的摘要
      const m =
        def.api === 'World.Open' && def.args && typeof def.args === 'object'
          ? (def.args as { map?: unknown }).map
          : undefined
      if (def.api !== 'World.Open') return a
      return typeof m === 'string' && m ? t('游戏里切到 {m}', { m: lastPart(m) }) : t('游戏里切图（还没选）')
    }
    case 'widget.add':
      return t('打开界面 {c}', { c: lastPart(s('class')) })
    case 'widget.remove':
      return t('关掉{w}', { w })
    case 'actor.get':
      return t('查找 Actor {c}', { c: lastPart(s('class') || s('tag')) })
    case 'move':
      return moveTitle(def)
    case 'net.compare':
      return t('核对服务器和客户端的位置一致')
    case 'stack.push':
      return t('推入界面 {c}', { c: lastPart(s('class')) })
    case 'stack.pop':
      return t('弹出{w}的当前界面', { w })
    case 'ability.input':
      return t('触发技能输入 {s}', { s: s('tag') })
    case 'input.start':
      return t('开始输入 {s}', { s: lastPart(s('asset')) })
    case 'input.stop':
      return t('停止输入 {s}', { s: lastPart(s('asset')) })
    // GameTest 2.13.0 的检查类动作
    case 'shot.match': {
      const name = s('baseline') || (typeof def.id === 'string' ? def.id : '')
      return def.target ? t('{w}和基线「{n}」一致', { w, n: name }) : t('画面和基线「{n}」一致', { n: name })
    }
    case 'perf.watch':
      return t('开始记性能「{n}」', { n: s('as') || 'main' })
    case 'perf.check': {
      const lim = def.limits && typeof def.limits === 'object' ? Object.keys(def.limits as object).length : 0
      return t('性能「{n}」不超过 {k} 项上限', { n: s('as') || 'main', k: lim })
    }
    // GameTest 2.15.0 的事件录像带
    case 'events.watch':
      return t('开始录事件「{n}」', { n: s('as') || '?' })
    case 'events.wait':
      return def.seq !== undefined
        ? t('等「{w}」里按顺序 {k} 件事', { w: s('watch'), k: Array.isArray(def.seq) ? def.seq.length : 1 })
        : t('等「{w}」里的 {e}', { w: s('watch'), e: eventSummary(def) })
    case 'events.expect':
      return t('「{w}」里发生过的事件对得上', { w: s('watch') })
    case 'ui.lint':
      return def.target ? t('检查{w}的界面规范', { w }) : t('检查画面上的界面规范')
    default:
      return s('target') ? `${a} ${w}` : a || (fallbackAction ?? '?')
  }
}

/** UE 键名 → 人话；没列的（W、F1……）原样 */
function keyName(k: string) {
  switch (k) {
    case 'LeftMouseButton':
      return t('鼠标左键')
    case 'RightMouseButton':
      return t('鼠标右键')
    case 'MiddleMouseButton':
      return t('鼠标中键')
    case 'SpaceBar':
      return t('空格键')
    case 'Enter':
      return t('回车')
    case 'BackSpace':
      return t('退格')
    default:
      return k
  }
}

function keyTitle(def: Record<string, unknown>, w: string) {
  const raw = typeof def.key === 'string' ? def.key : '?'
  const key = keyName(raw)
  const hold = Number(def.holdMs)
  const where = w ? t('在{w}上', { w }) : ''
  if (def.phase === 'press') return t('{p}按住 {k}', { p: where, k: key })
  if (def.phase === 'release') return t('{p}松开 {k}', { p: where, k: key })
  if (hold > 0) return t('{p}长按 {k} {s} 秒', { p: where, k: key, s: (hold / 1000).toFixed(1) })
  return t('{p}按一下 {k}', { p: where, k: key })
}

function waitTitle(def: Record<string, unknown>, w: string) {
  const sec = Number(def.seconds)
  switch (def.until) {
    case 'pieReady':
      return t('等 PIE 跑起来')
    case 'pieStopped':
      return t('等 PIE 退出')
    case 'widget':
      return t('等{w}出现', { w })
    case 'widgetGone':
      return t('等{w}消失', { w })
    case 'actorNear':
      return t('等 Actor 走到指定位置')
    default:
      return Number.isFinite(sec) ? t('等待 {s} 秒', { s: +sec.toFixed(2) }) : t('等待')
  }
}

/** 控件类 → 称呼；只认常见的几类，项目自己的类（SPButton 之类）按词尾认 */
function kindOf(cls?: string) {
  if (!cls) return ''
  const c = cls.replace(/<.*$/, '')
  if (/Button$|Btn/i.test(c)) return t('按钮')
  if (/CheckBox/i.test(c)) return t('复选框')
  if (/EditableText|TextBox/i.test(c)) return t('输入框')
  if (/ComboBox/i.test(c)) return t('下拉框')
  if (/Slider|SpinBox/i.test(c)) return t('滑条')
  if (/TableRow|ListView|TileView/i.test(c)) return t('列表项')
  if (/ScrollBox/i.test(c)) return t('滚动区')
  return ''
}

/**
 * 一个控件的称呼：有可见文字时「常用」按钮；没文字时用控件名（选择器末段，或 hint 里的资源名），
 * 前后带空格方便直接拼进句子（「点击「常用」按钮」「点击 Btn_Close」）
 */
export function widgetLabel(h: GtHint | undefined, target?: string) {
  const kind = kindOf(h?.class)
  if (h?.text) return t('「{s}」{k}', { s: clip(h.text), k: kind })
  // 控件里取不到字（字画在贴图里）时用录制截图认出来的字
  if (h?.ocr) return t('「{s}」{k}', { s: clip(h.ocr), k: kind })
  const name = nameOfTarget(target) || lastPart(h?.asset)
  if (name) return ` ${name} `
  return kind || t('控件')
}

/** 选择器 WBP_Main:Root/#Panel>Btn_Close[2] → Btn_Close：取最后一段，去掉 #、下标和条件 */
export function nameOfTarget(target?: string) {
  if (!target) return ''
  const screen = wholeScreenOf(target)
  if (screen !== undefined) return screen
  const last = target.split(/[/>:]/).filter(Boolean).pop() ?? ''
  return last.replace(/^[#@]/, '').replace(/\[.*$/, '').replace(/\{.*$/, '').trim()
}

/** /Game/UI/WBP_Login.WBP_Login_C → WBP_Login */
const lastPart = (p?: string) => (p ? (p.split('/').pop()?.split('.').pop()?.replace(/_C$/, '') ?? p) : '')

const pct = (v: number) => Math.round(v * 100)

const clip = (s: string, n = 20) => (s.length > n ? `${s.slice(0, n)}…` : s)
