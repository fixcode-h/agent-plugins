import type { PartsManifest } from './schema.ts'

/**
 * 部件图流程的提示词：给生图的背景图、零部件图需求单（英文，图片模型对英文的约束跟得更紧），
 * 和给设计 AI 的白模轮、生图轮说明（中文，和设计提示词的其他部分一致）
 */

/** 背景图的需求单：附件是模板，只要整屏背景，不带任何界面元素 */
export function backgroundSheetPrompt(o: { web?: boolean; note?: string }) {
  return [
    `The attached image is the approved ${o.web ? 'web page' : 'game UI'} design. Redraw ONLY its full-screen BACKGROUND, at the same size and aspect ratio, for use as the bottom layer of the screen.`,
    [
      'Rules:',
      '1. Remove every UI element: no panels, frames, windows, bars, buttons, tabs, slots, icons, characters in front, text, numbers or watermark. Fill where they were with the background that would be behind them.',
      '2. Keep the same scene, lighting, colors and art style as the attached design. Opaque image, no transparency.',
    ].join('\n'),
    o.note ? `Extra request from the user: ${o.note}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * 一张零部件图的需求单（用户 2026-12-03 定：整张透明底、不标编号、一张别放太多，分几张由出图工具自己定）。
 * 第一张附模板；之后几张在同一个出图对话里接着要「还没画过的」，出图工具说都画完了就停（index 从 1 开始）
 */
export function partsSheetPrompt(index: number, o: { web?: boolean; note?: string; perSheet: number }) {
  const first = index === 1
  return [
    first
      ? `The attached image is the approved ${o.web ? 'web page' : 'game UI'} design. Draw UI PARTS SHEETS from it for slicing into game-engine assets: every distinct visual part of the screen, split over several images. Decide yourself how many images are needed. This is image 1: draw the first group of at most ${o.perSheet} parts.`
      : `Draw parts image ${index}: the next group of at most ${o.perSheet} parts of the same design that are NOT in the earlier parts images of this conversation. If every part has already been drawn, do not draw an image; just answer with the single word DONE.`,
    [
      'Rules:',
      // 用户 2026-12-03 定：零部件图整张透明底；出不了透明才退回纯绿底
      '1. TRANSPARENT background: a real transparent PNG (alpha channel); nothing is drawn behind or between the parts. Do NOT draw a checkerboard. Only if you truly cannot output transparency, use ONE flat pure green #00FF00 instead.',
      '2. NO numbers, labels, captions, grid lines, text or watermark anywhere in the image.',
      `3. At most ${o.perSheet} parts in this image, drawn large and crisp, with clear gaps between them (at least 10% of the part width). Parts never overlap or touch.`,
      '4. Every state of the same control goes in ONE ROW, left to right: normal, hover, pressed, disabled (or selected).',
      '5. Containers are drawn EMPTY: panels, slots, buttons and tabs contain no icons, text or child elements; keep their own texture and material. Buttons and tabs have no text.',
      '6. Repeated identical elements are drawn only ONCE. The full-screen background is NOT a part (it is drawn separately).',
      '7. Stretchable frames have complete corner ornaments and even edges and center that can be 9-slice stretched. Art style, materials, outline and lighting match the attached design exactly.',
    ].join('\n'),
    o.note ? `Extra request from the user: ${o.note}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

const sheetsList = (m: PartsManifest) =>
  m.sheets
    .map(
      (s) =>
        `- ${s.id}（${s.category === 'background' ? '背景图' : '零部件图'}，${s.width}×${s.height}${s.error ? `，没出来：${s.error}` : s.category === 'background' ? '' : `，${s.blocks.length} 块`}）`,
    )
    .join('\n')

/** 白模轮（部件图出好了、用户还没确认白模）：照部件图和原画搭正式布局，不出图，搭完停下 */
export function partsWhiteSection(m: PartsManifest, tpl: { id: string; width: number; height: number }, size: string) {
  const sheets = sheetsList(m)
  return `## 白模：照部件图和原画搭正式布局（这一轮不出图）
模板：${tpl.id}（${tpl.width}×${tpl.height}，看图时 source 写 "concept:${tpl.id}"），设计稿 ${size}。
${sheets ? `生图已经把原画拆成部件图（背景图一张，零部件图透明底、不带字）：\n${sheets}` : '这次没有部件图（生图方式出不了），照原画搭。'}
${m.status === 'review' ? '\n白模已经搭过一版了：这一轮按用户说的改，不要从头重搭。\n' : ''}
白模是正式的界面布局，只是还没有图片：
1. 先 parts_sheets 看部件图和每块的编号（预览图用读图的能力看），再用 view_image / inspect_image 看原画，量准位置、尺寸和颜色，换算到设计稿 ${size}。
2. 搭控件树：先 replace_widget 换成几个大区块的骨架，再按区域 add_widgets。结构要有语义：谁在谁里面、重复的（格子、列表行、页签）抽成子控件 + 列表 / 网格 + 假数据。
3. 文字全部是正式的：内容、字号、颜色、粗细、描边 / 阴影照原画写进 TextBlock；进度条写好颜色和数值。
4. 要图的地方放 Image 控件（背景、面板底框、按钮底、格子底、图标、装饰），名字带类型前缀（Bg_、Panel_、Btn_、Slot_、Icon_、Deco_），**先不挂图、不调 add_images**；它们在画布上按现有的样子显示范围。在控件的说明或名字里能看出它对应部件图的哪一块，下一步生图要用。
5. 搭完截一次全图（screenshot），回复两三句说搭了哪些区域、哪些图片位，然后**停下**：用户要先看白模、可能要调整，确认后才开始生图。这一轮不要 add_images、不要出原画。
`
}

/** 生图轮（用户确认了白模）：每个图片位照部件图那一块、按精确尺寸重画，默认透明底 */
export function partsImagesSection(m: PartsManifest, tpl: { id: string; width: number; height: number }, size: string) {
  const sheets = sheetsList(m)
  return `## 生图：给白模的每个图片位重画一张透明底小图
模板：${tpl.id}（${tpl.width}×${tpl.height}，source "concept:${tpl.id}"），设计稿 ${size}。用户已经确认了白模。
${sheets ? `部件图：\n${sheets}` : '这次没有部件图，照原画写 ref。'}
1. parts_sheets 看部件图的块编号；get_tree 列出白模里所有的图片位（还没挂图的 Image 控件）。
2. 一次 add_images 列出全部要出的图（一次最多 16 张，多了分几次）：**每个部件都重画**，不直接用部件图里的那块。每张写：
   - part：{"sheet": 部件图 id, "blocks": [块编号]}（几块合成一件写几个；建议不对时写 "box" 部件图像素）。面板从部件图截下这一块当第一张参考图、原画当风格参考交给生图；
   - width、height：这张图在白模里的**精确显示尺寸**（就是图片位控件的尺寸，设计稿像素），生图按这个尺寸出；
   - prompt：英文写清楚是什么、形状、材质、颜色；transparent 保持默认 true（透明底）；能拉伸的框写 nineSlice；
   - widgets：挂到哪几个图片位控件（重复的格子只出一张，挂到全部）；列表里每行不同的物品图标是数据，同尺寸的写同一个 sheet 一起出。
   背景用背景图那张（part 写背景图的 sheet，不写 blocks），尺寸写设计稿全屏。
3. 列完就结束这一轮，回复一句列了几张：图由面板一张张出、出一张挂一张；全部出完后面板会让你校对一次。
`
}
