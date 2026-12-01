/**
 * Lua 代码节点的 code（GameTest 2.15.0 起两种写法）：一个字符串，或字符串数组（一行一个元素）。
 * 数组是给 Agent 写的：JSON 字符串里写多行要一堆 \n 和转义引号，常写错（碰杯复盘 O13）；GameTest 按 "\n" 拼回一段。
 * 页面、校验、样式检查读 code 都走这里，不各自判断类型；编辑后按原来的写法存回去（原来是数组就还是数组），diff 才干净。
 */

/** code 的文本；不是这两种写法时 undefined（数组里混了非字符串也算） */
export function luaCodeText(code: unknown): string | undefined {
  if (typeof code === 'string') return code
  if (Array.isArray(code) && code.every((x) => typeof x === 'string')) return code.join('\n')
  return undefined
}

/** 编辑后的文本按原来的写法存：原来是数组就按行拆回数组，否则存字符串 */
export function luaCodeValue(text: string, was: unknown): string | string[] {
  return Array.isArray(was) ? text.split(/\r?\n/) : text
}
