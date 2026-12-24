/**
 * 给 Agent 的三个工具（MCP 服务 gpt-image，面板挂进对话）：生图（单张 / 批量合在一个工具里，用 items 区分）、改图、查状态。
 * 原版有五个工具（含批量、列对话），面板 ADR 0067 要求同一对象的操作并进少数几个工具：批量并进生图，列对话并进状态。
 * 返回一律是紧凑 JSON（content 一个 text 块 + 同一份 structuredContent），对话里的生图卡片按它画缩略图。
 */
import type { McpCallContext, McpResult, McpTool } from '../../../sdk/server.ts'
import { TOOL_EDIT, TOOL_GENERATE, TOOL_STATUS, type ImageJob } from '../../shared/gpt-image/types.ts'
import { BridgeError } from './host.ts'
import { jobView, type BoxJob, type ImageJobBox } from './jobs.ts'
import type { CallEnv, GenerateArgs, Service } from './service.ts'

export interface ToolDeps {
  service: Service
  /** 这个对话的状态（给 gptimage_status） */
  status: (owner: string) => Promise<Record<string, unknown>>
  /** 这个对话默认存哪（插件参数 outDir，空时是对话目录下的 images/） */
  outDir: (taskId: string, cwd: string) => string
  /** 任务箱：给了 wait_sec、或面板外的接入方调用时，任务登记在这里，等不到就交回任务号（jobs.ts） */
  box?: ImageJobBox
}

/** 一次绑定的调用方：面板对话（taskId）或面板外的接入方（ext:<key>） */
export interface ToolRun {
  taskId: string
  cwd: string
  /** 面板外的接入方：显示名；有它时默认最多等 EXTERNAL_WAIT_SEC 秒 */
  client?: string
}

/** 面板外：外部 CLI 一次调用多半 60 秒超时（Codex 默认 tool_timeout_sec 60），留出余量 */
export const EXTERNAL_WAIT_SEC = 45
const MAX_WAIT_SEC = 50

const str = (description: string) => ({ type: 'string', description })
const bool = (description: string) => ({ type: 'boolean', description })
const num = (description: string) => ({ type: 'number', description })
const strs = (description: string) => ({ type: 'array', items: { type: 'string' }, description })

/** 需求单的几个字段：生图的公共参数、批量的每一项都用 */
const BRIEF = {
  purpose: str(
    '用途：素材类型 + 用在哪 + 显示多大，如「游戏背包里的道具图标，显示 128px」「角色设定参考图」「宣传海报主视觉」。',
  ),
  prompt: str(
    '画面：按「场景 / 背景 → 主体（外观、颜色、材质）→ 动作姿态表情 → 构图镜头（景别、视角、主体占比、留白）→ 光线」写看得见的具体描述，不写否定句、不堆质量词。raw=true 时原样发给 ChatGPT。批量时不填，写在 items 里。',
  ),
  surface: str(
    '表面光滑度：逐种材质写清哑光还是反光、粗糙还是光滑、高光的大小和亮度、表面颗粒粗细，如「毛发哑光无高光；皮革半哑光；金属扣光滑、有小而亮的高光」。没有参考图可依时必填（reference_mode 为 match / style 时默认照参考图，可以不填）。模型贴图、材质贴图尤其要写，不写常画成一层油亮的塑料；平面图形写「平涂，无材质感、无高光」。',
  ),
  details: str('最想画对的 1–3 个细节（会单独一行强调），如「左手握的是提灯不是火把；项圈上的铃铛是金色」。'),
  style: str(
    '风格：画种 + 着色 + 线条 + 色板 + 细节密度，如「低多边形卡通，赛璐璐两阶着色，深棕细描边，暖橙主色配青绿点缀」。',
  ),
  aspect_ratio: str(
    '画幅：1:1（方图）、3:2（横版）、2:3（竖版）是 ChatGPT 原生输出；16:9 等会按最接近的出图并留裁切余量。',
  ),
  background: str('背景要求（transparent_background=true 时忽略），如「纯色浅灰 #E6E6E6」「黄昏森林空地，虚化」。'),
  text: str('图里要出现的文字（逐字照写）。不填则要求图中不出现任何文字和水印。'),
  count: num('同一需求一次要几张不同方案（1–4，默认 1）。ChatGPT 有时会少出，结果的 notes 里会注明。'),
  transparent_background: bool('要透明背景（图标、贴花、UI 元素）。保存后会核对 PNG 是不是真透明。'),
  via: {
    type: 'string',
    enum: ['auto', 'chatgpt', 'dot'],
    description:
      '在哪出图：auto（默认）按插件设置（面板里的默认做法）；chatgpt 普通 ChatGPT 对话；dot 交给 Dot（chatgpt.com/dots 里的聊天助手，会先想再画，慢，一次一张排队），链接用 dot_url，没传用插件设置里的、再没有用上次传过的。用户点名要 Dot 出时才传 dot。',
  },
  dot_url: str(
    'Dot 对话的链接（https://chatgpt.com/dots/…）。传了就走这个 Dot（via 不用再写 dot，via=chatgpt 时不走），不需要插件设置；插件会记住，之后不传也用它。用户给了 Dot 链接、或者报错说不知道用哪个 Dot 时传。',
  ),
  transparent_mode: {
    type: 'string',
    enum: ['native', 'green'],
    description:
      '透明背景怎么做（只在 transparent_background=true 时有效）：native 让 ChatGPT 直接出透明 PNG；green 让它画纯绿底，保存时自动抠成透明（边缘常常更干净，主体里不能有纯绿色）。不填按插件设置（默认 native）。',
  },
  blender_model: bool(
    '同时要一个可编辑的 Blender 模型：一律交给 Dot 出（链接用 dot_url，或插件设置里的、上次传过的），Dot 回复里附上 .blend 文件，插件取回后存在图片旁边，结果的 models 列出路径。只在用户要模型、或之后要在 Blender 里改造型时才设 true。照一张已有的图建模：reference_images 传这张图，raw=true，prompt 写「把附件这张图做成可编辑的 Blender 模型」。',
  ),
  avoid: str('不要出现的东西，如「文字、水印、边框」。'),
  extra: str('其他技术约束：四周留边、可平铺、多视图一致等。'),
  reference_images: strs(
    '参考图本地路径（png/jpg/webp，相对路径按对话的工作目录算），作为附件上传。传了参考图默认就是「照参考图出一模一样的」（见 reference_mode）。',
  ),
  reference_mode: {
    type: 'string',
    enum: ['match', 'style', 'loose'],
    description:
      '怎么用参考图。match（默认）：参考图就是目标效果，内容和风格都照它出一模一样的；这时只有 user_request 必填，prompt 只写必须与参考图不同的地方（没有就不填），不要用文字重新描述参考图。style：只取画风，内容按需求单（一组内容各不相同、只要画风一致的批量用它）。loose：参考图只是辅助，以需求单为准。',
  },
}

/** 生图和改图共用的执行参数 */
const RUN = {
  conversation: str(
    '在本对话开过的哪个 ChatGPT 对话里做：对话 id 或链接（见结果的 conversation 或 gptimage_status 的 conversations）。不能用别的对话或用户自己的 ChatGPT 对话。',
  ),
  activate_tab: bool('生成时把页签切到前台（后台页签偶尔卡住时再用）。'),
  name: str('文件名前缀（不含扩展名），默认取自 prompt。'),
  output_path: str(
    '保存位置：文件路径（多张时自动加 _2、_3）或以 / 结尾的目录；相对路径按对话的工作目录算。默认存到对话目录的 images/（插件参数可改）。',
  ),
  timeout_sec: num('等出图的超时秒数，默认 300（多张按张数放宽），范围 30–1800。'),
  ignore_quota: bool('刚报过额度受限时默认直接失败（熔断）；用户确认额度已恢复时才设 true。'),
  write_metadata: bool('在图片旁写同名 .json 生成记录（提示词、参数、对话），默认 true。'),
  wait_sec: num(
    `在工具里最多等几秒（1–${MAX_WAIT_SEC}）。到时还没出图就返回 { job, state: "running" }，任务接着跑，再用 gptimage_status action=wait job=<job> 取结果（也等最多 ${MAX_WAIT_SEC} 秒）。默认：Agent 面板的对话里一直等到出图；面板外（终端里的 Claude Code、Codex 等）${EXTERNAL_WAIT_SEC} 秒。`,
  ),
}

const GENERATE_SCHEMA = {
  type: 'object',
  properties: {
    user_request: str(
      '用户的原话（只记进生成记录、用来核对，不发给 ChatGPT）。不能把它直接当 prompt：先拆成需求单再填各参数。',
    ),
    ...BRIEF,
    items: {
      type: 'array',
      description:
        '批量：一组内容不同的图（一套图标、多个道具），最多 12 项，单项失败不影响其余项。每项是字符串（只写画面）或对象 { prompt, details?, text?, purpose?, surface?, background?, name?, style?, aspect_ratio?, count?, avoid?, extra?, transparent_background?, transparent_mode?, reference_images?, output_path? }，项里的同名参数覆盖公共值。给了 items 就不填 prompt。',
      items: {
        anyOf: [
          { type: 'string' },
          { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
        ],
      },
    },
    parallel: bool(
      '批量时：true 每项各开一个新对话同时生成（快，受并发上限约束）；默认 false 同一对话串行（风格更连贯）。',
    ),
    name_prefix: str('批量时的文件名前缀，自动加 _01、_02…'),
    output_dir: str('批量时的保存目录。'),
    stop_on_error: bool('批量时某项失败就停（默认继续；取消或额度受限时总是停）。'),
    new_chat: bool(
      '开一个新 ChatGPT 对话来生成。默认 false：沿用本对话当前的 ChatGPT 对话，风格连贯、之后好改图。想同时出几张不相干的图时每次调用都设 true。',
    ),
    ...RUN,
    use_image_tool: bool('先尝试在输入框的工具菜单里切到「创建图片」，默认 false（靠提示词就能触发生图）。'),
    raw: bool('true 时不套需求单模板，prompt 原样发送（适合在同一对话里说「把刚才那张改成……」）。'),
    return_image: bool('true 时把图片内容直接附在结果里（大图很占上下文，一般用读图片的方式看文件即可）。'),
  },
  // 照参考图出图（reference_mode=match）只要原话；其余必填项由需求单检查按模式报，报错里写清怎么补
  required: ['user_request'],
  additionalProperties: false,
}

const EDIT_SCHEMA = {
  type: 'object',
  properties: {
    image_path: str(
      '要改的本地图片（png/jpg/webp/gif）。给了就上传这张图在它的基础上改；不给就改本对话 ChatGPT 对话里已生成的图（在 ChatGPT 的图像编辑器里改）。',
    ),
    instruction: str('整体修改要求，如「把火把换成提灯，夜晚光照」。'),
    regions: {
      type: 'array',
      description:
        '局部修改意见：[{ x, y, note }]，x/y 是图上的相对坐标（0–1，左上为 0,0），note 是这一处要怎么改。先看原图再定坐标。',
      items: {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' }, note: { type: 'string' } },
        required: ['x', 'y', 'note'],
      },
    },
    region_mode: {
      type: 'string',
      enum: ['comment', 'text'],
      description:
        'comment：用编辑器的「添加评论」在图上打点（默认）；text：把位置写成文字放进修改要求（打点不可用时的兜底）。',
    },
    remove_background: bool('把背景去掉（透明 PNG），保存后核对是不是真透明。'),
    foreground: {
      type: 'string',
      enum: ['auto', 'never'],
      description: 'auto（默认）：页签在后台时编辑器打不开，就临时切到前台做完再切回；never：不切，打不开就报错。',
    },
    image_index: num('改 ChatGPT 对话里哪张图：1 = 最新一张（默认），2 = 倒数第二张……'),
    reference_images: BRIEF.reference_images,
    extra: BRIEF.extra,
    new_chat: bool('只对 image_path 有效：开新 ChatGPT 对话来改这张本地图。'),
    ...RUN,
  },
  additionalProperties: false,
}

/** 工具结果：紧凑 JSON + 同一份 structuredContent；要附图时 content 多几个图片块（面板这时会去掉 structuredContent） */
function result(obj: Record<string, unknown>, images: { base64: string; mime: string }[] = []): McpResult {
  const content: McpResult['content'] = [{ type: 'text', text: JSON.stringify(obj) }]
  for (const img of images) content.push({ type: 'image', data: img.base64, mimeType: img.mime })
  return { content, structuredContent: obj, isError: obj.ok === false && !obj.items ? true : undefined }
}

function errorResult(e: unknown): McpResult {
  const err = e as BridgeError
  const obj = { ok: false, error: err.message, ...(err.code ? { code: err.code } : {}) }
  return { content: [{ type: 'text', text: JSON.stringify(obj) }], structuredContent: obj, isError: true }
}

const STATUS_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'wait', 'jobs', 'cancel'],
      description:
        'status（默认）：扩展、页签、额度、你开过的 ChatGPT 对话；wait：等 job 出结果（最多 wait_sec 秒，出了直接带结果）；jobs：列你最近的任务；cancel：取消 job。',
    },
    job: str('wait / cancel 用：生图返回的任务号（j_ 开头）。'),
    wait_sec: num(`wait 最多等几秒（1–${MAX_WAIT_SEC}，默认 ${EXTERNAL_WAIT_SEC}）。`),
  },
  additionalProperties: false,
}

const clampWait = (v: unknown, def: number) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 1), MAX_WAIT_SEC) : def
}

/** 任务箱里的任务 → 工具结果：做完了就是原来的结果，没做完给任务号和下一步 */
function boxResult(j: BoxJob): McpResult {
  if (j.state !== 'running' && j.result) return result({ ...j.result, job: j.id })
  return result({
    ok: true,
    job: j.id,
    state: 'running',
    overall: j.overall ?? 0,
    ...(j.note ? { message: j.note } : {}),
    next: `还没出图，任务在接着跑：调 gptimage_status action=wait job=${j.id} 取结果`,
  })
}

/** 一轮对话的工具（cwd、taskId 都按这一轮绑定）；面板外的接入方也用这一份（run.client） */
export function gptImageTools(d: ToolDeps, run: ToolRun): McpTool[] {
  const env = (c: Pick<McpCallContext, 'signal' | 'progress'>): CallEnv => {
    let last = ''
    return {
      owner: run.taskId,
      cwd: run.cwd,
      outDir: d.outDir(run.taskId, run.cwd),
      signal: c.signal,
      clientName: run.client,
      // 进度一行一行显示在工具那一行的输出里：只在文字变了时报，心跳不刷屏
      onProgress: (text: string, job: ImageJob) => {
        const line = `${Math.round(job.overall)}% ${text}`
        if (line !== last) c.progress?.((last = line))
      },
    }
  }
  /**
   * 给了 wait_sec 或面板外的调用：登记进任务箱跑，最多等这么久；没给（面板对话）直接跑到出图。
   * 交给任务箱后，这次调用结束（CLI 超时、这一轮结束）不取消任务，只有 Agent 调 cancel 才取消
   */
  const runTool = async (
    tool: 'generate' | 'edit' | 'batch',
    args: Record<string, unknown>,
    c: McpCallContext,
    direct: () => Promise<McpResult>,
    work: (e: CallEnv) => Promise<Record<string, unknown>>,
  ) => {
    const def = run.client ? EXTERNAL_WAIT_SEC : 0
    const waitSec = clampWait(args.wait_sec, def)
    if (!waitSec || !d.box) return direct()
    const e0 = env(c)
    const job = d.box.start(
      {
        owner: run.taskId,
        client: run.client ?? '',
        tool,
        title: String(args.prompt ?? args.instruction ?? args.user_request ?? '').slice(0, 80),
        args,
        cwd: run.cwd,
        outDir: e0.outDir,
      },
      (ctl) =>
        work({
          ...e0,
          signal: ctl.signal,
          onHostJob: ctl.hostJob,
          onProgress: (text, j) => {
            ctl.progress(j.overall, text)
            e0.onProgress?.(text, j)
          },
        }),
    )
    return boxResult((await d.box.wait(run.taskId, job.id, waitSec * 1000, c.signal)) ?? job)
  }
  return [
    {
      name: TOOL_GENERATE,
      description:
        '用用户浏览器里已登录的 ChatGPT 网页（GPT 生图）生成图片，存到本地并返回文件路径。参数是一张需求单：用途、画面、细节、风格、画幅分开写，' +
        '写得太笼统、把用户原话直接当画面会被退回（不耗额度）。只在本对话自己开的 ChatGPT 对话里发消息：默认沿用当前的，new_chat 另开。' +
        '同一 ChatGPT 对话里的任务排队，不同对话并发。一张通常 30–120 秒：在 Agent 面板里工具等到出图再返回；在面板外最多等 wait_sec（默认 45 秒），没出图返回任务号，再用 gptimage_status action=wait 取。返回后用读图片的方式打开 files 检查。' +
        'blender_model=true 时交给 Dot 出，回复里附带的可编辑 Blender 模型（.blend）存在图片旁边，路径在结果的 models。' +
        '写法见技能 gpt-image。',
      inputSchema: GENERATE_SCHEMA,
      guide: {
        title: 'GPT 生图',
        summary: '经浏览器里的 ChatGPT 网页生成图片（单张或一批），存到本地',
        useWhen:
          '用户要画图、出素材（图标、道具、角色设定、概念图、海报、UI 元素）时。先按技能 gpt-image 把需求拆成需求单；一套风格统一的图用 items 批量（同一对话串行），互不相关的多张用 items + parallel=true；用户要 Blender 模型（照图建模、要可编辑的 .blend）时加 blender_model=true',
        avoidWhen:
          '在已有图上改（换颜色、改局部、去背景）用 gptimage_edit；生图出错或想知道扩展连没连上用 gptimage_status',
        group: '生图',
      },
      timeoutSec: 3600,
      call: async (args, c) => {
        try {
          const a = args as GenerateArgs & { items?: unknown[]; return_image?: boolean }
          const batch = Array.isArray(a.items) && a.items.length > 0
          const work = async (e: CallEnv): Promise<Record<string, unknown>> => {
            if (batch) return { ...(await d.service.batch(a as never, e)) }
            const { images: _i, ...r } = await d.service.generate(a, e)
            return { ...r }
          }
          return await runTool(
            batch ? 'batch' : 'generate',
            args,
            c,
            async () => {
              if (batch) return result(await work(env(c)))
              const { images, ...r } = await d.service.generate(a, env(c))
              return result({ ...r }, a.return_image ? images : [])
            },
            work,
          )
        } catch (e) {
          return errorResult(e)
        }
      },
    },
    {
      name: TOOL_EDIT,
      description:
        '在原图的基础上改（而不是重新生成）：整体修改要求、在图上指定位置提修改意见（regions）、去背景。' +
        '原图两种：本对话 ChatGPT 对话里已生成的图（默认，在 ChatGPT 的图像编辑器里改），或本地图片（image_path，上传后在它的基础上改）。结果存成新文件。',
      inputSchema: EDIT_SCHEMA,
      guide: {
        title: 'GPT 改图',
        summary: '在已有图片上局部修改、整体调整或去背景，存成新文件',
        useWhen:
          '用户对生成的图提修改意见，或给了一张本地图要改、要抠掉背景时。先看原图，把要改的地方写成 regions（相对坐标）；透明背景是假的（白底、棋盘格）时用 remove_background',
        avoidWhen: '要一张全新的图用 gptimage_generate；只是裁剪、缩放、转格式这类不需要模型的处理直接用命令行工具',
        group: '生图',
      },
      timeoutSec: 3600,
      call: async (args, c) => {
        try {
          const work = async (e: CallEnv) => ({ ...(await d.service.edit(args as never, e)) })
          return await runTool('edit', args, c, async () => result(await work(env(c))), work)
        } catch (e) {
          return errorResult(e)
        }
      },
    },
    {
      name: TOOL_STATUS,
      description:
        '查 GPT 生图能不能用：浏览器扩展连没连上、版本对不对、有哪些 ChatGPT 页签（登录没有、忙不忙）、额度熔断、正在排队的任务，以及本对话开过的 ChatGPT 对话。' +
        '生图返回了任务号（state: running）时用 action=wait 取结果。',
      inputSchema: STATUS_SCHEMA,
      guide: {
        title: 'GPT 生图状态',
        summary: '查扩展连接、ChatGPT 页签、额度和本对话开过的 ChatGPT 对话',
        useWhen:
          '生图返回 state: running 和任务号时用 action=wait job=<任务号> 取结果；生图报错（扩展没连上、超时、额度受限）后弄清原因再告诉用户，或要指定在哪个 ChatGPT 对话里继续生成时',
        avoidWhen: '正常生图不用先查，直接调 gptimage_generate',
        group: '生图',
      },
      timeoutSec: 60,
      call: async (args, c) => {
        try {
          const action = String(args.action ?? 'status')
          if (action === 'status') return result(await d.status(run.taskId))
          if (!d.box) throw new BridgeError('这里没有任务箱：生图在工具里一直等到出图，不用 wait', 'bad-arg')
          if (action === 'jobs') return result({ ok: true, jobs: d.box.mine(run.taskId).slice(0, 20).map(jobView) })
          const id = String(args.job ?? '').trim()
          if (!id) throw new BridgeError(`action=${action} 要传 job（生图返回的任务号）`, 'bad-arg')
          if (!d.box.get(run.taskId, id))
            throw new BridgeError(
              `没有你的任务 ${id}（任务只保留 24 小时，也只能查自己的）：用 action=jobs 看你最近的任务`,
              'bad-arg',
            )
          if (action === 'cancel')
            return result({ ok: d.box.cancel(run.taskId, id), job: id, note: '已请求取消；已经做完的任务不受影响' })
          const j = await d.box.wait(run.taskId, id, clampWait(args.wait_sec, EXTERNAL_WAIT_SEC) * 1000, c.signal)
          return boxResult(j!)
        } catch (e) {
          return errorResult(e)
        }
      },
    },
  ]
}
