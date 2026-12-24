// 冒烟测试的一段：改坏了能退回去。只存、只放弃这个对话改的，存错了还原到存之前，放弃别人的先问。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export async function saveUndoChecks({ call, api, yes, text, bridge, bpFile, pkg }) {
  const dirty = bridge.state.bp.dirty
  const edit = () =>
    call(
      'ue_blueprint',
      { action: 'edit', path: pkg, ops: [{ op: 'add_variable', name: `V${Math.random()}`, type: 'float' }] },
      yes,
    )
  dirty.clear()
  // 用户自己改的 + 这个对话改的：不写 packages 只存这个对话的
  dirty.add('/Game/ByUser')
  const edited = await edit()
  assert.ok(!edited.isError, text(edited))
  const before = readFileSync(bpFile, 'utf8')
  const saved = await call('ue_save', {}, yes)
  assert.ok(!saved.isError, text(saved))
  assert.deepEqual(saved.changed, [bpFile])
  assert.ok(dirty.has('/Game/ByUser') && !dirty.has(pkg), '用户没保存的不能顺手存掉')
  assert.match(text(saved), /\/Game\/ByUser/, '别人没保存的要列出来')
  assert.notEqual(readFileSync(bpFile, 'utf8'), before)
  // 存错了：撤回「保存」这一条，磁盘上回到存之前
  const item = (await api('GET', '/p/p1/history')).items.find((i) => i.op === 'asset.save' && !i.undone)
  assert.equal(item?.undo?.op, 'backup.restore', JSON.stringify(item))
  // PIE 里编辑器不肯重新加载：整个不做，不能先把磁盘换了
  const { map } = bridge.state
  const { pie } = map
  map.pie = true
  const early = await call('ue_undo', { id: item.id }, yes)
  assert.ok(early.isError && /没有还原/.test(text(early)), text(early))
  assert.notEqual(readFileSync(bpFile, 'utf8'), before)
  map.pie = false
  const undone = await call('ue_undo', { id: item.id }, yes)
  map.pie = pie
  assert.ok(!undone.isError, text(undone))
  assert.equal(readFileSync(bpFile, 'utf8'), before)
  assert.ok(bridge.state.assets.reverted.includes(pkg), '编辑器里开着的要重新从磁盘读')
  // 放弃：不写 packages 只放弃自己的；点名放弃别人的要先问，不答应就不动
  await edit()
  assert.ok(!(await call('ue_asset', { action: 'revert' }, yes)).isError)
  assert.ok(!dirty.has(pkg) && dirty.has('/Game/ByUser'))
  let asked = ''
  const no = { confirm: async (r) => ((asked = r.title), { allow: false, message: '' }) }
  const denied = await call('ue_asset', { action: 'revert', packages: ['/Game/ByUser'] }, no)
  assert.ok(denied.isError && asked, text(denied))
  assert.ok(dirty.has('/Game/ByUser'))
  dirty.clear()
}
