import type { PartsManifest } from './schema.ts'

/**
 * 部件图流程的提示词：给生图的背景图、零部件图需求单（英文，图片模型对英文的约束跟得更紧），
 * 和给设计 AI 的白模轮、生图轮说明（中文，和设计提示词的其他部分一致）
 */

/** 背景图的需求单：附件是模板，只要整屏背景，不带任何界面元素 */
export function backgroundSheetPrompt(o: { web?: boolean; note?: string; look?: string }) {
  return [
    `The attached image is the approved ${o.web ? 'web page' : 'game UI'} design. Redraw ONLY its full-screen BACKGROUND, at the same size and aspect ratio, for use as the bottom layer of the screen.${o.look ? ` The background: ${o.look}` : ''}`,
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
 * 一张零部件图的需求单：照设计 AI 列的部件清单画这一张（用户 2026-12-03：先列清单、各张并发出）。
 * 每张都是新的出图对话、附模板，所以清单要写全，不靠「前面画过什么」
 */
export function plannedSheetPrompt(
  sheet: { title: string; parts: { name: string; look: string }[] },
  o: { web?: boolean; note?: string; styleRef?: boolean },
) {
  return [
    `The attached image is the approved ${o.web ? 'web page' : 'game UI'} design. Draw ONE image of the UI PARTS SHEETS made from it for slicing into game-engine assets, containing EXACTLY these ${sheet.parts.length} parts${sheet.title ? ` (${sheet.title})` : ''} and nothing else:`,
    sheet.parts.map((x, i) => `${i + 1}. ${x.name}${x.look ? ` — ${x.look}` : ''}`).join('\n'),
    [
      'Rules:',
      // 用户 2026-12-03 定：零部件图整张透明底；出不了透明才退回纯绿底
      '1. TRANSPARENT background: a real transparent PNG (alpha channel); nothing is drawn behind or between the parts. Do NOT draw a checkerboard. Only if you truly cannot output transparency, use ONE flat pure green #00FF00 instead.',
      '2. NO numbers, labels, captions, grid lines, text or watermark anywhere in the image.',
      // 用户 2026-12-03 晚：一张多放些件，清晰度可以低一点，样式一致更要紧
      '3. Lay the parts out in the order listed, left to right then top to bottom, with clear gaps between them (at least 10% of the part width). Parts never overlap or touch. They do not need to be drawn large or highly detailed: a moderate size is fine, as long as every shape, color and material reads clearly.',
      '4. When a part lists several states, draw them in ONE ROW, left to right: normal, hover, pressed, disabled (or selected).',
      '5. Containers are drawn EMPTY: panels, slots, buttons and tabs contain no icons, text or child elements; keep their own texture and material. Buttons and tabs have no text.',
      '6. Stretchable frames have complete corner ornaments and even edges and center that can be 9-slice stretched.',
      '7. ALL parts share ONE consistent style: the same art style, materials, outline thickness, lighting direction, color palette and level of detail as the attached design. Consistency matters more than detail.',
    ].join('\n'),
    o.styleRef
      ? 'The SECOND attached image is another parts sheet already drawn for this same UI: match its style, materials, outline, lighting, colors and level of detail exactly, so the sheets look like one set.'
      : '',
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

/** 列清单轮（模板确认了、还没有部件图）：AI 看原画列出所有部件、分成几张，面板照清单并发出部件图 */
export function partsPlanSection(
  tpl: { id: string; width: number; height: number },
  size: string,
  perSheet: number,
  maxSheets: number,
) {
  return `## 部件清单：先列出要出的部件（这一轮只列清单）
模板：${tpl.id}（${tpl.width}×${tpl.height}，看图时 source 写 "concept:${tpl.id}"），设计稿 ${size}。
生图会照你的清单出零部件图（透明底、不带字）和一张背景图：第一张零部件图和背景图同时出，其余几张拿第一张当样式参考再同时出，出好后面板自动让你照部件图搭白模。
1. view_image 看原画（必要时 inspect_image 放大看局部），找出界面上**看得见的每一样图片**：面板底框、标题栏、按钮、页签、格子底框、品质框、进度条、图标、装饰、分隔线、徽章……
   - **列表、格子里的每个物品图标、技能图标也要列**，每个不同的图标一件，look 照原画里它的样子写（造型、颜色、材质），不要换成别的造型：生图阶段会照部件图里的这一块重画，图标不在部件图里就只能凭一句话从头画，和原画对不上（121 号对话的教训）。图标多的单独放一张「图标」部件图；
   - 重复的底框只列一次（30 个格子底框列一件）；同一控件的几种状态（常态、悬停、按下、禁用 / 选中）算一件，在 look 里写出有哪些状态；
   - 文字不是部件（之后用 TextBlock 写）；整屏背景不列进零部件图，写在 background 里。
2. **部件一件都不要少，但尽量少分张**（用户定：每张多放些部件，总张数变少，部件总数不减）：部件不多就全放一张；放不下再按类分（例如「框体、按钮和页签」「格子、品质框和图标」），一张最多 ${perSheet} 件、最多 ${maxSheets} 张。张数越多画风越容易不一致；一张里件多、画得小一点没关系，样式一致最要紧。最重要、最能定下画风的部件（主面板框、主按钮）放第一张。
3. 调 parts_sheets，plan 写 {"sheets":[{"title":"按钮和页签","parts":[{"name":"主按钮","look":"英文：shape, material, colors, size ratio; states: normal / hover / pressed / disabled"}]}],"background":"英文：背景是什么场景、颜色、光线"}。name 写中文短名，look 用英文写清楚形状、材质、颜色、长宽比（会原样交给图片模型）。
4. 调完回复一句列了几张、多少件，就结束这一轮。这一轮不要搭控件、不要 add_images、不要出原画。
`
}

/** 白模轮（部件图出好了、用户还没确认白模）：AI 自己设计布局，大区块对照原画校准一次，截图自查调整，不出图，搭完停下 */
export function partsWhiteSection(m: PartsManifest, tpl: { id: string; width: number; height: number }, size: string) {
  const sheets = sheetsList(m)
  return `## 白模：自己设计界面布局（这一轮不出图）
模板：${tpl.id}（${tpl.width}×${tpl.height}，看图时 source 写 "concept:${tpl.id}"），设计稿 ${size}。
${sheets ? `生图已经把原画拆成部件图（背景图一张，零部件图透明底、不带字）：\n${sheets}` : '这次没有部件图（生图方式出不了），照原画搭。'}
${m.status === 'review' ? '\n白模已经搭过一版了：这一轮按用户说的改，不要从头重搭。\n' : ''}
白模是正式的界面布局，只是还没有图片：
**布局由你自己设计，再按大区块对照原画校准一次（用户 2026-12-04 定）**：不逐个控件去量原画和部件图——不用 inspect_image 量小控件、不用 view_image 放大局部去对每个控件的位置，上面「照参考图先量准再换算」的规则这一轮不适用。先看一眼原画全图（知道有哪些区域、大致怎么摆、是什么风格），部件图只用 parts_sheets 知道有哪些部件，按设计稿 ${size} 自己判断怎么排：对齐、留白、层级、阅读顺序、可点区域的大小。骨架搭好后用 compare_template 对照原画校准**大区块**（见第 3 步）。
1. 先想清楚界面分几块、每块放什么，再动手。
2. 搭控件树：先 replace_widget 换成几个大区块的骨架，再按区域 add_widgets。结构要有语义：谁在谁里面、重复的（格子、列表行、页签）抽成子控件 + 列表 / 网格 + 假数据。
   - 会挂边框图的 Border（面板、详情框）里放内容时留出花边：子控件的 padding 大面板约为短边的 6%–8%，小框约 10%；内容不能压到边框花纹上（121 号对话里页签、描述文字都压在面板花边上）。
   - 上下排、长度会变的内容（属性列表、描述、按钮行）放进 VerticalBox / HorizontalBox，描述开 AutoWrapText，外面用 SizeBox 或 ScrollBox 限高；CanvasPanel 只用来摆大区块。
3. 骨架搭好就对照原画校准一次：screenshot 截全图，再按大区块（顶栏、左侧面板、右侧面板这一级）用 compare_template 写 region 和原画比，**只调这些大区块的位置、宽高比例和格子、列表行的大小**，让整体比例和原画一致；区块里的小控件照你的设计排，不用逐个对齐原画。
4. 文字全部是正式的：内容照原画写进 TextBlock，字号、粗细按你的布局定，颜色照原画的大致色调；原画里带描边、阴影的装饰字（标题、物品名）照样加 OutlineSettings、ShadowOffset / ShadowColorAndOpacity。
5. 要图的地方放 Image 控件（背景、面板底框、按钮底、格子底、图标、装饰），名字带类型前缀（Bg_、Panel_、Btn_、Slot_、Icon_、Deco_），**先不挂图、不调 add_images，也不设颜色**（Brush 的 TintColor、ColorAndOpacity、Border 的 BrushColor 都不写：白模画布只按控件类型画虚线框和斜线，颜色留给生图）；它们在画布上只显示范围。在控件的说明或名字里能看出它对应部件图的哪一块，下一步生图要用。
6. 搭完自己检查：screenshot 截全图看布局合不合适（有没有挤、空、歪、重叠、出界、压到边框花纹，层级和对齐清不清楚），不合适就改，再截图看，直到满意。不要逐个控件去和原画比像素，大区块和原画的比例在第 3 步对过就行。
7. 满意了回复两三句说搭了哪些区域、哪些图片位，然后**停下**：用户要先看白模、可能要调整，确认后才开始生图。这一轮不要 add_images、不要出原画。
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
   - part：{"sheet": 部件图 id, "blocks": [块编号]}（几块合成一件写几个；建议不对时写 "box" 部件图像素）。面板从部件图截下这一块，只把这一块交给生图照着重画（不再带整张原画）；
   - width、height：这张图在白模里的**精确显示尺寸**（就是图片位控件的尺寸，设计稿像素），生图按这个尺寸出；
   - prompt：英文写清楚是什么、形状、材质、颜色；transparent 保持默认 true（透明底）；能拉伸的框写 nineSlice；
   - widgets：挂到哪几个图片位控件（重复的格子只出一张，挂到全部）；列表里每行不同的物品图标是数据，同尺寸的写同一个 sheet 一起出。
   - 按钮的几种状态各一张时写 state（"normal" / "hover" / "pressed" / "disabled"），widgets 都写这个按钮，面板挂到对应的那一格。Image、Border 只有常态：页签选中、品质颜色这类按数据切换的图不写 widgets，列完用 update_widgets 给控件写 States，Properties 里用 "image": "img:<id>" 简写。
   - 挂到 Border 的框图写 nineSlice（按部件图里花边的实际厚度估比例），面板会把框里内容的内边距设成花边厚度。
   背景用背景图那张（part 写背景图的 sheet，不写 blocks），尺寸写设计稿全屏。
3. 列完就结束这一轮，回复一句列了几张：图由面板一张张出、出一张挂一张；全部出完后面板会让你校对一次。
`
}
