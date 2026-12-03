import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveTextLang, textLangLine } from './text-lang.ts'

test('没选时跟随面板语言，选了按选的', () => {
  assert.equal(resolveTextLang('', 'zh'), 'zh-CN')
  assert.equal(resolveTextLang(undefined, 'en'), 'en')
  assert.equal(resolveTextLang('ja', 'zh'), 'ja')
  // 不认识的值当没选
  assert.equal(resolveTextLang('xx', 'en'), 'en')
})

test('给图片模型的一句写明语言', () => {
  assert.match(textLangLine('zh-CN'), /Simplified Chinese/)
})
