/**
 * 登记成面板的网页生图提供方（面板 server/image-gen/providers.ts）：UI 设计插件这类要出图的插件按 id `gpt-image` 取来调，
 * 不再各自接一遍浏览器扩展（用户 2026-12-02「ChatGPT 网页生图统一走 GPT 生图插件」）。
 * 和 Agent 工具走同一个本机服务：排队、并发上限、额度熔断、页签复用只有一份。
 * 调用方自己拼好了提示词，这里原样发送（不套需求单）；同一个调用方的图复用它开过的 ChatGPT 对话（对话池，最多并发上限个），几张图仍能并发；
 * 调用方给了 conversation 就接着那个对话出（UI 设计让拆解图和原画留在同一个对话里，画风连贯），并经 onConversation 交回这次的对话。
 * edit 在本机原图上改：原图作为附件上传（说法和 Agent 工具 gpt_image_edit 的 image_path 共用 localEditPrompt）。
 */
import { decodePng, encodePng } from '../image.ts'
import { registerImageProvider } from '../image-gen/providers.ts'
import { chromaKey } from '../../shared/raster.ts'
import { localEditPrompt } from './brief.ts'
import { ConvPool } from './conv-pool.ts'
import { convUrl } from './convs.ts'
import { dotPrompt, dotRoute, kindOfPurpose } from './dot-route.ts'
import { convIdOf, type BridgeHost } from './host.ts'
import { readReferences } from './save.ts'

export function registerProvider(o: {
  host: BridgeHost
  t: (zh: string) => string
  maxParallel: () => number
  /** 插件设置：按它决定哪些图交给 Dot */
  config: () => Record<string, unknown>
}) {
  const { host, t } = o
  const pool = new ConvPool(o.maxParallel)
  const run = (p: Parameters<typeof send>[1], req: Common, x: Parameters<typeof send>[3]) =>
    send({ host, t, pool, config: o.config }, p, req, x)
  const offGemini = registerGemini(o)
  const offGpt = registerImageProvider({
    id: 'gpt-image',
    // 取值时再翻译：插件启动时面板的界面语言可能还没定，固定成那一刻的语言会和 detail 不一致
    get name() {
      return t('GPT 生图（ChatGPT 网页）')
    },
    plugin: 'gpt-image',
    parallel: true,
    state: () =>
      !host.listening
        ? { ready: false, detail: host.listenError || t('GPT 生图插件的本机服务没起来') }
        : host.extension
          ? { ready: true, detail: t('经浏览器扩展用 ChatGPT 网页生成') }
          : {
              ready: false,
              detail: t('浏览器扩展没连上：在 设置 → 插件 → GPT 生图 里点「安装到浏览器」，并保持浏览器开着'),
            },
    caps: { references: true, conversation: true, edit: true },
    generate: (req) =>
      run(
        {
          prompt: req.prompt,
          expectCount: Math.max(1, Math.min(4, req.count || 1)),
          references: readReferences(req.references, ''),
        },
        req,
        { count: req.count || 1, summary: req.prompt },
      ),
    edit: (req) => {
      const regions = (req.regions || []).filter((r) => r.note?.trim())
      const instruction = (req.instruction || '').trim()
      if (!instruction && !regions.length) throw new Error(t('改图要给修改要求或至少一条局部意见'))
      const refs = req.references || []
      return run(
        {
          prompt: localEditPrompt({ instruction, regions, refs: refs.length }).join('\n'),
          expectCount: 1,
          references: readReferences([req.image, ...refs], ''),
        },
        req,
        { count: 1, summary: instruction || regions[0]!.note, edit: true },
      )
    },
  })
  return () => {
    offGpt()
    offGemini()
  }
}

/**
 * Gemini 网页生图（2026-12-10 从面板自带扩展搬来，用户定：生图只用一个插件）：同一个浏览器扩展驱动 gemini.google.com 页签，
 * 任务按 gemini 一条队列走（一个页签一次只显示一个对话），不吃 ChatGPT 的额度熔断。
 * Gemini 网页的上传控件没接，所以不收参考图、不能改图；对话用完整地址记（onConversation 交回去的就是地址）
 */
function registerGemini(o: { host: BridgeHost; t: (zh: string) => string }) {
  const { host, t } = o
  return registerImageProvider({
    id: 'gemini',
    get name() {
      return t('Gemini 网页')
    },
    plugin: 'gpt-image',
    parallel: false,
    state: () =>
      !host.listening
        ? { ready: false, detail: host.listenError || t('GPT 生图插件的本机服务没起来') }
        : host.extension
          ? { ready: true, detail: t('经浏览器扩展用 Gemini 网页生成（要在浏览器里登录 Gemini）') }
          : {
              ready: false,
              detail: t('浏览器扩展没连上：在 设置 → 插件 → GPT 生图 里点「安装到浏览器」，并保持浏览器开着'),
            },
    caps: { conversation: true },
    generate: async (req) => {
      const count = Math.max(1, Math.min(4, req.count || 1))
      const r: any = await host.generate(
        {
          prompt: req.prompt,
          expectCount: count,
          site: 'gemini',
          ...(req.conversation?.startsWith('https://gemini.google.com/') ? { conversationUrl: req.conversation } : {}),
        },
        {
          timeoutMs: (4 + count * 2) * 60_000,
          taskId: req.owner || 'plugin',
          summary: req.prompt.slice(0, 80),
          onProgress: (m) => req.onProgress?.(m),
          signal: req.signal,
        },
      )
      if (typeof r?.conversationUrl === 'string' && /\/app\/[\w-]{6,}/.test(r.conversationUrl))
        req.onConversation?.(r.conversationUrl)
      const out: Buffer[] = []
      for (const img of (r?.images ?? []) as { base64: string }[]) {
        let buf: Buffer = Buffer.from(img.base64, 'base64')
        // 网页版做不出真透明：调用方要了绿底，这里抠掉
        if (req.chroma) {
          const dec = decodePng(buf)
          if (dec) buf = encodePng(chromaKey(dec))
        }
        out.push(buf)
      }
      if (!out.length) throw new Error(t('Gemini 没有出图：可能只回了文字，去浏览器里的 Gemini 页签看回复'))
      return out
    },
  })
}

type Common = {
  /** 图的用途（UI 设计传 concept / parts）：插件设置按它决定这张图走不走 Dot */
  purpose?: string
  conversation?: string
  onConversation?: (id: string) => void
  chroma?: boolean
  owner?: string
  onProgress?: (text: string) => void
  signal?: AbortSignal
}

/** generate 和 edit 共用：选对话、发出去、交回对话、抠绿底 */
interface SendCtx {
  host: BridgeHost
  t: (zh: string) => string
  pool: ConvPool
  config: () => Record<string, unknown>
}

async function send(
  x: SendCtx,
  payload: { prompt: string; expectCount: number; references: unknown },
  req: Common,
  o: { count: number; summary: string; edit?: boolean },
) {
  const { host, t, pool } = x
  const owner = req.owner || 'plugin'
  // 插件设置让这类图走 Dot：发进 Dot 的那条长对话（不分对话、不进对话池），排队一张张出
  const dot = dotRoute(x.config(), kindOfPurpose(req.purpose))
  if (dot === 'missing') throw new Error(t('设置了走 Dot 出图，但没填 Dot 链接：在 设置 → 插件 → GPT 生图 里填'))
  // 给了对话就接着那个对话出；没给就从这个调用方的对话池里取（复用空闲的，都忙且没到上限才开新的）
  const lease = dot || req.conversation ? undefined : await pool.acquire(owner, req.signal)
  const target = req.conversation || lease?.conversation
  let r: any
  try {
    r = await host.generate(
      dot
        ? { ...payload, prompt: dotPrompt(payload.prompt), site: 'dot', dotUrl: dot }
        : {
            ...payload,
            ...(target ? { conversationUrl: convUrl(target) } : { newChat: true }),
            activate: false,
            useImageTool: false,
          },
      {
        // Dot 是会先想再画的助手，比直接生图慢得多
        timeoutMs: (dot ? 10 + o.count * 4 : 4 + o.count * 2) * 60_000,
        taskId: owner,
        summary: o.summary.slice(0, 80),
        ...(o.edit ? { edit: true } : {}),
        onProgress: (m) => req.onProgress?.(m),
        signal: req.signal,
      },
    )
  } catch (e) {
    lease?.release(undefined, true)
    throw e
  }
  const conv = dot ? undefined : r?.conversationId || convIdOf(r?.conversationUrl)
  lease?.release(conv)
  if (conv && req.conversation) pool.remember(owner, conv)
  if (conv) req.onConversation?.(conv)
  const out: Buffer[] = []
  for (const img of (r?.images ?? []) as { base64: string }[]) {
    let buf: Buffer = Buffer.from(img.base64, 'base64')
    // 网页版做不出真透明：调用方要了绿底，这里抠掉（不是 PNG、四角不是绿的原样交回）
    if (req.chroma) {
      const dec = decodePng(buf)
      if (dec) buf = encodePng(chromaKey(dec))
    }
    out.push(buf)
  }
  if (!out.length) throw new Error(t('ChatGPT 没有出图：可能只回了文字，去浏览器里的 ChatGPT 页签看回复'))
  return out
}
