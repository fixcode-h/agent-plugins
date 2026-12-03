import { findGroups } from '../restore/grid.ts'
import type { ElementKind, RestoreElement, RestoreState } from '../restore/schema.ts'
import type { PartKind, PartsElement, PartsManifest } from './schema.ts'

/**
 * 件表 → 还原的元素表：拼界面直接走照原画还原的切图、搭建、校验三步（shared/restore/steps.ts），
 * 件的 PNG 当成「图层」交给切图那一步（和 PSD 图层同一条路，不再从原画抠），位置用对位算出的框。
 * 父子关系、重复组、九宫格、按钮各态都由还原编译器按框算，件表里不再重复写
 */

const KIND: Record<PartKind | 'text', ElementKind> = {
  background: 'background',
  panel: 'panel',
  frame: 'panel',
  button: 'button',
  tab: 'button',
  slot: 'slot',
  bar: 'bar',
  icon: 'icon',
  portrait: 'decoration',
  deco: 'decoration',
  text: 'text',
}

export const elementKindOf = (k: PartKind | 'text') => KIND[k]

/** 一件（连同重复的位置）变成几个元素；没有位置的跳过（还没对位、也没从原画抠） */
function toElements(e: PartsElement): RestoreElement[] {
  if (!e.box) return []
  const kind = KIND[e.kind]
  const base: RestoreElement = {
    id: e.id,
    kind,
    name: e.name || e.id,
    box: e.box,
    confidence: e.score ?? 1,
    source: 'ai',
    ...(e.text ? { text: e.text } : {}),
    ...(e.states.normal ? { layer: e.states.normal } : {}),
    ...(e.states.hover || e.states.pressed || e.states.disabled
      ? { states: { hover: e.states.hover, pressed: e.states.pressed, disabled: e.states.disabled } }
      : {}),
  }
  return [
    base,
    ...e.instances.map((p, i) => ({
      ...base,
      id: `${e.id}__${i + 2}`,
      name: `${base.name}_${i + 2}`,
      box: { ...e.box!, x: p.x, y: p.y },
    })),
  ]
}

/** 拼界面用的还原状态：原画当来源，件当图层；没有背景件时补一个整屏背景，从原画挖掉各件后补底 */
export function restoreFromParts(m: PartsManifest, conceptFile: string): RestoreState {
  const elements = m.elements.flatMap(toElements)
  if (!elements.some((e) => e.kind === 'background'))
    elements.unshift({
      id: 'bg_main',
      kind: 'background',
      name: 'Bg_Main',
      box: { x: 0, y: 0, w: m.art.width, h: m.art.height },
      confidence: 1,
      source: 'ai',
    })
  else for (const e of elements) if (e.kind === 'background') e.box = { x: 0, y: 0, w: m.art.width, h: m.art.height }
  const groups = findGroups(elements, 'p')
  return {
    source: { kind: 'concept', file: conceptFile, name: m.concept, width: m.art.width, height: m.art.height },
    steps: {
      source: { status: 'done', versions: [] },
      elements: { status: 'done', versions: [] },
    },
    elements,
    groups,
    states: [],
  }
}

/** 要九宫格的元素（件表里标了 nineSlice 的，连同它重复的位置） */
export const nineSliceIds = (m: PartsManifest) =>
  new Set(
    m.elements.filter((e) => e.nineSlice).flatMap((e) => [e.id, ...e.instances.map((_, i) => `${e.id}__${i + 2}`)]),
  )
