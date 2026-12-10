/**
 * 视频帧的画面增强：列出能用的增强方式，把一张帧图按选的方式处理成新图。
 * 只有 FFmpeg 内置的两种（放大锐化、去噪点），不用模型、马上出结果。
 * 以前还能走面板的本机 ComfyUI 画质工作流，面板 2026-12-10 删掉 ComfyUI 后去掉（用户定）。
 */
import { t } from '../../shared/i18n.ts'
import { FFMPEG_DENOISE, FFMPEG_ENHANCE, type EnhanceMethod, type VideoFrame } from '../../shared/video.ts'
import { ffmpegBin, runFfmpeg } from './ffmpeg.ts'

/** 能用的增强方式 */
export async function enhanceMethods(): Promise<EnhanceMethod[]> {
  return [
    {
      id: FFMPEG_ENHANCE,
      label: t('放大锐化（FFmpeg）'),
      note: t('2 倍放大再锐化，不用模型，马上出结果'),
      group: 'ffmpeg',
    },
    {
      id: FFMPEG_DENOISE,
      label: t('去噪点（FFmpeg）'),
      note: t('尺寸不变，抹掉噪点和颗粒，不用模型；细节会略软'),
      group: 'ffmpeg',
    },
  ]
}

/** FFmpeg 处理一张图，输出 PNG */
async function ffmpegImage(file: string, filter: string, signal?: AbortSignal) {
  const r = await runFfmpeg(
    await ffmpegBin(),
    ['-i', file, '-vf', filter, '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'],
    { timeoutMs: 120_000, signal, maxOut: 300 * 1024 * 1024 },
  )
  if (r.error || !r.stdout.length)
    throw new Error(t('增强失败：{error}', { error: r.error ?? r.stderr.trim().split('\n').pop() ?? '' }))
  return r.stdout
}

/** 增强一张帧图，返回增强图的内容 */
export async function enhanceOne(method: string, frame: VideoFrame, signal?: AbortSignal): Promise<Buffer> {
  if (method === FFMPEG_ENHANCE) {
    // 太大的图只放大到长边 4096：再大模型也看不过来，只会白占 token
    const scale = Math.max(frame.width, frame.height) * 2 > 4096 ? 4096 / Math.max(frame.width, frame.height, 1) : 2
    const s = scale.toFixed(4)
    return ffmpegImage(
      frame.file,
      `scale=trunc(iw*${s}/2)*2:trunc(ih*${s}/2)*2:flags=lanczos,unsharp=5:5:0.8:5:5:0`,
      signal,
    )
  }
  // 非局部均值去噪：s 是强度（3 去得掉一般的录像噪点，又不至于把文字抹糊），p / r 是比对块和搜索范围
  if (method === FFMPEG_DENOISE) return ffmpegImage(frame.file, 'nlmeans=s=3:p=7:r=15', signal)
  // 以前存下的 ComfyUI 方式（comfy:wf:… / comfy:chain:…）也走这里：提示换一种
  throw new Error(t('不认识的增强方式：{id}', { id: method }))
}
