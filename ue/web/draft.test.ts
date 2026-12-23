// 表单草稿跟上补取来的新值：没改过的字段换新，正在改的留着
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rebaseDraft } from './draft.ts'

test('没改过的字段跟新值，改过的留着，数组和对象按内容比', () => {
  const base = { dir: 'Script', ignore: ['a'], on: false }
  const draft = { dir: 'Script', ignore: ['a', 'b'], on: false }
  const next = { dir: 'Content/Script', ignore: ['z'], on: true }
  assert.deepEqual(rebaseDraft(draft, base, next), { dir: 'Content/Script', ignore: ['a', 'b'], on: true })
  assert.deepEqual(rebaseDraft({ ...base, ignore: ['a'] }, base, next), next)
})
