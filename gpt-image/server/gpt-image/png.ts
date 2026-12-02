/**
 * 透明背景核验：要了透明背景时，保存后看每张图是不是真透明（ChatGPT 常给白底或画出来的棋盘格）。
 * 像素用面板的 PNG 解码（server/image 的 decodePng），这里只读 IHDR 的颜色类型判断有没有 Alpha 通道。
 */
import path from 'node:path'
import { decodePng } from '../image.ts'

export interface Transparency {
  width: number
  height: number
  hasAlpha: boolean
  /** 透明像素占比（Alpha < 16），解不出像素时没有 */
  transparentRatio?: number
  /** 四个角里透明的有几个 */
  cornersTransparent?: number
}

export function pngAlpha(buf: Buffer): Transparency | undefined {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return undefined
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const ctype = buf[25]
  const trns = buf.includes(Buffer.from('tRNS', 'latin1'))
  const info: Transparency = { width, height, hasAlpha: ctype === 4 || ctype === 6 || trns }
  if (!info.hasAlpha) return info
  const img = decodePng(buf)
  if (!img) return info
  const { data } = img
  let transparent = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] < 16) transparent++
  const at = (x: number, y: number) => data[(y * img.width + x) * 4 + 3]
  const w = img.width - 1
  const h = img.height - 1
  info.transparentRatio = transparent / (img.width * img.height)
  info.cornersTransparent = [at(0, 0), at(w, 0), at(0, h), at(w, h)].filter((v) => v < 16).length
  return info
}

/** 每张图是不是真透明；返回给 Agent 的一句（没问题时说核验通过） */
export function transparencyNote(files: { path: string; transparency?: Transparency }[]) {
  const notes: string[] = []
  for (const f of files) {
    const name = path.basename(f.path)
    const t = f.transparency
    if (!t) notes.push(`${name}：不是 PNG，没法核验透明度`)
    else if (!t.hasAlpha) notes.push(`${name}：没有透明通道（ChatGPT 给的是不透明图，背景可能是白色或画出来的棋盘格）`)
    else if (t.transparentRatio != null && t.transparentRatio < 0.01)
      notes.push(`${name}：有 Alpha 通道但几乎没有透明像素`)
    else if (t.cornersTransparent != null && t.cornersTransparent < 2)
      notes.push(`${name}：四个角大多不透明，背景可能没抠干净（透明 ${Math.round((t.transparentRatio ?? 0) * 100)}%）`)
  }
  if (!notes.length) {
    const r = files.map((f) => f.transparency?.transparentRatio).filter((x): x is number => x != null)
    return r.length ? `透明背景核验通过（透明像素 ${r.map((x) => Math.round(x * 100) + '%').join(' / ')}）` : ''
  }
  return `透明背景不合格：${notes.join('；')}。可以用 gptimage_edit 加 remove_background: true 去背景，或在需求单里再强调透明`
}
