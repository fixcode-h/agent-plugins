import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Design } from '../../shared/design.ts'
import type { ImageProcessInput } from '../../shared/image-tools/schema.ts'
import { t } from '../../shared/i18n.ts'
import { displaySizeAfter, processImageFile } from './process.ts'

export interface ImageToolDeps {
  /** 设计的 images 目录 */
  dir: string
  store: (d: Design, buf: Buffer) => Promise<{ file: string; width: number; height: number }>
  now: () => string
}

/**
 * 处理设计里的一张图片，结果追加成新的一版并选中（旧版都留着，在「每一版」里点一下就换回去）。
 * 直接改 d，调用方负责存盘。出错返回 { error, status }，原因是中文、给用户看的
 */
export async function processDesignImage(
  d: Design,
  imageId: string,
  input: ImageProcessInput,
  deps: ImageToolDeps,
): Promise<{ error: string; status: 400 | 404 | 409 } | undefined> {
  const img = d.images.find((i) => i.id === imageId)
  if (!img) return { error: t('图片不存在'), status: 404 }
  // 正在出图时会往 variants 里追加、改 selected，这时再插一版会把出图的选择打乱
  if (img.status === 'generating' || img.status === 'pending')
    return { error: t('这张图正在生成，等生成完再处理'), status: 409 }
  if (!img.variants.length) return { error: t('这张图还没有生成或上传过，没有可处理的图'), status: 400 }
  const index = input.variant ?? Math.min(Math.max(0, img.selected), img.variants.length - 1)
  const from = img.variants[index]
  if (!from) return { error: t('没有这一版'), status: 404 }
  const buf = await readFile(path.join(deps.dir, from.file)).catch(() => undefined)
  if (!buf) return { error: t('这一版的图片文件不在了'), status: 404 }
  try {
    const out = processImageFile(buf, input.op)
    const stored = await deps.store(d, out.png)
    img.variants.push({ ...stored, source: 'edit', at: deps.now() })
    img.selected = img.variants.length - 1
    const size = displaySizeAfter(input.op, img, out.from, out)
    img.width = size.width
    img.height = size.height
    return undefined
  } catch (e) {
    return { error: (e as Error).message, status: 400 }
  }
}
