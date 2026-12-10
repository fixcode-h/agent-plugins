/**
 * 出图提示词里的「不能出现」一行（以前放在面板，给本机 ComfyUI 和 UI 设计共用；面板 2026-12-10 删掉 ComfyUI 后挪回插件）
 */

/** 反向提示词：网页版的图片模型没有单独的反向参数，写成「不能出现」的一行，效果最稳 */
export const GAME_NEGATIVE =
  'text, letters, numbers, words, watermark, signature, logo, UI mockup, screenshot, full screen layout, extra unrelated elements, cropped, cut off, out of frame, blurry, low resolution, pixelated, jpeg artifacts, noise, grain, chromatic aberration, depth of field, perspective tilt, photo background, messy sketch lines, unfinished, inconsistent lighting, deformed or warped shapes'
export const WEB_NEGATIVE =
  'text, letters, watermark, signature, logo, browser window, device frame, screenshot, cropped, blurry, low resolution, pixelated, jpeg artifacts, noise, oversaturated, distorted, deformed, cluttered composition'
export const negativeLine = (...lists: (string | undefined)[]) => {
  const all = lists.flatMap((l) => (l ?? '').split(',')).map((x) => x.trim())
  const uniq = [...new Set(all.filter(Boolean).map((x) => x.toLowerCase()))]
  return uniq.length ? `Negative prompt (none of these may appear): ${uniq.join(', ')}.` : ''
}
