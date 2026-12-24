// 假编辑器里 UEKit 扩展的操作（GameTest、AssetForge）：只记收到了什么、回最少够用的字段（fake-editor.mjs 用）。
// 跑测试是真的要一会儿的：开始后 RUN_MS 才跑完，等进度、正跑着去停都测得到

const RUN_MS = 1500

/** getState：假桥接起来以后才有状态，操作表却要先给它 */
export function fakeExtOps(getState) {
  let test = { runId: 'r0', until: 0, stopped: false }
  const note = (what) => getState().calls.push(what)
  const job = () => ({
    runId: test.runId,
    busy: !test.stopped && Date.now() < test.until,
    succeeded: !test.stopped,
    failed: 0,
  })
  return {
    'gt.health': () => ({ version: '2.21.0' }),
    'gt.run': (a) => {
      note(`gt.run ${a.scenario ?? JSON.stringify(a.steps)}`)
      test = { runId: `r${Number(test.runId.slice(1)) + 1}`, until: Date.now() + RUN_MS, stopped: false }
      return { runId: test.runId }
    },
    'gt.step': (a) => (note(`gt.step ${JSON.stringify(a.step)}`), { status: 'passed' }),
    'gt.job': job,
    'gt.report': job,
    'gt.stop': () => {
      note('gt.stop')
      test.stopped = true
      return {}
    },
    'forge.import': (a) => {
      note(`forge.import${a.dryRun ? ' dryRun' : ''} ${a.configs.join(',')}`)
      return { id: 'f1', total: a.configs.length }
    },
    'forge.job': () => ({ id: 'f1', running: false, done: 1, failed: 0 }),
  }
}
