import type { PartsManifest, SheetCategory } from './schema.ts'
import { PARTS_MIN_SCORE, partNeedsLook } from './schema.ts'

/**
 * 拆件的提示词：给 GPT 的拆解图需求单（英文，图片模型对英文的约束跟得更紧），
 * 和给设计 AI 的拆件轮、拼界面轮说明（中文，和设计提示词的其他部分一致）
 */

const WHAT: Record<SheetCategory, string> = {
  large:
    'ONLY the large parts: the full-screen background, window panels, top bar, bottom frame, character portrait or big artwork. One or two parts per row, each with the same aspect ratio it has in the screen.',
  medium:
    'ONLY the mid-size controls: buttons, tabs, item slots / cells, progress bars, avatar frames. Every state of the same control goes in ONE ROW, left to right: normal, hover, pressed, disabled (or selected). A different control starts a new row.',
  icon: 'ONLY the icons: item icons, badges, emblems, currency symbols. Arrange them in a tidy grid, one icon per cell.',
}

/** 一张拆解图的需求单：附件是模板（照它的画风） */
export function sheetPrompt(category: SheetCategory, o: { web?: boolean; note?: string }) {
  return [
    `The attached image is the approved ${o.web ? 'web page' : 'game UI'} design. Draw a UI parts sheet from it for slicing into game-engine assets. This sheet contains ${WHAT[category]}`,
    [
      'Rules:',
      // 用户 2026-12-03 定：GPT 能出真透明就要透明底（绿底会抠掉界面里本来的绿色、边上留绿边），实在出不了才退回纯绿底
      '1. TRANSPARENT background: output a real transparent PNG (alpha channel); nothing is drawn behind or between the parts. Do NOT draw a checkerboard or any pattern to suggest transparency. Only if you truly cannot output transparency, use ONE flat pure green #00FF00 instead. No grid lines, numbers, labels, text, watermark, and no shadows cast on the background.',
      '2. Leave clear gaps between parts (at least 10% of the part width). Parts never overlap, never touch, and do not form a picture.',
      '3. Containers are drawn EMPTY: panels, slots, buttons and tabs contain no icons, text or child elements; keep their own inner texture and material.',
      '4. Buttons and tabs have no text. Icons have no frame or outer glow behind them. Glow and selection highlights are drawn as a separate state.',
      '5. Repeated identical elements are drawn only ONCE (one slot for a grid of 35 slots; plus one selected slot if the screen has a selected state).',
      '6. Stretchable frames (panels, bottom frames, button backgrounds) have complete corner ornaments, and their four edges and center are an even texture that can be 9-slice stretched.',
      '7. Art style, materials, outline thickness and lighting direction match the attached design exactly. Draw each part as large and crisp as the sheet allows.',
    ].join('\n'),
    o.note ? `Extra request from the user: ${o.note}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 拆件轮（模板确认了、件还没确认）：只切件、对位，不拼界面 */
export function partsCutSection(m: PartsManifest, tpl: { id: string; width: number; height: number }) {
  const sheets = m.sheets
    .map(
      (s) =>
        `- ${s.id}（${s.category}，${s.width}×${s.height}${s.error ? `，没出来：${s.error}` : `，${s.blocks.length} 块建议`}）`,
    )
    .join('\n')
  const done = m.elements.length
    ? `\n之前已经切了 ${m.elements.length} 件（用户说了要怎么改就在这个基础上改：同一个 id 再切一次会替换，不要的用 crop_parts 的 remove 删掉）：\n${m.elements
        .map((e) => `- ${e.id}（${e.name}，${e.kind}${partNeedsLook(e) ? '，要看' : ''}）`)
        .join('\n')}\n`
    : ''
  return `## 拆件：把模板切成一件件素材（这一轮只切件、对位，不拼界面）
模板：${tpl.id}（${tpl.width}×${tpl.height}，看图时 source 写 "concept:${tpl.id}"）。
${sheets ? `GPT 已经按类别出好拆解图（透明底、一格一件、不带字；底已经去掉了）：\n${sheets}` : '这次没有拆解图（图片来源出不了），所有件都从原画抠。'}
${done}
步骤：
1. parts_sheets 拿到每张拆解图和标好编号的切块建议图，用读图的能力看建议图，判断每块是什么。
2. crop_parts 一次批量切下（每次最多 40 件）：id 用 snake_case，name 用英文 PascalCase 加类型前缀（之后就是控件名，例如 Panel_Bag、Btn_Use、Slot_Item、Icon_Gem），写 kind 和 state（同一个控件的各态用同一个 id、不同 state）；能拉伸的框写 nineSlice。来源用块编号（几块合成一件写几个编号）；建议不对（两件粘在一起、一件被切成两块）就自己写 box。拆解图里没有、原画里有的件写 from "concept" + box 从原画抠（box 是原画像素）。文字不切图，写成 kind "text" 的项：box（原画像素）和 text（content、px 字高、color、align、bold）。
3. place_parts 把切下的件贴回原画找位置（不写 ids 就是全部）；分数低于 ${PARTS_MIN_SCORE} 或没找到的，用 view_image 看一眼：是 GPT 画得和原画不一样就改成从原画抠（crop_parts 同一个 id、from "concept"），只是找错了位置就写 near 再找一次。
4. 切完、对完就**停下**：回复两三句，说切了几件、哪些是从原画抠的、哪些要用户看一眼。用户确认件没问题后，下一轮再拼界面；这一轮不要搭控件树、不要列切图。
- 不要一件一件截图核对，件的总览图 crop_parts 已经返回了。
`
}

/** 拼界面轮（用户确认了件）：一次 build_from_parts，再补语义 */
export function partsBuildSection(m: PartsManifest, tpl: { id: string; width: number; height: number }) {
  return `## 拼界面：按确认的件拼控件树
模板：${tpl.id}（${tpl.width}×${tpl.height}，看图时 source 写 "concept:${tpl.id}"）。用户已经确认了 ${m.elements.length} 件素材（名字、类型、位置都在件表里）。
1. 先调一次 build_from_parts：面板按件表编好控件树（容器 + 九宫格底图、按钮各态、文字、重复的抽成子控件 + 网格 + 假数据），返回控件数、校验分和跑位的元素。不要用 add_widgets 从零手搭。
2. 按返回的问题改几处（update_widgets、rename_widgets），再补语义：控件名、数据绑定、原画里没有的状态、需要的动画。
3. 收尾只截一次全图（screenshot）、和模板整体对比一次（compare_template 不写 region），不要每块都截图对比。
`
}
