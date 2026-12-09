/**
 * 哪些图交给 Dot（chatgpt.com/dots/… 里的聊天助手，例如「小美」）出（用户 2026-12-04）：
 * 插件设置里的总开关 dotMode：off（默认，都走普通 ChatGPT 对话）、all（全部走 Dot）、pick（按图的种类勾选）。
 * 种类由调用方说明：UI 设计按 purpose 传 concept（原画）/ parts（部件图、拆解图）/ 其他算 image；Agent 工具出的图算 agent。
 */
export type DotKind = 'concept' | 'parts' | 'image' | 'agent'

export const DOT_KINDS: { kind: DotKind; key: string; def: boolean }[] = [
  { kind: 'concept', key: 'dotConcept', def: true },
  { kind: 'parts', key: 'dotParts', def: true },
  { kind: 'image', key: 'dotImage', def: false },
  { kind: 'agent', key: 'dotAgent', def: false },
]

/** 调用方传的用途 → 种类：认不出的都算普通单张图 */
export function kindOfPurpose(purpose?: string): DotKind {
  const p = String(purpose || '').toLowerCase()
  if (p === 'concept') return 'concept'
  if (p === 'parts' || p === 'sheet' || p === 'sheets') return 'parts'
  if (p === 'agent') return 'agent'
  return 'image'
}

/** 这张图走不走 Dot：走就返回 Dot 链接 */
export function dotRoute(cfg: Record<string, unknown>, kind: DotKind): string | undefined {
  const url = String(cfg.dotUrl ?? '').trim()
  const mode = String(cfg.dotMode ?? 'off')
  if (mode === 'all') return url || 'missing'
  if (mode !== 'pick') return undefined
  const k = DOT_KINDS.find((x) => x.kind === kind)!
  const on = cfg[k.key] === undefined ? k.def : cfg[k.key] === true
  return on ? url || 'missing' : undefined
}

/**
 * 发给 Dot 的话前面加一句：Dot 是会聊天的助手，不说清楚它常常先给方案、反问，等人回复才画。
 * 提示词本身照旧（需求单或调用方拼好的描述）
 */
export const dotPrompt = (prompt: string) =>
  '请直接按下面的要求画图，画好后把图片发给我；不要先给方案、不要反问，也不用解释。\n\n' + prompt

/** 要 Blender 模型时发给 Dot 的开头：要的是文件，图可有可无 */
export const dotModelPrompt = (prompt: string) =>
  '请直接按下面的要求做，把做好的 Blender 模型文件（.blend）发给我，有图也一起发；不要先给方案、不要反问，也不用解释。\n\n' +
  prompt
