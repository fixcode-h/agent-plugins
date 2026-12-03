import type { DesignJob, DesignMessage } from '../design.ts'

/**
 * 设计页 AI 对话导出成 Markdown（用户 2026-12-03 要和普通对话一样能导出）：
 * 用户的话、AI 每一段的思考、工具调用（入参和输出）、说明按顺序写下来，排查 AI 为什么这么做时直接看这份。
 * 这份文字写给人看、也会贴给别的 AI，不翻译
 */

type Tool = { name?: string; label?: string; detail?: string; input?: string; output?: string; failed?: boolean }
type Part = { text: string; thinking?: string; tools: Tool[] }

/** 单个工具的入参、输出太长时截一段：整份导出还要能打开、能贴 */
const MAX = 4000
const clip = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}\n…（还有 ${s.length - MAX} 字）` : s)
const fence = (s: string) => {
  const ticks = s.includes('```') ? '````' : '```'
  return `${ticks}\n${clip(s)}\n${ticks}`
}
const quote = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')

function partsMd(parts: Part[]) {
  const out: string[] = []
  for (const p of parts) {
    if (p.thinking?.trim()) out.push(`**思考**\n\n${quote(p.thinking)}`)
    for (const tool of p.tools) {
      const head = `- 工具：${[tool.name, tool.label].filter(Boolean).join(' ')}${tool.failed ? '（失败）' : ''}${tool.detail ? ` — ${tool.detail}` : ''}`
      const body = [
        tool.input?.trim() ? `  入参：\n\n${indent(fence(tool.input))}` : '',
        tool.output?.trim() ? `  输出：\n\n${indent(fence(tool.output))}` : '',
      ].filter(Boolean)
      out.push([head, ...body].join('\n\n'))
    }
    if (p.text.trim()) out.push(p.text.trim())
  }
  return out.join('\n\n')
}
const indent = (s: string) =>
  s
    .split('\n')
    .map((l) => `  ${l}`)
    .join('\n')

const roleName = { user: '用户', agent: 'AI', system: '系统' } as const

/** 整段对话：标题、每条消息；还在跑的这一轮也带上（标「进行中」） */
export function designChatMarkdown(title: string, messages: DesignMessage[], job?: DesignJob | null) {
  const lines = [`# ${title} · AI 对话`, '']
  for (const m of messages) {
    const run = m.run ? `（${[m.run.cli, m.run.model, m.run.effort].filter(Boolean).join(' · ')}）` : ''
    lines.push(`## ${roleName[m.role]}${run} · ${m.at}${m.error ? ' · 出错' : ''}`, '')
    const parts: Part[] = m.parts?.length
      ? (m.parts as Part[])
      : [{ text: m.text, thinking: m.thinking, tools: (m.tools ?? []) as Tool[] }]
    if (m.role === 'agent') lines.push(partsMd(parts))
    else lines.push(m.text.trim())
    if (m.answers?.length) lines.push('', ...m.answers.map((a) => `- ${a.question}：${a.answer}`))
    const qs = m.questions ?? (m.question ? [m.question] : [])
    if (qs.length) lines.push('', '提问：', ...qs.map((q) => `- ${JSON.stringify(q)}`))
    if (m.annotations?.length) lines.push('', `（带了 ${m.annotations.length} 处标注）`)
    if (m.attachments?.length) lines.push('', `附件：${m.attachments.map((a) => a.name).join('、')}`)
    if (m.images?.length) lines.push('', `生成的图片：${m.images.join('、')}`)
    lines.push('')
  }
  if (job?.status === 'running') {
    lines.push(`## AI · 进行中（${job.phase}）`, '')
    lines.push(partsMd((job.parts ?? []) as Part[]) || job.text || '（还没有输出）', '')
  }
  return lines.join('\n')
}
