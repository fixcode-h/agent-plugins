import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOps, imageUseOps } from './design-ops.ts'
import { emptyRoot } from './design.ts'
import type { Widget } from './umg.ts'

const tree = (): Widget => ({
  ...emptyRoot('game'),
  Children: [
    { id: 'p', Type: 'Border', Name: 'Panel', Properties: {} },
    { id: 't', Type: 'TextBlock', Name: 'Title', Properties: {} },
  ],
})

test('imageUseOps：列图时写的 widgets 直接挂到控件上，九宫格按 Box', () => {
  const ops = imageUseOps([
    {
      id: 'frame',
      width: 400,
      height: 300,
      nineSlice: { Left: 0.2, Top: 0.2, Right: 0.2, Bottom: 0.2 },
      widgets: ['Panel'],
    },
    { id: 'slot', width: 96, height: 96, widgets: ['Cell/Bg'] },
    { id: 'icon', width: 64, height: 64 },
  ])
  assert.equal(ops.length, 2)
  assert.deepEqual(ops[1], {
    op: 'useImage',
    in: 'Cell',
    target: 'Bg',
    image: { id: 'slot', width: 96, height: 96, nineSlice: undefined },
    state: 'normal',
  })
  const r = applyOps({ root: tree(), components: [] }, [ops[0]])
  assert.deepEqual(r.errors, [])
  const bg = r.state.root.Children![0].Properties.Background as any
  assert.equal(bg.ResourceObject, 'img:frame')
  assert.equal(bg.DrawAs, 'Box')
})

test('useImage：不能放图的控件报清楚怎么改', () => {
  const r = applyOps(
    { root: tree(), components: [] },
    imageUseOps([{ id: 'x', width: 8, height: 8, widgets: ['Title'] }]),
  )
  assert.match(r.errors[0], /不能直接放图/)
})
