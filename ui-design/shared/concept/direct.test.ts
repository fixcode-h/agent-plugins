import assert from 'node:assert/strict'
import test from 'node:test'
import { Annotation, ConceptState } from '../design.ts'
import { directPlan, markPoint, regionsText } from './direct.ts'

const img = (id: string) => ({ id, file: `${id}.png`, width: 1000, height: 500, source: 'browser' as const, at: '' })
const mark = (o: Partial<Annotation> & Pick<Annotation, 'shape' | 'points'>) =>
  Annotation.parse({ id: 'm', target: 'concept:c1_1', ...o })

test('直接出图：没有原画或「再出几张」出新的一组，否则在正在看的那张上改', () => {
  const empty = ConceptState.parse({})
  assert.deepEqual(directPlan(empty, { text: '背包', count: 3, marks: [] }), { prompt: '背包', count: 3, regions: [] })
  const c = ConceptState.parse({ images: [img('c1_1'), img('c1_2')], selected: 'c1_1' })
  const edit = directPlan(c, {
    text: '按标注修改',
    count: 3,
    marks: [mark({ shape: 'rect', points: [100, 100, 200, 100], note: '货币改成三种' })],
  })
  assert.equal(edit.base, 'c1_1')
  assert.equal(edit.count, 1)
  assert.deepEqual(edit.regions, [{ x: 0.2, y: 0.3, note: 'Change: 货币改成三种' }])
  assert.equal(directPlan(c, { text: 'x', count: 2, marks: [], fresh: true }).base, undefined)
})

test('标注落点：箭头取指向点，打点就是那一点，坐标限在图内', () => {
  const size = { width: 1000, height: 500 }
  assert.deepEqual(markPoint(mark({ shape: 'arrow', points: [0, 0, 500, 250] }), size), { x: 0.5, y: 0.5 })
  assert.deepEqual(markPoint(mark({ shape: 'pin', points: [2000, -5] }), size), { x: 1, y: 0 })
  assert.match(regionsText([{ x: 0.25, y: 0.5, note: 'Remove this part' }]), /\(25%, 50%\): Remove this part/)
})
