import assert from 'node:assert/strict'
import test from 'node:test'
import { encodePng } from '../image.ts'
import { partCropUsable, partImageMode } from './flow.ts'

const png = (width: number, height: number) =>
  encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(255) })

test('部件出图方式：默认全部重画，设置选 auto 才按清晰度截取', () => {
  assert.equal(partImageMode(undefined), 'redraw')
  assert.equal(partImageMode({ partImageMode: 'redraw' }), 'redraw')
  assert.equal(partImageMode({ partImageMode: 'auto' }), 'auto')
  assert.equal(partImageMode({ partImageMode: '乱写' }), 'redraw')
})

test('截下来的那块不小于图片位的 70% 才直接用', () => {
  assert.ok(partCropUsable(png(80, 80), { width: 80, height: 80 }))
  assert.ok(partCropUsable(png(120, 60), { width: 160, height: 80 }))
  // 主面板框在部件图里只有 689×485，拉到 1120×904 会糊：交给生图重画
  assert.ok(!partCropUsable(png(689, 485), { width: 1120, height: 904 }))
})
