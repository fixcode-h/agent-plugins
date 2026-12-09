/**
 * 参考图读进来、生成的图存下去。相对路径按对话的工作目录算（Agent 给的路径一般相对项目）。
 * 默认存进这个对话自己的目录下的 images/（面板给每个对话的目录，Agent 本来就能读，不弄脏项目）；
 * 插件参数「保存目录」或调用时的 output_path 可以改。每张图旁边写同名 .json 生成记录，方便复现和追溯。
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pngAlpha, type Transparency } from './png.ts'
import { BridgeError } from './host.ts'

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}
const EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

export interface WireImage {
  mime: string
  base64: string
  width?: number
  height?: number
}

export interface SavedImage {
  path: string
  mime: string
  width?: number
  height?: number
  bytes: number
  transparency?: Transparency
}

export const resolveIn = (cwd: string, p: string) => (path.isAbsolute(p) ? p : path.resolve(cwd || process.cwd(), p))

export function readReferences(list: string[] | undefined, cwd: string) {
  return (list || []).map((f) => {
    const abs = resolveIn(cwd, f)
    const mime = EXT_MIME[path.extname(abs).toLowerCase()]
    if (!mime) throw new BridgeError(`参考图只支持 png / jpg / webp / gif：${f}`, 'bad-arg')
    if (!existsSync(abs)) throw new BridgeError(`参考图不存在：${abs}（相对路径按对话的工作目录算）`, 'bad-arg')
    const buf = readFileSync(abs)
    if (buf.length > 20 * 1024 * 1024) throw new BridgeError(`参考图超过 20MB：${f}`, 'bad-arg')
    return { name: path.basename(abs), mime, base64: buf.toString('base64') }
  })
}

function slugify(s: string) {
  const t = String(s || '')
    .replace(/[^\w一-龥-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return t.slice(0, 32) || 'image'
}

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

export interface SaveOpts {
  /** 默认目录（插件参数或对话目录下的 images/） */
  dir: string
  cwd: string
  /** 文件或以 / 结尾的目录 */
  outputPath?: string
  /** 文件名前缀 */
  name: string
  /** 生成记录：false 不写 */
  metadata: false | Record<string, unknown>
}

export function saveImages(images: WireImage[], o: SaveOpts): SavedImage[] {
  let target = o.outputPath ? resolveIn(o.cwd, o.outputPath) : undefined
  let dir = o.dir
  if (target && (/[/\\]$/.test(o.outputPath!) || (existsSync(target) && statSync(target).isDirectory()))) {
    dir = target
    target = undefined
  }
  const when = stamp()
  return images.map((img, i) => {
    const ext = MIME_EXT[img.mime] || 'png'
    const file = target
      ? `${target.replace(/\.(png|jpe?g|webp|gif)$/i, '')}${i ? '_' + (i + 1) : ''}.${ext}`
      : path.join(dir, `${when}_${slugify(o.name)}${images.length > 1 ? '_' + (i + 1) : ''}.${ext}`)
    mkdirSync(path.dirname(file), { recursive: true })
    const buf = Buffer.from(img.base64, 'base64')
    writeFileSync(file, buf)
    const transparency = img.mime === 'image/png' ? pngAlpha(buf) : undefined
    const entry: SavedImage = {
      path: file,
      mime: img.mime,
      width: transparency?.width ?? img.width,
      height: transparency?.height ?? img.height,
      bytes: buf.length,
      transparency,
    }
    if (o.metadata) {
      const record = {
        ...o.metadata,
        createdAt: new Date().toISOString(),
        file: path.basename(file),
        index: i + 1,
        of: images.length,
        width: entry.width,
        height: entry.height,
        mime: img.mime,
        transparency,
      }
      try {
        writeFileSync(file.replace(/\.[^.\\/]+$/, '') + '.json', JSON.stringify(record, null, 2))
      } catch {
        // 记录写不了不影响出图
      }
    }
    return entry
  })
}

/** 扩展取回的回复附件（.blend 等）：name 是 ChatGPT 页面上的文件名 */
export interface WireFile {
  name: string
  mime?: string
  /** 内容；扩展没能直接取到时为空，改给 diskPath */
  base64?: string
  /** 浏览器已经把文件下载到了这里（和插件同一台机器）：插件复制一份过来，原文件留在下载目录 */
  diskPath?: string
}

export interface SavedFile {
  path: string
  name: string
  bytes: number
  /** 从浏览器下载目录复制来的：原文件位置 */
  from?: string
}

/**
 * 附件存在图片旁边：有图时和第一张图同名（换成附件自己的扩展名），没图时按「时间_名字」；同名冲突加 _2。
 * 文件名只取 ChatGPT 给的扩展名（白名单），名字本身不信任页面（防 ../ 之类）
 */
export function saveAttachments(files: WireFile[], o: SaveOpts, nextTo?: string): SavedFile[] {
  let dir = o.dir
  let stem: string
  if (nextTo) {
    dir = path.dirname(nextTo)
    stem = path.basename(nextTo).replace(/\.[^.]+$/, '')
  } else {
    const target = o.outputPath ? resolveIn(o.cwd, o.outputPath) : undefined
    if (target && (/[/\\]$/.test(o.outputPath!) || (existsSync(target) && statSync(target).isDirectory()))) dir = target
    else if (target) {
      dir = path.dirname(target)
      stem = path.basename(target).replace(/\.[^.]+$/, '')
    }
    stem ??= `${stamp()}_${slugify(o.name)}`
  }
  mkdirSync(dir, { recursive: true })
  const used = new Set<string>()
  return files.map((f) => {
    const ext = (/\.([a-z0-9]{1,6})$/i.exec(f.name)?.[1] || 'bin').toLowerCase()
    let file = path.join(dir, `${stem}.${ext}`)
    for (let i = 2; used.has(file) || existsSync(file); i++) file = path.join(dir, `${stem}_${i}.${ext}`)
    used.add(file)
    const buf = f.diskPath ? readFileSync(f.diskPath) : Buffer.from(f.base64 || '', 'base64')
    writeFileSync(file, buf)
    return { path: file, name: path.basename(String(f.name || '')).slice(0, 120), bytes: buf.length, from: f.diskPath }
  })
}
