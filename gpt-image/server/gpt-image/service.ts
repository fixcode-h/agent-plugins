/**
 * 生图、改图、批量的执行（照搬原版 toolGenerate / toolEdit / toolBatch，结果改成紧凑 JSON 对象）。
 * 工具（tools.ts）和给别的插件用的提供方（provider.ts）都走这里，排队、并发、对话归属只有一份。
 */
import path from 'node:path'
import { decodePng, encodePng } from '../image.ts'
import { chromaKey } from '../../shared/raster.ts'
import type { ImageFile, ImageJob, ImageResult } from '../../shared/gpt-image/types.ts'
import {
  buildPrompt,
  checkBrief,
  clampCount,
  describePos,
  lintBrief,
  lintEdit,
  localEditPrompt,
  referenceMode,
  type BriefArgs,
  type Region,
} from './brief.ts'
import type { ConvBook } from './convs.ts'
import { dotPrompt, dotRoute } from './dot-route.ts'
import { BridgeError, cancelError, type BridgeHost } from './host.ts'
import { transparencyNote } from './png.ts'
import { readReferences, saveImages, type SavedImage, type WireImage } from './save.ts'

/** 一次调用的环境：谁发起的（面板对话）、相对路径按哪个目录算、默认存哪、进度和取消 */
export interface CallEnv {
  owner: string
  cwd: string
  outDir: string
  onProgress?: (text: string, job: ImageJob) => void
  signal?: AbortSignal
  /** 面板外的接入方：显示名（交给扩展显示在页签上） */
  clientName?: string
  /** 主机重启后续接：扩展手上的这个任务不重发（jobs.ts） */
  adoptHostJob?: string
  /** 交给扩展的任务 id 定下来时（jobs.ts 记下来，重启后续接用） */
  onHostJob?: (id: string) => void
}

export interface ServiceDeps {
  host: BridgeHost
  convs: ConvBook
  bundledVersion: () => string
  /** 插件设置里透明背景的默认做法（调用时传了 transparent_mode 以调用为准） */
  transparentMode?: () => 'native' | 'green'
  /** 插件设置：Agent 出的图走不走 Dot 按它定 */
  config?: () => Record<string, unknown>
}

/** 绿幕出的图抠成透明：不是 PNG、四角不是绿的原样留着（chromaKey 自己判断） */
function keyGreen(images: WireImage[]): WireImage[] {
  return images.map((img) => {
    const dec = decodePng(Buffer.from(img.base64, 'base64'))
    if (!dec) return img
    return { ...img, mime: 'image/png', base64: encodePng(chromaKey(dec)).toString('base64') }
  })
}

export interface GenerateArgs extends BriefArgs {
  new_chat?: boolean
  conversation?: string
  activate_tab?: boolean
  use_image_tool?: boolean
  name?: string
  output_path?: string
  timeout_sec?: number
  ignore_quota?: boolean
  write_metadata?: boolean
  /** 在哪出：auto（默认，按插件设置）/ chatgpt（普通对话）/ dot（插件设置里的 Dot） */
  via?: 'auto' | 'chatgpt' | 'dot'
}

const fileOf = (f: SavedImage): ImageFile => ({
  path: f.path,
  width: f.width,
  height: f.height,
  kb: Math.round(f.bytes / 1024),
})

function commonNotes(r: any, d: ServiceDeps, sentRefs: number) {
  const notes: string[] = []
  if (sentRefs) {
    const got = r.attachments?.files as string[] | undefined
    notes.push(
      got
        ? `附件：已上传并核对 ${got.length} 张（${got.join('、')}）`
        : `附件：发了 ${sentRefs} 张，但扩展没回报核对结果（扩展版本太旧？在插件页点「刷新扩展」）`,
    )
  }
  if (r.timedOut) notes.push('等待超时：交付的是超时前已出现的图，可能不是最终定稿或数量不足，看图检查')
  if (r.resumed) notes.push('扩展中途重启过，任务是续接完成的')
  const want = d.bundledVersion()
  if (r.extensionVersion && want && r.extensionVersion !== want)
    notes.push(
      `浏览器扩展 v${r.extensionVersion} 不是插件带的 v${want}：请用户在 设置 → 插件 → GPT 生图 点「刷新扩展」`,
    )
  if (r.assistantText) notes.push(`ChatGPT 附带的文字：${String(r.assistantText).slice(0, 400)}`)
  return notes
}

function metaOf(tool: string, prompt: string, a: Record<string, unknown>, r: any, convId?: string) {
  const params: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(a))
    if (!['output_path', 'write_metadata'].includes(k) && v !== undefined) params[k] = v
  return {
    tool,
    prompt,
    params,
    conversation: convId ? { id: convId, url: `https://chatgpt.com/c/${convId}` } : undefined,
    elapsedSec: r.elapsedSec,
    timedOut: !!r.timedOut,
    assistantText: r.assistantText ? String(r.assistantText).slice(0, 1000) : undefined,
    extensionVersion: r.extensionVersion,
  }
}

export function createService(d: ServiceDeps) {
  const report = (env: CallEnv) => (m: string, job: ImageJob) => env.onProgress?.(m, job)

  async function generate(given: GenerateArgs, env: CallEnv): Promise<ImageResult & { images: WireImage[] }> {
    const a: GenerateArgs = given.transparent_background
      ? { ...given, transparent_mode: given.transparent_mode ?? d.transparentMode?.() ?? 'native' }
      : given
    // 照参考图出图时 prompt 只写与参考图不同的地方，可以不填
    if (!String(a.prompt ?? '').trim() && (a.raw || referenceMode(a) !== 'match'))
      throw new BridgeError('prompt 不能为空：写画面描述（批量用 items；照参考图出图时传 reference_images）', 'bad-arg')
    const warnings = checkBrief(a)
    const count = clampCount(a.count)
    // 多张时默认超时按张数放宽
    const timeoutSec = Math.min(Math.max(Number(a.timeout_sec) || 300 * Math.max(1, Math.ceil(count / 2)), 30), 1800)
    const cfg = d.config?.() ?? {}
    const dot =
      a.via === 'chatgpt'
        ? undefined
        : a.via === 'dot'
          ? dotRoute({ ...cfg, dotMode: 'all' }, 'agent')
          : dotRoute(cfg, 'agent')
    if (dot === 'missing')
      throw new BridgeError('要走 Dot 出图，但插件设置里没填 Dot 链接：请用户在 设置 → 插件 → GPT 生图 里填', 'bad-arg')
    const prompt = buildPrompt(a)
    const references = readReferences(a.reference_images, env.cwd)
    const r = await d.host.generate(
      dot
        ? { prompt: dotPrompt(prompt), expectCount: a.raw ? 1 : count, references, site: 'dot', dotUrl: dot }
        : {
            prompt,
            expectCount: a.raw ? 1 : count,
            ...d.convs.resolve(env.owner, a),
            activate: !!a.activate_tab,
            useImageTool: a.use_image_tool === true,
            references,
          },
      {
        // Dot 会先想再画，超时放宽到至少 10 分钟
        timeoutMs: (dot ? Math.max(timeoutSec, 600) : timeoutSec) * 1000,
        taskId: env.owner,
        summary: String(a.prompt).slice(0, 80),
        ignoreQuota: !!a.ignore_quota,
        onProgress: report(env),
        signal: env.signal,
        clientName: env.clientName,
        adoptId: env.adoptHostJob,
        onHostJob: env.onHostJob,
      },
    )
    if (!r?.images?.length) throw new BridgeError('没有取到图片：ChatGPT 可能只回了文字，看页签里的回复')
    if (a.transparent_background && a.transparent_mode === 'green') r.images = keyGreen(r.images)
    const conv = d.convs.remember(env.owner, r, a.name || String(a.prompt))
    const files = saveImages(r.images, {
      dir: env.outDir,
      cwd: env.cwd,
      outputPath: a.output_path,
      name: a.name || String(a.prompt),
      metadata: a.write_metadata === false ? false : metaOf('generate', prompt, { ...a }, r, conv?.id),
    })
    const notes = commonNotes(r, d, references.length)
    if (!a.raw && count > 1 && files.length < count)
      notes.unshift(`要了 ${count} 张，ChatGPT 只出了 ${files.length} 张`)
    if (a.transparent_background) notes.push(transparencyNote(files))
    if (a.use_image_tool && !r.imageTool?.ok)
      notes.push(`没切到「创建图片」模式（${r.imageTool?.error || '已跳过'}），是靠提示词触发的生图`)
    return {
      ok: true,
      files: files.map(fileOf),
      conversation: conv?.id,
      elapsedSec: r.elapsedSec,
      ...(warnings.length ? { warnings } : {}),
      notes: [...notes.filter(Boolean), '用读图片的方式打开 files 里的路径，对照需求检查'],
      images: r.images,
    }
  }

  async function batch(
    a: GenerateArgs & {
      items: unknown[]
      parallel?: boolean
      name_prefix?: string
      output_dir?: string
      stop_on_error?: boolean
    },
    env: CallEnv,
  ): Promise<ImageResult> {
    const items = a.items
    if (items.length > 12) throw new BridgeError('一批最多 12 项，分几批调用', 'bad-arg')
    const { items: _i, parallel, name_prefix, output_dir, stop_on_error, ...shared } = a
    const n = items.length
    const itemArgs = (i: number): GenerateArgs => {
      const it = (typeof items[i] === 'string' ? { prompt: items[i] } : items[i]) as GenerateArgs
      const idx = String(i + 1).padStart(2, '0')
      return {
        ...shared,
        prompt: undefined,
        ...it,
        name: it.name || (name_prefix ? `${name_prefix}_${idx}` : undefined),
        output_path: it.output_path || (output_dir ? path.join(output_dir, '') + path.sep : undefined),
      }
    }
    const bad: string[] = []
    for (let i = 0; i < n; i++) {
      const { errors } = lintBrief(itemArgs(i))
      if (errors.length) bad.push(`第 ${i + 1} 项：\n${errors.map((x) => `  - ${x}`).join('\n')}`)
    }
    if (bad.length)
      throw new BridgeError(
        `整批没有发送（${bad.length} 项需求单要改，不耗额度）。按下面改完再调用：\n${bad.join('\n')}\n写法见技能 gpt-image 的 prompt-guide.md。`,
        'bad-prompt',
      )
    const results: (ImageResult & { code?: string })[] = new Array(n)
    const runItem = async (i: number, args: GenerateArgs) => {
      const sub: CallEnv = {
        ...env,
        adoptHostJob: undefined,
        onProgress: (m, job) => env.onProgress?.(`[${i + 1}/${n}] ${m}`, { ...job, item: i + 1, items: n }),
      }
      try {
        if (env.signal?.aborted) throw cancelError()
        const { images: _img, ...r } = await generate(args, sub)
        results[i] = r
      } catch (e) {
        results[i] = { ok: false, error: (e as Error).message, code: (e as BridgeError).code }
      }
      return results[i]
    }
    if (parallel) {
      // 每项一个新对话，一起交给主机，由它按并发上限调度
      await Promise.all(items.map((_, i) => runItem(i, { ...itemArgs(i), new_chat: true, conversation: undefined })))
    } else {
      // 第一项按 conversation / new_chat / 当前对话决定，后面的项固定在第一项所在的对话里
      let conv = a.conversation
      for (let i = 0; i < n; i++) {
        const args = { ...itemArgs(i), new_chat: i === 0 ? !!a.new_chat : false, conversation: conv }
        const r = await runItem(i, args)
        if (r.ok && r.conversation) conv = r.conversation
        // 取消、额度受限时后面的项也不用再试了
        if (!r.ok && (stop_on_error || ['cancelled', 'quota', 'quota-wait'].includes(r.code ?? ''))) break
      }
    }
    const out = results.map((r) =>
      !r
        ? { ok: false, error: '已跳过' }
        : r.ok
          ? { ok: true, files: (r.files ?? []).map((f) => f.path), conversation: r.conversation }
          : { ok: false, error: r.error },
    )
    const okN = out.filter((x) => x.ok).length
    const warnings = results.flatMap((r, i) => (r?.warnings ?? []).map((w) => `第 ${i + 1} 项 ${w}`))
    return {
      ok: okN > 0,
      items: out,
      files: results.flatMap((r) => r?.files ?? []),
      ...(warnings.length ? { warnings } : {}),
      notes: [
        `批量完成 ${okN}/${n}（${parallel ? '并发，每项一个新对话' : '串行，同一对话'}）`,
        '用读图片的方式打开 files 里的路径检查',
      ],
    }
  }

  async function edit(
    a: GenerateArgs & {
      image_path?: string
      instruction?: string
      regions?: Region[]
      region_mode?: 'comment' | 'text'
      remove_background?: boolean
      foreground?: 'auto' | 'never'
      image_index?: number
    },
    env: CallEnv,
  ): Promise<ImageResult> {
    const regions = (a.regions || [])
      .map((r) => ({
        x: Math.min(Math.max(Number(r.x), 0), 1),
        y: Math.min(Math.max(Number(r.y), 0), 1),
        note: String(r.note || '').trim(),
      }))
      .filter((r) => Number.isFinite(r.x) && Number.isFinite(r.y) && r.note)
    const instruction = String(a.instruction || '').trim()
    if (!instruction && !regions.length && !a.remove_background)
      throw new BridgeError('instruction、regions、remove_background 至少给一个', 'bad-arg')
    const warnings = lintEdit(instruction, regions)
    const local = !!a.image_path
    const lines: string[] = []
    let editSpec: Record<string, unknown> | undefined
    if (local) {
      // 改本地图片：原图作为附件上传，在它的基础上改（说法见 localEditPrompt）
      lines.push(
        ...localEditPrompt({
          instruction,
          regions,
          refs: (a.reference_images || []).length,
          removeBackground: a.remove_background,
        }),
      )
    } else {
      const mode = a.region_mode === 'text' ? 'text' : 'comment'
      if (instruction) lines.push(`请直接修改当前这张图（生成修改后的新图，不要只回复文字）：${instruction}`)
      if (regions.length && mode === 'text') {
        if (!instruction) lines.push('请直接修改当前这张图（生成修改后的新图，不要只回复文字）：')
        regions.forEach((r, i) => lines.push(`${i + 1}. 画面${describePos(r.x, r.y)}：${r.note}`))
      } else if (regions.length && !instruction) lines.push('请按我在图上添加的评论修改这张图，生成修改后的新图。')
      if (lines.length) lines.push('除上述修改外，主体造型、配色、风格、构图保持不变。')
      editSpec = {
        imageIndex: a.image_index ? Number(a.image_index) : 0,
        regions: mode === 'comment' ? regions : [],
        removeBackground: !!a.remove_background,
        hasInstruction: lines.length > 0,
      }
    }
    if (a.extra) lines.push(a.extra)
    const timeoutSec = Math.min(Math.max(Number(a.timeout_sec) || 300, 30), 1200)
    const target = d.convs.resolve(env.owner, a, !local)
    const references = readReferences(
      local ? [a.image_path!, ...(a.reference_images || [])] : a.reference_images,
      env.cwd,
    )
    const prompt = lines.join('\n')
    const r = await d.host.generate(
      {
        prompt,
        expectCount: 1,
        ...target,
        activate: !!a.activate_tab,
        useImageTool: false,
        foreground: a.foreground === 'never' ? 'never' : 'auto',
        references,
        ...(editSpec ? { edit: editSpec } : {}),
      },
      {
        timeoutMs: timeoutSec * 1000,
        taskId: env.owner,
        summary: (instruction || (a.remove_background ? '移除背景' : '按评论修改')).slice(0, 80),
        edit: true,
        ignoreQuota: !!a.ignore_quota,
        onProgress: report(env),
        signal: env.signal,
        clientName: env.clientName,
        adoptId: env.adoptHostJob,
        onHostJob: env.onHostJob,
      },
    )
    if (!r?.images?.length) throw new BridgeError('没有取到修改后的图片：ChatGPT 可能只回了文字，看页签里的回复')
    const name = a.name || (local ? path.basename(a.image_path!, path.extname(a.image_path!)) + '_edit' : 'edit')
    const conv = d.convs.remember(env.owner, r, name)
    const files = saveImages(r.images, {
      dir: env.outDir,
      cwd: env.cwd,
      outputPath: a.output_path,
      name,
      metadata:
        a.write_metadata === false ? false : metaOf(local ? 'edit-local' : 'edit', prompt, { ...a }, r, conv?.id),
    })
    const notes = commonNotes(r, d, references.length)
    if (r.edit?.log?.length) notes.push(`编辑步骤：${r.edit.log.join('；')}`)
    if (a.remove_background) notes.push(transparencyNote(files))
    return {
      ok: true,
      files: files.map(fileOf),
      conversation: conv?.id,
      elapsedSec: r.elapsedSec,
      ...(warnings.length ? { warnings } : {}),
      notes: [...notes.filter(Boolean), '打开 files 里的图对照原图检查：要改的改了、没要求改的没变'],
    }
  }

  return { generate, batch, edit }
}

export type Service = ReturnType<typeof createService>
