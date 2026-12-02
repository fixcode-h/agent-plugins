/**
 * 登记成面板的网页生图提供方（面板 server/image-gen/providers.ts）：UI 设计插件这类要出图的插件按 id `gpt-image` 取来调，
 * 不再各自接一遍浏览器扩展（用户 2026-12-02「ChatGPT 网页生图统一走 GPT 生图插件」）。
 * 和 Agent 工具走同一个本机服务：排队、并发上限、额度熔断、页签复用只有一份。
 * 调用方自己拼好了提示词，这里原样发送（不套需求单）；每次开新 ChatGPT 对话，几张图能并发。
 */
import { decodePng, encodePng } from '../image.ts'
import { registerImageProvider } from '../image-gen/providers.ts'
import { chromaKey } from '../../shared/raster.ts'
import type { BridgeHost } from './host.ts'
import { readReferences } from './save.ts'

export function registerProvider(o: { host: BridgeHost; t: (zh: string) => string }) {
  const { host, t } = o
  return registerImageProvider({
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
    generate: async (req) => {
      const r = await host.generate(
        {
          prompt: req.prompt,
          expectCount: Math.max(1, Math.min(4, req.count || 1)),
          newChat: true,
          activate: false,
          useImageTool: false,
          references: readReferences(req.references, ''),
        },
        {
          timeoutMs: (4 + (req.count || 1) * 2) * 60_000,
          taskId: req.owner || 'plugin',
          summary: req.prompt.slice(0, 80),
          onProgress: (m) => req.onProgress?.(m),
          signal: req.signal,
        },
      )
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
    },
  })
}
