import { blank, contentBox, crop, decodePng, encodePng, paste, type Img } from '../image.ts'
import { t } from '../../shared/i18n.ts'
import { IMAGE_TOOL_MAX, type ImageProcessOp } from '../../shared/image-tools/schema.ts'
import { lanczosResize, sharpenAlphaAware } from './resample.ts'

/**
 * 图片资源的本地处理：缩放到指定大小、高清化、裁掉多余的透明边。
 * 不走 AI，结果是确定的、马上出；页面把结果存成这张图的新一版（旧版还在，可以换回去）。
 * 出错一律抛带中文原因的 Error，路由原样返回给页面
 */

const tooBig = (w: number, h: number) => t('处理后是 {w}×{h}，超过了 {max} 像素的上限', { w, h, max: IMAGE_TOOL_MAX })

/** 缩放到指定宽高 */
export function resizeImage(img: Img, width: number, height: number): Img {
  if (width > IMAGE_TOOL_MAX || height > IMAGE_TOOL_MAX) throw new Error(tooBig(width, height))
  if (width === img.width && height === img.height) throw new Error(t('已经是这个尺寸了'))
  return lanczosResize(img, width, height)
}

/**
 * 高清化：Lanczos 放大再锐化。放大本身补不出细节，锐化把插值抹平的边缘收紧一点，
 * 倍数越大越糊，锐化也跟着加（太强会出白边、噪点，封顶 0.6）
 */
export function upscaleImage(img: Img, scale: number, sharpen?: number): Img {
  const w = img.width * scale
  const h = img.height * scale
  if (w > IMAGE_TOOL_MAX || h > IMAGE_TOOL_MAX) throw new Error(tooBig(w, h))
  const amount = sharpen ?? Math.min(0.6, 0.25 * Math.log2(scale) + 0.1)
  return sharpenAlphaAware(lanczosResize(img, w, h), amount)
}

/** 裁掉四周多余的透明边：不透明度高于 threshold 的像素算内容，内容外框四周再留 padding 像素（不够时补透明） */
export function trimImage(img: Img, threshold: number, padding: number): Img {
  const box = contentBox(img, threshold)
  if (!box) throw new Error(t('整张图都是透明的，没有可保留的内容'))
  const w = box.w + padding * 2
  const h = box.h + padding * 2
  if (w > IMAGE_TOOL_MAX || h > IMAGE_TOOL_MAX) throw new Error(tooBig(w, h))
  if (w === img.width && h === img.height && box.x === padding && box.y === padding)
    throw new Error(t('四周没有多余的透明边'))
  const out = blank(w, h)
  paste(out, crop(img, box.x, box.y, box.w, box.h), padding, padding)
  return out
}

export function applyImageOp(img: Img, op: ImageProcessOp): Img {
  if (op.kind === 'resize') return resizeImage(img, op.width, op.height)
  if (op.kind === 'upscale') return upscaleImage(img, op.scale, op.sharpen)
  return trimImage(img, op.threshold, op.padding)
}

/** 读一版图片的文件内容处理，返回新的 PNG。只认 PNG：JPEG、WebP 这些解不开，让用户先换成 PNG */
export function processImageFile(buf: Buffer, op: ImageProcessOp) {
  const img = decodePng(buf)
  if (!img) throw new Error(t('只能处理 PNG 图片（JPEG、WebP、GIF 和隔行扫描的 PNG 解不开），先上传一张 PNG'))
  const out = applyImageOp(img, op)
  return { png: encodePng(out), width: out.width, height: out.height, from: { width: img.width, height: img.height } }
}

/**
 * 处理完界面尺寸（DesignImage 的 width / height）怎么跟：缩放是用户明确要的大小，直接用；
 * 裁边按裁掉的比例缩，控件上显示的大小和内容一致；高清化只提高贴图分辨率，界面尺寸不变
 */
export function displaySizeAfter(
  op: ImageProcessOp,
  display: { width: number; height: number },
  from: { width: number; height: number },
  to: { width: number; height: number },
) {
  if (op.kind === 'resize') return { width: to.width, height: to.height }
  if (op.kind === 'upscale') return display
  const fit = (v: number) => Math.max(1, Math.min(IMAGE_TOOL_MAX, Math.round(v)))
  return {
    width: fit((display.width * to.width) / Math.max(1, from.width)),
    height: fit((display.height * to.height) / Math.max(1, from.height)),
  }
}
