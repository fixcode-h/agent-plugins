/**
 * 数据模块重构（2026-12-03）：单条数据、Bind 绑定注册表、由近到远读字段、预设、「用在」。
 * 运行：node scripts/test.mjs ui-design
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../i18n.ts'
import { bindMismatch, bindTarget, bindTargets } from './binding.ts'
import { fieldUsers } from './usage.ts'
import {
  checkData,
  dataRows,
  globalScope,
  liveData,
  normalizeData,
  scopeFor,
  withRow,
  type DesignData,
} from '../design-data.ts'
import { exportDesign, type Widget } from '../umg.ts'
import { emptyRoot } from '../design.ts'

setLang('zh')

const data: DesignData = {
  sets: [
    {
      id: 'info',
      kind: 'record',
      name: 'Info',
      label: '',
      fields: [
        { key: 'title', label: '', type: 'string', widget: '', note: '' },
        { key: 'avatar', label: '', type: 'image', widget: '', note: '' },
      ],
      rows: [{ title: '背包', avatar: 'img:a' }],
    },
    {
      id: 'shop',
      kind: 'record',
      name: 'Shop',
      label: '',
      fields: [{ key: 'title', label: '', type: 'string', widget: '', note: '' }],
      rows: [{ title: '商店' }],
    },
    {
      id: 'items',
      kind: 'list',
      name: 'Items',
      label: '',
      fields: [{ key: 'title', label: '', type: 'string', widget: '', note: '' }],
      rows: [{ title: '剑' }, { title: '盾' }],
    },
  ],
  presets: [{ id: 'empty', name: '空背包', rows: { Items: [], info: [{ title: '空的', avatar: '' }] } }],
}

test('绑定注册表：文字、换图、通用属性都能绑；类型不对给出说明', () => {
  assert.equal(bindTargets('TextBlock')[0].prop, 'Text')
  assert.ok(bindTargets('Image').some((b) => b.types.includes('image')))
  assert.ok(bindTarget('TextBlock', 'Visibility'), '非网页控件都能绑显示')
  assert.ok(!bindMismatch('TextBlock', 'Text', 'string'))
  assert.ok(bindMismatch('TextBlock', 'Text', 'image'))
})

test('Bind：文字写进属性，空图片把控件藏起来', () => {
  const w: Widget = {
    id: 'i',
    Type: 'Image',
    Name: 'Avatar',
    Properties: { Bind: { [bindTargets('Image')[0].prop]: 'avatar' } },
  }
  const on = withRow(w, { avatar: 'img:a' })
  assert.match(JSON.stringify(on.Properties), /img:a/)
  const off = withRow(w, { avatar: '' })
  assert.equal(off.Properties.Visibility, 'Hidden')
  const tx: Widget = { id: 't', Type: 'TextBlock', Name: 'Title', Properties: { Bind: { Text: 'title' } } }
  assert.equal(withRow(tx, { title: '背包' }).Properties.Text, '背包')
})

test('由近到远：条目行 → 容器绑的单条 → 所有单条', () => {
  const g = globalScope(data)!
  assert.equal(g.title, '商店', '同名字段排在后面的盖掉前面的')
  const box: Widget = { id: 'b', Type: 'Border', Name: 'Box', Properties: { DataSet: 'info' } }
  assert.equal(scopeFor(data, box, undefined)!.title, '背包', '容器绑的单条优先')
  assert.equal(scopeFor(data, box, { title: '剑' })!.title, '背包')
  const plain: Widget = { id: 'p', Type: 'Border', Name: 'P', Properties: {} }
  assert.equal(scopeFor(data, plain, { title: '剑' })!.title, '剑', '条目行比全局近')
})

test('预设：按 id 或名字换掉集合的行，单条数据不算列表', () => {
  const grid: Widget = { id: 'g', Type: 'UniformGridPanel', Name: 'Grid', Properties: { DataSet: 'items' } }
  assert.equal(dataRows(data, grid)?.length, 2)
  const live = { ...data, active: 'empty' }
  assert.equal(dataRows(live, grid)?.length, 0)
  assert.equal(globalScope(live)!.title, '商店')
  assert.equal(liveData(live)!.sets[0].rows[0].title, '空的')
  const rec: Widget = { id: 'r', Type: 'UniformGridPanel', Name: 'R', Properties: { DataSet: 'info' } }
  assert.equal(dataRows(data, rec), undefined)
  const norm = normalizeData(live)
  assert.equal(norm.active, 'empty')
  assert.equal(norm.presets?.length, 1)
})

test('检查：预设指向不存在的集合、Bind 用了不存在的字段都报出来；导出剔除 Bind', () => {
  const root: Widget = {
    ...emptyRoot('game'),
    Children: [{ id: 't', Type: 'TextBlock', Name: 'Title', Properties: { Bind: { Text: 'nope' } } }],
  }
  const bad = { ...data, presets: [{ id: 'x', name: 'X', rows: { Ghost: [] } }] }
  const issues = checkData(bad, { imageIds: new Set(['a']), root, components: [] })
  assert.ok(
    issues.some((e) => /Ghost/.test(e)),
    issues.join('\n'),
  )
  assert.ok(
    issues.some((e) => /nope/.test(e)),
    issues.join('\n'),
  )
  const { json } = exportDesign({ title: 'T', designSize: { X: 100, Y: 100 }, root, components: [], images: [] })
  assert.doesNotMatch(JSON.stringify(json), /"Bind"/)
})

test('fieldUsers：Bind 和旧写法 DataField 都算「用在」，子控件里的带上子控件名', () => {
  const root: Widget = {
    ...emptyRoot('game'),
    Children: [
      { id: 't', Type: 'TextBlock', Name: 'Title', Properties: { Bind: { Text: 'title' } } },
      { id: 'l', Type: 'TextBlock', Name: 'Old', Properties: { DataField: 'title' } },
    ],
  }
  const comp = {
    Name: 'Slot',
    Root: { id: 's', Type: 'Image', Name: 'Icon', Properties: { Bind: { Brush: 'avatar' } } } as Widget,
  }
  const users = fieldUsers(root, [comp as any])
  assert.deepEqual(
    users.get('title')?.map((u) => u.label),
    ['Title', 'Old'],
  )
  assert.equal(users.get('avatar')?.[0].label, 'Slot / Icon')
  assert.equal(users.get('avatar')?.[0].tree, 'Slot')
})
