/**
 * 需求单：把工具参数拼成发给 ChatGPT 的提示词，并在发送前检查写法（照搬用户给的 ChatGPT Image Bridge）。
 * ChatGPT 生图由语言模型理解指令，分段写清用途、画面、关键细节、风格、画幅、背景、文字、约束，比堆关键词稳定得多。
 * 不能把用户原话直接转发：errors 拒绝发送（不耗额度），warnings 照常生成、结果里列出来。每条写成「参数：问题 → 怎么改」。
 */
import { BridgeError } from './host.ts'

export interface BriefArgs {
  user_request?: string
  purpose?: string
  prompt?: string
  details?: string
  surface?: string
  style?: string
  aspect_ratio?: string
  background?: string
  text?: string
  count?: number
  transparent_background?: boolean
  /** 透明背景怎么做：native 让 ChatGPT 直接出透明 PNG；green 出纯绿底再抠成透明（不填按插件设置） */
  transparent_mode?: 'native' | 'green'
  avoid?: string
  extra?: string
  reference_images?: string[]
  reference_mode?: string
  raw?: boolean
  /** 让 ChatGPT 连同图一起附上可编辑的 Blender 模型（.blend） */
  blender_model?: boolean
}

/**
 * 要模型时加在提示词最后的一句。ChatGPT 会在自己的代码沙箱里用 Blender 搭模型、把 .blend 作为可下载文件附在回复里；
 * 要它给出文件（而不是只贴脚本），扩展才取得到。
 */
export const BLENDER_LINE = [
  '另外：请同时附上这张图对应的可编辑 Blender 模型（.blend 文件，作为可下载的文件附在回复里，不要只给脚本）。',
  '【一比一还原，这是最重要的要求】',
  '- 动手前先把图上的东西拆成部件清单：每个部件的形状、数量、相对位置、长宽高比例（以最大的部件为基准量出来），连小零件（螺丝、把手、边框、装饰线、文字牌）也列上；',
  '- 照清单建模：轮廓、比例、倒角大小、部件数量和摆放都和图一致，不要简化、合并或省掉细节，不要自己加图上没有的东西；看不到的背面和底面按正面合理补全；',
  '- 颜色和花纹照图取：基础色从图上对应位置取色，花纹、磨损、污渍、木纹、砖缝的位置和疏密都照图；',
  '- 做完后从和原图相同的角度渲染一张对照图一起发给我，逐项对比轮廓、比例、部件数量和颜色，有不一致的先改好再发；',
  '【PBR 材质，贴图由你自己生成】',
  '- 所有材质用 Principled BSDF（金属度 / 粗糙度流程），能直接导进 UE 和 glTF；',
  '- 每种表面生成一套 PBR 贴图并接到对应输入：基础色 BaseColor（只有颜色，不画光照、阴影和高光）、粗糙度 Roughness、法线 Normal（OpenGL 格式，经 Normal Map 节点接入），金属表面再加金属度 Metallic，有缝隙凹槽的加 AO（乘进基础色或单独给）；',
  '- 色彩空间：基础色用 sRGB，粗糙度、金属度、法线、AO 都用 Non-Color；金属度只用 0（非金属）或 1（金属），锈蚀、掉漆这类混合靠贴图区分；粗糙度照图上的光泽程度定，亮面漆、金属、塑料、木头、布要拉开差别；',
  '- 贴图尺寸用 2 的幂（一般 2048，小零件 1024），大面积重复的表面（墙面、地面、轨道面）做成可平铺的贴图；贴图命名 T_<材质>_BaseColor / _Roughness / _Normal / _Metallic / _AO，材质命名 M_<表面>；',
  '- 全部贴图打包进 .blend（File → External Data → Pack Resources），不要引用外部文件；',
  '【模型规范】',
  '- 单位米，Z 轴朝上；每个部件的原点放在底面中心或拼接点，缩放和旋转都已应用；',
  '- 每个网格都要有展开好的 UV（不重叠、不拉伸，同一模型里贴图密度一致）；名字写清是哪个部件的哪一部分（如 Track_Straight_Surface），不要 Body.001、Trim 这种通用名；',
  '- 每个网格只挂自己用到的材质，同一类表面共用一个材质，不要每个物体都挂几十个纯色材质槽；',
  '- 倒角等修改器直接应用；曲面用四边面，不留五边以上的面；合并重复顶点，不留开口的面片，法线朝外；',
  '- 只放一个场景；拼接件的拼接点用 SOCKET_ 开头的空物体挂在网格下面。',
].join('\n')

/** 透明背景的那一行：绿幕时让它画纯绿平涂底，保存时再抠成透明（ChatGPT 网页直接出的透明底有时带棋盘格或半透明脏边） */
export function transparentLine(a: BriefArgs) {
  return a.transparent_mode === 'green'
    ? '背景：主体以外全部是纯绿色 #00FF00 平涂（绿幕，之后要抠成透明），背景上不要阴影、渐变、纹理、地面；主体里不要用纯绿色，主体边缘干净完整'
    : '背景：透明背景（PNG，主体以外完全透明，不要画棋盘格），主体边缘干净完整'
}

export const clampCount = (c: unknown) => Math.min(Math.max(Math.round(Number(c) || 1), 1), 4)

/** ChatGPT 实际只出三种画幅（方图、横版 3:2、竖版 2:3）；其他比例写明「按最接近的出、留裁切余量」，免得主体被裁掉 */
export function describeAspect(r: string) {
  const t = String(r).trim().replace('：', ':')
  const m = /^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)$/i.exec(t)
  if (!m) return t
  const v = Number(m[1]) / Number(m[2])
  if (Math.abs(v - 1) < 0.01) return `${t}（方图）`
  if (Math.abs(v - 1.5) < 0.01) return `${t}（横版）`
  if (Math.abs(v - 2 / 3) < 0.01) return `${t}（竖版）`
  return `${t}（如果不能直接出这个比例，就出最接近的${v > 1 ? '横版' : '竖版'}，主体放在中间，四周留出能裁成 ${t} 的余量）`
}

/**
 * 带参考图时怎么用它（reference_mode）：
 * - match（有参考图时的默认）：参考图就是目标效果，照着出一张一模一样的；需求单只补充用途和必须与参考图不同的地方
 * - style：只取参考图的画风，画的内容按需求单
 * - loose：参考图只是辅助，以需求单为准（以前的行为）
 */
export function referenceMode(a: BriefArgs): 'match' | 'style' | 'loose' | null {
  if (!a.reference_images?.length) return null
  const m = String(a.reference_mode || 'match')
    .trim()
    .toLowerCase()
  return m === 'style' || m === 'loose' ? m : 'match'
}

/** 照参考图出图：文字越多模型越按文字画、越不像参考图，所以只写用途和与参考图不同的地方 */
function buildMatchPrompt(a: BriefArgs) {
  const n = clampCount(a.count)
  const many = (a.reference_images?.length ?? 0) > 1
  const lines = [
    `请直接调用图像生成，照着附件参考图生成${n > 1 ? ` ${n} 张` : '一张'}图片。不要先回复文字，也不要追问。`,
    `参考图${many ? '（多张时第一张是主参考，其余是补充）' : ''}就是目标效果：画的内容、造型比例、排列方式、配色、笔触、材质质感、磨损和细节的密度、明暗光影、整体风格，全部和参考图一模一样，像同一位画师用同一套画法画出来的。` +
      '下面的需求单只补充用途和必须与参考图不同的地方；需求单没提到的一律照参考图，不要自行简化、换画法或换配色。',
  ]
  if (a.purpose) lines.push(`用途：${a.purpose}`)
  if (String(a.prompt || '').trim()) lines.push(`与参考图不同的地方（只改这些，其余照参考图）：${a.prompt}`)
  if (a.details) lines.push(`关键细节（务必画对）：${a.details}`)
  lines.push(`风格：和参考图完全一致${a.style ? `（${a.style}）` : ''}`)
  lines.push(
    `表面光滑度：和参考图一致，照参考图里每种材质的样子画：哑光还是反光、粗糙还是光滑、高光的大小和亮度、表面颗粒的粗细${a.surface ? `（${a.surface}）` : ''}`,
  )
  if (a.aspect_ratio) lines.push(`画幅：${describeAspect(a.aspect_ratio)}`)
  if (a.transparent_background) lines.push(transparentLine(a))
  else if (a.background) lines.push(`背景：${a.background}`)
  if (a.text) lines.push(`图中文字（逐字照写，字形清晰，不增不减）：「${a.text}」`)
  else lines.push('图中文字：不出现任何文字、字母、数字、水印或签名')
  if (a.avoid) lines.push(`不要出现：${a.avoid}`)
  if (a.extra) lines.push(`其他要求：${a.extra}`)
  return lines.join('\n')
}

/** 顺序：用途在前（决定构图、留白和细节密度）→ 画面 → 必须画对的细节 → 风格 → 画幅 → 背景 → 文字 → 参考图 → 约束 */
export function buildPrompt(a: BriefArgs) {
  const p = buildBrief(a)
  return a.blender_model ? `${p}\n${BLENDER_LINE}` : p
}

function buildBrief(a: BriefArgs) {
  if (a.raw) return String(a.prompt ?? '')
  const refMode = referenceMode(a)
  if (refMode === 'match') return buildMatchPrompt(a)
  const n = clampCount(a.count)
  const lines = [
    n > 1
      ? `请直接调用图像生成，按下面的需求单生成 ${n} 张图片（同一需求的 ${n} 个不同方案，构图 / 姿态 / 细节各有变化）。不要先回复文字，也不要追问；没写到的地方按用途自行合理补全。`
      : '请直接调用图像生成，按下面的需求单生成一张图片。不要先回复文字，也不要追问；没写到的地方按用途自行合理补全。',
  ]
  if (a.purpose) lines.push(`用途：${a.purpose}`)
  lines.push(`画面：${a.prompt}`)
  if (a.details) lines.push(`关键细节（务必画对）：${a.details}`)
  if (a.style) lines.push(`风格：${a.style}`)
  if (a.surface) lines.push(`表面光滑度：${a.surface}`)
  else if (refMode === 'style')
    lines.push(
      '表面光滑度：和参考图一致，照参考图里每种材质的样子画：哑光还是反光、粗糙还是光滑、高光的大小和亮度、表面颗粒的粗细',
    )
  if (a.aspect_ratio) lines.push(`画幅：${describeAspect(a.aspect_ratio)}`)
  if (a.transparent_background) lines.push(transparentLine(a))
  else if (a.background) lines.push(`背景：${a.background}`)
  if (a.text) lines.push(`图中文字（逐字照写，字形清晰，不增不减）：「${a.text}」`)
  else lines.push('图中文字：不出现任何文字、字母、数字、水印或签名')
  if (refMode === 'style')
    lines.push(
      '参考图：见附件，只取它的画风，并且要和它完全一致：着色方式、笔触、线条、色板、材质质感、细节密度都照参考图；画的内容按需求单。',
    )
  else if (refMode)
    lines.push('参考图：见附件，按需求单参考其中的造型 / 配色 / 风格，需求单与参考图冲突时以需求单为准。')
  if (a.avoid) lines.push(`不要出现：${a.avoid}`)
  if (a.extra) lines.push(`其他要求：${a.extra}`)
  return lines.join('\n')
}

const normText = (x: unknown) => String(x || '').replace(/[\s，。、,.!！?？；;：:「」"'“”‘’（）()]/g, '')
const LINT = {
  quality:
    /8k|4k|高清|超清|超高清|高质量|最佳质量|杰作|大师之作|masterpiece|best quality|ultra[- ]?detailed|trending|award/gi,
  vague: /好看|漂亮|美丽|酷炫|炫酷|帅气|高级感|有感觉|有氛围|有故事感|有质感|精美|完美|惊艳|震撼|大气/g,
  negation: /(不要|不能|别|禁止|避免|不准|不得|勿)[^，。,;；]{0,12}|没有(文字|水印|背景|边框|阴影|签名)/g,
  ratio: /\b\d{1,2}\s*[:：]\s*\d{1,2}\b|横版|竖版|方图/g,
  styleWord: /(画风|风格|着色|渲染风|赛璐璐|低多边形|像素画|水彩|厚涂|扁平化?插画)/g,
  quoted: /[「“"]([^」”"]{1,40})[」”"]/,
  editVague: /好看一点|再好一点|更好看|更高级|优化一下|感觉不对|美化|改好|调好|弄好/g,
}
const uniq = <T>(arr: T[]) => [...new Set(arr)]
const hits = (s: string, re: RegExp) => uniq((s.match(re) || []).map((x) => x.trim()))

export function lintBrief(a: BriefArgs) {
  const errors: string[] = []
  const warnings: string[] = []
  if (a.raw) {
    const req = normText(a.user_request)
    const p = normText(a.prompt)
    if (req && p && req === p)
      warnings.push('raw：发送的就是用户原话。raw 只用于同一对话里的简短追问或用户明确要求原样发送，新需求要拆成需求单')
    return { errors, warnings }
  }
  const prompt = String(a.prompt || '')
  const ratioOk = (r: unknown) => /^\s*\d+(\.\d+)?\s*[:：x×]\s*\d+(\.\d+)?\s*$/i.test(String(r))
  if (a.reference_mode && !/^(match|style|loose)$/i.test(String(a.reference_mode).trim()))
    errors.push(
      `reference_mode：「${a.reference_mode}」不认识 → 填 match（照参考图出一模一样的）、style（只取画风）或 loose（参考图只是辅助）`,
    )
  if (a.reference_mode && !a.reference_images?.length)
    warnings.push('reference_mode：没传参考图，这个参数不起作用 → 用 reference_images 传本地图片路径')
  if (referenceMode(a) === 'match') {
    // 照参考图出图：参考图就是需求，只要用户原话；prompt 只写与参考图不同的地方（可以不写），style 不用写
    if (!String(a.user_request || '').trim())
      errors.push('user_request：缺用户原话 → 把用户怎么说的原样填进来（只记录、不发送）')
    if (a.aspect_ratio && !ratioOk(a.aspect_ratio))
      errors.push(`aspect_ratio：「${a.aspect_ratio}」不是比例 → 写成 1:1、3:2、2:3 这样的格式`)
    const q = hits(prompt, LINT.quality)
    if (q.length) warnings.push(`prompt：有质量堆砌词「${q.join('、')}」→ 删掉`)
    if (prompt.length > 300)
      warnings.push(
        `prompt：照参考图出图时写了 ${prompt.length} 字 → 这里只写必须与参考图不同的地方；文字越多，模型越按文字画、越不像参考图。要大改内容、只留画风时用 reference_mode: "style"`,
      )
    if (/(纯色|平涂|均匀|简化|简洁)/.test(prompt + (a.style || '')))
      warnings.push(
        'prompt / style：出现「纯色 / 平涂 / 均匀 / 简化」这类词 → 会把参考图里的笔触和细节抹掉；除非参考图本来就是这样，否则删掉',
      )
    return { errors, warnings }
  }
  if (!String(a.user_request || '').trim())
    errors.push('user_request：缺用户原话 → 把用户怎么说的原样填进来（只记录、不发送），工具据此核对没有照抄')
  if (!String(a.purpose || '').trim())
    errors.push('purpose：缺用途 → 写「素材类型 + 用在哪 + 显示多大」，如「游戏背包道具图标，显示 128px」')
  if (!String(a.surface || '').trim() && referenceMode(a) !== 'style')
    errors.push(
      'surface：缺表面光滑度 → 逐种材质写清是哑光还是反光、粗糙还是光滑、高光的大小和亮度，如「毛发哑光无高光；皮革半哑光、有宽而弱的高光；金属扣光滑、有小而亮的高光」。模型贴图尤其不能缺：不写的话模型常画成一层油亮的塑料。平面图形、线稿这类没有材质感的写「平涂，无材质感、无高光」',
    )
  else if (a.surface && normText(a.surface).length < 6)
    warnings.push(`surface：「${a.surface}」太笼统 → 按材质分别写：哪种材质、哑光还是反光、高光多大多亮`)
  if (!String(a.style || '').trim())
    errors.push(
      'style：缺风格 → 写「画种 + 着色 + 线条 + 色板 + 细节密度」，如「低多边形 3D 卡通，赛璐璐两阶着色，粗深色描边，暖橙为主」',
    )
  if (!String(a.aspect_ratio || '').trim())
    errors.push('aspect_ratio：缺画幅 → 图标 / 头像 1:1，场景 / 设定图 3:2，立绘 / 海报 2:3')
  else if (!ratioOk(a.aspect_ratio))
    errors.push(`aspect_ratio：「${a.aspect_ratio}」不是比例 → 写成 1:1、3:2、2:3 这样的格式`)
  if (normText(prompt).length < 12)
    errors.push(
      `prompt：太简略（「${prompt.slice(0, 30)}」）→ 按「场景 / 背景 → 主体外观 → 动作姿态 → 构图镜头（景别、视角、主体占比）→ 光线」写看得见的描述`,
    )
  const req = normText(a.user_request)
  const p = normText(prompt)
  if (req && p && (p === req || (req.includes(p) && p.length >= req.length * 0.6)))
    errors.push(
      'prompt：基本就是用户原话 → 不能原样转发。拆成主体外观、姿态、构图、场景、光线写进 prompt；用途、风格、细节、背景、文字各填对应参数，缺的按项目和用途补全',
    )
  const q = hits(prompt, LINT.quality)
  if (q.length)
    warnings.push(
      `prompt：有质量堆砌词「${q.join('、')}」→ 删掉，它们没用还会带偏风格；想要精细就写具体的材质、细节和光线`,
    )
  const v = hits(prompt, LINT.vague)
  if (v.length)
    warnings.push(
      `prompt：有画不出来的形容词「${v.join('、')}」→ 换成看得见的描述（造型、颜色、材质、姿态、光线），如「酷炫」→「黑钢刃身带冷蓝发光纹路」`,
    )
  const n = hits(prompt, LINT.negation)
  if (n.length)
    warnings.push(
      `prompt：画面描述里有否定句「${n.join('、')}」→ 不要的东西移到 avoid（会变成单独的「不要出现」清单），夹在画面里模型常常反而画出来`,
    )
  const r = hits(prompt, LINT.ratio)
  if (r.length)
    warnings.push(`prompt：写了画幅「${r.join('、')}」→ 画幅只填 aspect_ratio，prompt 里写主体在画面里的位置和占比`)
  const st = hits(prompt, LINT.styleWord)
  if (st.length && String(a.style || '').trim())
    warnings.push(
      `prompt：混进了风格描述「${st.join('、')}」→ 画风只写在 style 里，prompt 只写画面内容，两处不一致时模型会混用`,
    )
  const quoted = LINT.quoted.exec(prompt)
  if (quoted && !a.text)
    warnings.push(
      `prompt：引号里的「${quoted[1]}」像是要画在图上的字 → 要出现在图里就填进 text（逐字照写）；不要文字就去掉引号。现在没填 text，工具会要求图中不出现任何文字`,
    )
  if (prompt.length > 700)
    warnings.push(`prompt：太长（${prompt.length} 字）→ 一张图只讲一件事，删掉次要细节；必须画对的 1–3 点放 details`)
  if (a.details) {
    const k = String(a.details)
      .split(/[；;。\n]/)
      .map((x) => x.trim())
      .filter(Boolean).length
    if (k > 3) warnings.push(`details：列了 ${k} 条 → 只留最想画对的 1–3 条，其余写进 prompt，强调太多等于没强调`)
  }
  if (a.transparent_background && a.background)
    warnings.push(
      `background：和 transparent_background 冲突（「${a.background}」）→ 要透明就去掉 background；要场景背景就关掉透明`,
    )
  if (a.transparent_background && /(场景|背景是|背景为|天空|森林|房间|草地上|街道)/.test(prompt))
    warnings.push('prompt：要透明背景却描述了场景 → 透明背景时 prompt 只写主体，脚下小块地面之类的也会被保留成不透明')
  if (a.text && /文字|字母|字/.test(String(a.avoid || '')))
    warnings.push(`avoid：写了不要文字，但 text 要求画字「${a.text}」→ 两者矛盾，去掉 avoid 里的文字项`)
  if (a.text && String(a.text).length > 20)
    warnings.push(`text：「${String(a.text).slice(0, 20)}…」太长 → 图里的字越短越不容易错，长文案留到后期排版`)
  if (/(参考图|附件|同一个|保持一致)/.test(prompt) && !a.reference_images?.length)
    warnings.push(
      'reference_images：prompt 提到参考图 / 保持一致，但没传参考图 → 用 reference_images 传本地图片路径，否则模型看不到',
    )
  return { errors, warnings }
}

/** 有必须改的就抛错（不发送、不耗额度），否则返回要改进的提示 */
export function checkBrief(a: BriefArgs) {
  const { errors, warnings } = lintBrief(a)
  if (errors.length)
    throw new BridgeError(
      [
        `提示词没有发送（需求单有 ${errors.length} 处必须改，不耗额度）。按下面改完再调用，不要换个说法绕过：`,
        ...errors.map((x, i) => `${i + 1}. ${x}`),
        ...(warnings.length ? ['顺带要改进的：', ...warnings.map((x) => `- ${x}`)] : []),
        '写法见技能 gpt-image 的 prompt-guide.md。',
      ].join('\n'),
      'bad-prompt',
    )
  return warnings
}

/** 图上相对坐标 → 「右上角（距左 78%、距上 15%）」 */
export function describePos(x: number, y: number) {
  const h = x < 0.34 ? '左' : x > 0.66 ? '右' : '中'
  const v = y < 0.34 ? '上' : y > 0.66 ? '下' : '中'
  const area = (
    {
      上左: '左上角',
      上中: '上方',
      上右: '右上角',
      中左: '左侧',
      中中: '正中',
      中右: '右侧',
      下左: '左下角',
      下中: '下方',
      下右: '右下角',
    } as Record<string, string>
  )[v + h]
  return `${area}（距左 ${Math.round(x * 100)}%、距上 ${Math.round(y * 100)}%）`
}

export interface Region {
  x: number
  y: number
  note: string
}

/** 改图意见：空泛的说法改不准 */
export function lintEdit(instruction: string, regions: Region[]) {
  const w: string[] = []
  const vi = hits(instruction, LINT.editVague)
  if (vi.length)
    w.push(
      `instruction：「${vi.join('、')}」太空泛 → 写成「位置 + 现状 → 目标」，如「火把火焰（右上）：橙黄 → 冷蓝，形状不变」`,
    )
  regions.forEach((r, i) => {
    const vr = hits(r.note, LINT.editVague)
    if (vr.length) w.push(`regions[${i}].note：「${vr.join('、')}」太空泛 → 写清这个位置现在是什么、要改成什么`)
    else if (normText(r.note).length < 4) w.push(`regions[${i}].note：「${r.note}」太短 → 写清要改成什么样`)
  })
  if (regions.length > 3) w.push(`regions：一次改了 ${regions.length} 处 → 一次 1–3 处效果最稳，多的分几轮`)
  return w
}

/**
 * 改本地图片的提示词：ChatGPT 的编辑器只能改对话里生成的图，所以原图作为第一张附件上传，要求在它的基础上改。
 * Agent 工具 gpt_image_edit 的 image_path 和面板生图提供方的 edit 共用这一份，两边说法一致
 */
export function localEditPrompt(o: {
  instruction: string
  regions: Region[]
  refs: number
  removeBackground?: boolean
}) {
  const lines = [
    '请直接调用图像生成：附件里的第一张图是要修改的原图，在它的基础上修改，输出修改后的新图（不要只回复文字，也不要追问）。',
  ]
  if (o.refs) lines.push(`其余 ${o.refs} 张附件是参考图，只参考其中的造型 / 配色 / 风格。`)
  if (o.instruction) lines.push(`修改要求：${o.instruction}`)
  o.regions.forEach((r, i) => lines.push(`${i + 1}. 画面${describePos(r.x, r.y)}：${r.note}`))
  if (o.removeBackground) lines.push('把背景完全移除，输出带透明通道的 PNG（背景真透明，不要画白底或棋盘格）。')
  lines.push('除上述修改外，主体造型、配色、风格、构图、画幅保持与原图一致。')
  return lines
}
