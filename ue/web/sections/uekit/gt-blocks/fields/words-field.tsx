import { useEffect, useState } from 'react'
import { h } from '../../../../host.ts'

/** 用逗号、顿号、换行隔开的几个词 → 数组；空的去掉 */
export const splitWords = (s: string) =>
  s
    .split(/[,，、\n]/)
    .map((x) => x.trim())
    .filter(Boolean)

const joinWords = (v: unknown) => (Array.isArray(v) ? v.map(String).join('、') : typeof v === 'string' ? v : '')

/**
 * 几个词一组的字段（乱点的 deny、ignoreErrors）：一个输入框，顿号或逗号隔开，存成字符串数组。
 * 输入中的原文自己留着（不然刚打的逗号会被格式化吃掉），外面换了值才重填
 */
export function WordsField({
  value,
  onChange,
  placeholder,
}: {
  value: unknown
  onChange: (v: string[] | undefined) => void
  placeholder?: string
}) {
  const { ui } = h()
  const [text, setText] = useState(() => joinWords(value))
  // 外面换了一步、或别处改了这个字段时重填；自己打字引起的变化（拆出来一样）不重填
  useEffect(() => {
    if (JSON.stringify(splitWords(text)) !== JSON.stringify(splitWords(joinWords(value)))) setText(joinWords(value))
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return (
    <ui.Input
      size="sm"
      spellCheck={false}
      className="ue:w-full"
      placeholder={placeholder}
      value={text}
      onChange={(e: { target: { value: string } }) => {
        setText(e.target.value)
        const words = splitWords(e.target.value)
        onChange(words.length ? words : undefined)
      }}
    />
  )
}
