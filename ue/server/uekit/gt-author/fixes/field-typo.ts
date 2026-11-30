import type { Fixer } from './types.ts'
import { closest, findOwner, renameKey, stepOf } from './util.ts'

/**
 * 字段名拼错（timout → timeoutMs 这类）：错误信息里带了可用的字段（UE 的 gt.validate 和离线的 fields 检查同一种说法
 * 「不认识字段 X（可用：a、b）」），在里面找最像的改过去；拿不准（打平、差太多）不改
 */
const PARSE = /不认识字段\s*'?([^\s'（，,]+)'?\s*[（，,]\s*(?:条件)?(?:可用|只有)[：:]\s*([^）]+)/

export const fieldTypo: Fixer = {
  name: 'field-typo',
  codes: ['unknown_field'],
  fix({ doc }, issue) {
    const m = PARSE.exec(issue.message)
    const step = stepOf(doc, issue)
    if (!m || !step) return []
    const [, key, list] = m
    const to = closest(key, list.split(/[、,，\s]+/).filter(Boolean))
    const owner = findOwner(step, key)
    if (!to || !owner || to in owner) return []
    renameKey(owner, key, to)
    return [{ ...(issue.id ? { id: issue.id } : {}), path: issue.path, code: issue.code, from: key, to }]
  },
}
