import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  blockParents,
  callTree,
  groupPhases,
  listedSteps,
  outcomeOf,
  pendingRows,
  phaseOf,
  recordKey,
} from './phases.ts'

const r = (o: Record<string, unknown>) => ({ index: 0, status: 'succeeded', ...o }) as never

test('子脚本的步骤挂在调用那一步下面，调用行排在前面', () => {
  const rows = callTree([
    r({ path: 'steps.0' }),
    r({ path: 'steps.0', calls: ['c1'], title: '子1' }),
    r({ path: 'steps.1', calls: ['c1'], title: '子2' }),
    r({ path: 'steps.1', id: 'c1', action: 'call', block: true }),
    r({ path: 'steps.2' }),
  ])
  assert.deepEqual(
    rows.map((x) => [x.key, x.depth]),
    [
      ['steps.0', 0],
      ['c1', 0],
      ['steps.0', 1],
      ['steps.1', 1],
      ['steps.2', 0],
    ],
  )
  assert.equal(rows[1].step && (rows[1].step as { action: string }).action, 'call')
})

test('调用还没跑完：先给一个占位行，子步骤挂在下面；两层调用缩两级', () => {
  const rows = callTree([r({ path: 'steps.0', calls: ['c1'] }), r({ path: 'steps.0', calls: ['c1', 'c2'] })])
  assert.deepEqual(
    rows.map((x) => [x.key, x.depth, !!x.step]),
    [
      ['c1', 0, false],
      ['steps.0', 1, true],
      ['c2', 1, false],
      ['steps.0', 2, true],
    ],
  )
})

test('循环里调两次同一个脚本：各自一组', () => {
  const rows = callTree([
    r({ path: 'steps.0', calls: ['c1'] }),
    r({ path: 'steps.0.do.0', id: 'c1', action: 'call', block: true }),
    r({ path: 'steps.0', calls: ['c1'] }),
    r({ path: 'steps.0.do.0', id: 'c1', action: 'call', block: true }),
  ])
  assert.deepEqual(
    rows.map((x) => x.depth),
    [0, 1, 0, 1],
  )
})

test('预备失败算前置不满足，开始段没跑', () => {
  const recs = [
    r({ setup: true, index: 0 }),
    r({ setup: true, index: 1, status: 'failed' }),
    r({ path: 'steps.0', status: 'skipped' }),
    r({ teardown: true, path: 'teardown.0' }),
  ]
  assert.equal(outcomeOf(recs), 'blocked')
  const g = groupPhases(recs, { live: false })
  assert.deepEqual(
    g.map((x) => x.state),
    ['blocked', 'skipped', 'passed'],
  )
})

test('开始段失败是失败；结束的警告不改结论', () => {
  const recs = [r({ path: 'steps.0', status: 'failed' }), r({ teardown: true, status: 'failed', warn: true })]
  assert.equal(outcomeOf(recs), 'failed')
  assert.equal(groupPhases(recs, { live: false })[2].state, 'warned')
})

test('跑着时按 job 的 phase / phases 定当前段和进度；空段标 empty', () => {
  const g = groupPhases([r({ path: 'steps.0' })], {
    live: true,
    phase: 'steps',
    phases: { setup: { done: 0, total: 0 }, steps: { done: 1, total: 5 }, teardown: { done: 0, total: 2 } },
  })
  assert.deepEqual(
    g.map((x) => [x.state, x.done, x.total]),
    [
      ['empty', 0, 0],
      ['running', 1, 5],
      ['pending', 0, 2],
    ],
  )
})

test('不同段、不同子脚本的同号记录键不撞', () => {
  const a = recordKey(r({ index: 0, setup: true }))
  const b = recordKey(r({ index: 0, path: 'steps.0' }))
  const c = recordKey(r({ index: 0, path: 'steps.0', calls: ['c1'] }))
  assert.equal(new Set([a, b, c]).size, 3)
})

test('跑着时补上还没跑到的顶层步骤：已跑的不重复，正在跑的调用 / 块里时下一步不转圈', () => {
  const outline = [
    { id: 'c1', action: 'call' },
    { id: 's1', action: 'click' },
    { id: 's2', action: 'check' },
  ]
  // 第一步跑完：后两步没跑到，s1 是下一步
  const done = [{ index: 0, action: 'call', status: 'succeeded', path: 'steps.0', id: 'c1', block: true }]
  const p1 = pendingRows('steps', done, callTree(done), outline, true)
  assert.deepEqual(
    p1.map((r) => [r.key, !!r.next]),
    [
      ['s1', true],
      ['s2', false],
    ],
  )
  // 调用还在跑（只有子脚本的记录）：c1 是占位行不再补，s1 不转圈
  const inCall = [{ index: 0, action: 'key', status: 'succeeded', path: 'steps.0', calls: ['c1'] }]
  const p2 = pendingRows('steps', inCall, callTree(inCall), outline, true)
  assert.deepEqual(
    p2.map((r) => [r.key, !!r.next]),
    [
      ['s1', false],
      ['s2', false],
    ],
  )
  // 还没开始的段：全列出来、都不转圈
  assert.equal(pendingRows('teardown', [], [], [{ action: 'api' }], false)[0].key, 'teardown.0')
})

// 截图里的情况（2026-11-30）：预备段的两个 group 已经跑完，开始段跑到第 2 步；旧 GameTest 只给段的直接子步骤标 setup，
// 推送事件的 phase 是 progress。以前预备段显示「2 步 · 等待」，开始段列出 group 里的十几行、标「第 5/5 步」
test('预备段 group 里的步骤按路径归到预备段，缩进挂在 group 下面；跑完的 group 收起', () => {
  const recs = [
    r({ path: 'setup.0.do.0', title: '记录 Loading' }),
    r({ path: 'setup.0.do.1', title: '等 Loading 消失' }),
    r({ path: 'setup.0', block: true, action: 'group', title: '准备环境' }),
    r({ path: 'setup.1.do.0', title: '查配置' }),
    r({ path: 'setup.1', block: true, action: 'group', title: '前置检测' }),
    r({ path: 'steps.0', title: '点交互按钮' }),
    r({ path: 'steps.1.do.0', title: '推进对话' }),
  ]
  const g = groupPhases(recs, {
    live: true,
    phase: 'progress',
    phases: { setup: { done: 0, total: 2 }, steps: { done: 1, total: 5 }, teardown: { done: 0, total: 2 } },
  })
  assert.deepEqual(
    g.map((x) => [x.state, x.done, x.total]),
    [
      ['passed', 2, 2],
      ['running', 1, 5],
      ['pending', 0, 2],
    ],
  )
  assert.deepEqual(
    g[0].rows.map((x) => [x.key, x.depth, !!x.inDone]),
    [
      ['setup.0', 0, false],
      ['setup.0.do.0', 1, true],
      ['setup.0.do.1', 1, true],
      ['setup.1', 0, false],
      ['setup.1.do.0', 1, true],
    ],
  )
  // 开始段第 2 步是块、还在跑：先列一行占位，里面跑完的步骤挂在下面，不和顶层步骤排一级
  assert.deepEqual(
    g[1].rows.map((x) => [x.key, x.depth, x.kind ?? '']),
    [
      ['steps.0', 0, ''],
      ['steps.1', 0, 'block'],
      ['steps.1.do.0', 1, ''],
    ],
  )
})

test('子脚本里的记录按调用那一步的路径归段；附带 GM 跟主步骤同一级', () => {
  assert.equal(phaseOf(r({ path: 'steps.0', calls: ['setup.1.do.0'] })), 'setup')
  assert.equal(phaseOf(r({ path: 'setup.0' })), 'setup')
  assert.equal(phaseOf(r({ path: 'teardown.0.do.0' })), 'teardown')
  assert.deepEqual(blockParents('setup.0.do.1.hooks.ok.0'), ['setup.0'])
  assert.deepEqual(blockParents('steps.2.then.0.do.3'), ['steps.2', 'steps.2.then.0'])
})

test('循环轮询里同一步每轮一条记录：合成一行，记最后一次和跑了几次（用户 2026-11-30）', () => {
  const recs = [
    r({ setup: true, path: 'setup.0', title: '生成测试 NPC' }),
    ...Array.from({ length: 8 }, (_, i) =>
      r({ setup: true, path: 'setup.1.do.0', title: '查交互物实例 ID', iter: i, message: i < 7 ? '-1' : '8' }),
    ),
    r({ setup: true, path: 'setup.1', action: 'loop', block: true, title: '等交互物创建' }),
  ]
  const rows = callTree(recs)
  assert.deepEqual(
    rows.map((x) => [x.key, x.depth, x.times]),
    [
      ['setup.0', 0, undefined],
      ['setup.1', 0, undefined],
      ['setup.1.do.0', 1, 8],
    ],
  )
  assert.equal((rows[2].step as unknown as { message: string }).message, '8')
  // 步数按列出来的行数：块那一步不算、8 轮算一步
  assert.equal(listedSteps(recs).length, 2)
})

test('循环里的块（如果）每轮合进同一行，块里的步骤也合；多步的循环体按第一次出现的顺序', () => {
  const round = () => [
    r({ path: 'steps.0.do.0' }),
    r({ path: 'steps.0.do.1.then.0' }),
    r({ path: 'steps.0.do.1', action: 'if', block: true }),
  ]
  const rows = callTree([...round(), ...round(), ...round(), r({ path: 'steps.0', action: 'loop', block: true })])
  assert.deepEqual(
    rows.map((x) => [x.key, x.depth, x.times]),
    [
      ['steps.0', 0, undefined],
      ['steps.0.do.0', 1, 3],
      ['steps.0.do.1', 1, 3],
      ['steps.0.do.1.then.0', 2, 3],
    ],
  )
})

test('循环里写了 id 的如果：没走分支的轮次和走了分支的轮次合成一行（用户 2026-12-03）', () => {
  const skip = () => [
    r({ path: 'steps.0.do.0', title: '读剧情玩家状态' }),
    r({ path: 'steps.0.do.1', id: 'onLine', action: 'if', block: true, message: '条件都不成立，没有 else' }),
  ]
  const take = () => [
    r({ path: 'steps.0.do.0', title: '读剧情玩家状态' }),
    r({ path: 'steps.0.do.1.then.0' }),
    r({ path: 'steps.0.do.1', id: 'onLine', action: 'if', block: true, message: '走了 then' }),
  ]
  const rows = callTree([...skip(), ...skip(), ...skip(), ...skip(), ...take(), ...take()])
  assert.deepEqual(
    rows.map((x) => [x.key, x.depth, x.times]),
    [
      ['steps.0', 0, undefined],
      ['steps.0.do.0', 1, 6],
      ['onLine', 1, 6],
      ['steps.0.do.1.then.0', 2, 2],
    ],
  )
  assert.equal((rows[2].step as unknown as { message: string }).message, '走了 then')
  // 先走分支、后面几轮没走：同样合进一行
  const back = callTree([...take(), ...skip(), ...skip()])
  assert.deepEqual(
    back.map((x) => [x.key, x.depth, x.times]),
    [
      ['steps.0', 0, undefined],
      ['steps.0.do.0', 1, 3],
      ['steps.0.do.1', 1, 3],
      ['steps.0.do.1.then.0', 2, undefined],
    ],
  )
})

test('循环还在跑：合并后的行照样挂在块的占位行下面', () => {
  const rows = callTree([r({ path: 'steps.0.do.0' }), r({ path: 'steps.0.do.0' })])
  assert.deepEqual(
    rows.map((x) => [x.key, x.depth, !!x.step, x.times]),
    [
      ['steps.0', 0, false, undefined],
      ['steps.0.do.0', 1, true, 2],
    ],
  )
})

test('正在跑的那一条（GameTest 2.16.0 current）挂在调用下面、不算做完', () => {
  const recs = [
    { index: 0, status: 'succeeded', path: 'setup.0', setup: true, action: 'wait' },
    { index: 0, status: 'succeeded', path: 'steps.0', calls: ['prep'], setup: true, action: 'click' },
    { index: -1, status: 'running', path: 'steps.1', calls: ['prep'], setup: true, action: 'wait' },
  ]
  const g = groupPhases(recs, { live: true, phase: 'setup', phases: { setup: { done: 1, total: 3 } } })[0]
  assert.equal(g.done, 1)
  assert.deepEqual(
    g.rows.map((r) => [r.key, r.depth, r.step?.status ?? '']),
    [
      ['setup.0', 0, 'succeeded'],
      ['prep', 0, ''],
      ['steps.0', 1, 'succeeded'],
      ['steps.1', 1, 'running'],
    ],
  )
})

test('循环进了下一轮：这一轮还没跑到的行标 stale，循环行标第几轮（用户 2026-12-04）', () => {
  const round = () => [
    r({ path: 'steps.0.do.0', title: '等本回合出杯窗口' }),
    r({ path: 'steps.0.do.1', title: '等玩家选择' }),
    r({ path: 'steps.0.do.2', id: 'over', action: 'if', block: true, message: '条件都不成立，没有 else' }),
    r({ path: 'steps.0.do.3', title: '准备进入下一回合' }),
  ]
  const live = r({ path: 'steps.0.do.0', status: 'running' })
  const rows = callTree([...round(), ...round(), ...round(), live])
  assert.deepEqual(
    rows.map((x) => [x.key, x.times, !!x.stale, x.round]),
    [
      ['steps.0', undefined, false, 4],
      ['steps.0.do.0', 4, false, undefined],
      ['steps.0.do.1', 3, true, undefined],
      ['over', 3, true, undefined],
      ['steps.0.do.3', 3, true, undefined],
    ],
  )
  // 这一轮跑到第二步：第一步不再是 stale
  const more = callTree([...round(), ...round(), r({ path: 'steps.0.do.0' }), r({ path: 'steps.0.do.1' })])
  assert.deepEqual(
    more.map((x) => [x.key, !!x.stale, x.round]),
    [
      ['steps.0', false, 3],
      ['steps.0.do.0', false, undefined],
      ['steps.0.do.1', false, undefined],
      ['over', true, undefined],
      ['steps.0.do.3', true, undefined],
    ],
  )
  // 第一轮还没跑完：没有 stale，也不标轮次
  const first = callTree(round().slice(0, 2))
  assert.ok(first.every((x) => !x.stale && !x.round))
  // 循环跑完收口：都照常显示，不标 stale、不标轮次
  const end = callTree([
    ...round(),
    ...round(),
    r({ path: 'steps.0.do.0' }),
    r({ path: 'steps.0', action: 'loop', block: true }),
  ])
  assert.ok(end.every((x) => !x.stale && !x.round))
})

test('外层循环下一轮重新打开里层循环：里层的轮次从头数，上一次的行标 stale', () => {
  const inner = (n: number) =>
    Array.from({ length: n }, () => [r({ path: 'steps.0.do.0.do.0' }), r({ path: 'steps.0.do.0.do.1' })]).flat()
  const rows = callTree([
    ...inner(3),
    r({ path: 'steps.0.do.0', action: 'loop', block: true }),
    r({ path: 'steps.0.do.0.do.0' }),
  ])
  assert.deepEqual(
    rows.map((x) => [x.key, !!x.stale, x.round]),
    [
      ['steps.0', false, 2],
      ['steps.0.do.0', false, undefined],
      ['steps.0.do.0.do.0', false, undefined],
      ['steps.0.do.0.do.1', true, undefined],
    ],
  )
})
