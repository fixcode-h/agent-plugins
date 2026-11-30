/** 项目工具跑完后算哪类产物（gt-artifacts.ts 用）；纯函数，单测直接跑 */
/** 工具算哪类产物：Lua 页绑的编译工具是 lua；名字或 id 像导表的是 tables；别的不算 */
export function artifactKind(
  tool: { id: string; name?: string },
  lua: { fullTool?: string; incrementalTool?: string },
): 'lua' | 'tables' | undefined {
  if (tool.id && (tool.id === lua.fullTool || tool.id === lua.incrementalTool)) return 'lua'
  const text = `${tool.id} ${tool.name ?? ''}`
  if (/导表|export[-_ ]?(excel|table)|excel[-_ ]?export|table[-_ ]?export/i.test(text)) return 'tables'
  if (/lua[-_ ]?(pack|compile|build)|编译\s*lua|lua\s*编译/i.test(text)) return 'lua'
  return undefined
}
