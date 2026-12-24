// 冒烟测试的一段：编辑器里装的还是 UELink 2.28 时，放弃改动、存了一半失败、关后台编辑器。
// 回包和 2.29 不一样（fake-assets.mjs 的 assetOps228）：放弃只回个数，存了一半只回一句失败，也没有「另存一份」
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-228.mjs')
const HERO = '/Game/BP_Hero'
const LOCKED = '/Game/DT_Locked'

/** 起一个 2.28 的进程，名片写好了才返回 */
async function start(root, kind, dirty) {
  const child = spawn(process.execPath, [SCRIPT, root, kind, ...dirty], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const gone = new Promise((r) => child.once('exit', r))
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('message', resolve)
    child.once('exit', (code) => reject(new Error(`假的 2.28 桥接没起来（退出码 ${code}）`)))
  })
  return { child, gone, running: () => child.exitCode === null && child.signalCode === null }
}

export async function uelink228Checks({ plugin, api, text, tmp }) {
  const root = path.join(tmp, 'Old228')
  const content = path.join(root, 'Content')
  mkdirSync(content, { recursive: true })
  writeFileSync(path.join(root, 'Old228.uproject'), JSON.stringify({ EngineAssociation: '5.4' }))
  const heroFile = path.join(content, 'BP_Hero.uasset')
  const lockedFile = path.join(content, 'DT_Locked.uasset')
  writeFileSync(heroFile, 'v0')
  writeFileSync(lockedFile, 'v0')
  // P4 里没签出的文件就是这样：编辑器存不进去
  chmodSync(lockedFile, 0o444)
  await api('POST', '/projects', { id: 'p228', name: 'Old228', path: root, mode: 'none' })
  const dirtyIn = async (kind) => {
    const r = await api('POST', '/p/p228/op', { op: 'asset.dirty', args: {}, target: { instance: kind } })
    return r.items.map((i) => i.package).sort()
  }
  const procs = []
  try {
    const editor = await start(root, 'editor', [LOCKED])
    procs.push(editor)
    const callOf = async (taskId) => {
      const run = { taskId, agentName: 'x', skills: [], resume: false, projectId: 'p228', mode: 'agent' }
      const { servers } = await plugin.tools(run)
      const tools = Object.fromEntries((await servers[0].tools()).map((x) => [x.name, x]))
      return (name, args, allow = true) => {
        const asked = []
        const confirm = async (r) => (asked.push(`${r.title}\n${r.detail ?? ''}`), { allow, message: '' })
        return tools[name].call(args, { taskId, callId: '1', confirm }).then((r) => ({ ...r, asked }))
      }
    }
    const [mine, other] = [await callOf('t228'), await callOf('t228b')]
    const edit = (call) =>
      call('ue_blueprint', {
        action: 'edit',
        path: HERO,
        ops: [{ op: 'add_variable', name: `V${Math.random()}`, type: 'float' }],
      })
    await revertChecks({ mine, other, edit, dirtyIn, text })
    await halfSaved({ mine, edit, dirtyIn, text, heroFile, lockedFile })
    await closeBackgroundChecks({ api, dirtyIn, root, procs, editor, heroFile })
  } finally {
    for (const p of procs) p.child.kill('SIGKILL')
    await Promise.all(procs.map((p) => p.gone))
  }
}

/** 放弃：旧版分不出里面有没有用户手动改的，先问；放弃完这个包要让出来（以前按数组读 reverted，2.28 回的是数字） */
async function revertChecks({ mine, other, edit, dirtyIn, text }) {
  const edited = await edit(mine)
  assert.ok(!edited.isError, text(edited))
  assert.ok((await edit(other)).isError, '没保存的包归改它的对话，别的对话不能接着改')
  const denied = await mine('ue_asset', { action: 'revert' }, false)
  assert.ok(denied.isError && denied.asked.length === 1, text(denied))
  assert.match(denied.asked[0], /2\.28\.0/)
  assert.ok((await dirtyIn('editor')).includes(HERO), '没同意就不能动')
  const done = await mine('ue_asset', { action: 'revert' })
  assert.ok(!done.isError, text(done))
  assert.equal(done.asked.length, 1, '同一次放弃只问一遍')
  assert.ok(!(await dirtyIn('editor')).includes(HERO))
  const after = await edit(other)
  assert.ok(!after.isError, `放弃完了别的对话还是改不了：${text(after)}`)
  const back = await other('ue_asset', { action: 'revert' })
  assert.ok(!back.isError, text(back))
}

/** 两个里存进去一个：整个回失败，但存进去的那个要说出来、要能撤回 */
async function halfSaved({ mine, edit, dirtyIn, text, heroFile, lockedFile }) {
  const edited = await edit(mine)
  assert.ok(!edited.isError, text(edited))
  const saved = await mine('ue_save', { packages: [HERO, LOCKED] })
  assert.ok(saved.isError, text(saved))
  assert.match(text(saved), /DT_Locked\.uasset（只读，没签出）/)
  assert.match(text(saved), /BP_Hero/, '存进去的那个也要说')
  assert.match(readFileSync(heroFile, 'utf8'), /^saved/)
  assert.equal(readFileSync(lockedFile, 'utf8'), 'v0')
  assert.deepEqual(await dirtyIn('editor'), [LOCKED])
  const steps = JSON.parse(text(await mine('ue_undo', {})))
  const step = steps.find((i) => i.op === 'asset.save')
  assert.ok(step?.undo, `存进去的那个要能撤回：${JSON.stringify(steps)}`)
  const undone = await mine('ue_undo', { id: step.id })
  assert.ok(!undone.isError, text(undone))
  assert.equal(readFileSync(heroFile, 'utf8'), 'v0')
}

/** 后台编辑器里有没保存的：点停止不能直接关；网页「保存并关闭」存的是后台那个进程里的，存好了才关得掉 */
async function closeBackgroundChecks({ api, dirtyIn, root, procs, editor, heroFile }) {
  const bg = await start(root, 'background', [HERO])
  procs.push(bg)
  const stop = () => api('POST', '/p/p228/background', { action: 'stop' })
  assert.deepEqual(await stop(), { ok: false, unsaved: [HERO] })
  assert.ok(bg.running(), '没保存的还在里面，不能关')
  const saved = await api('POST', '/p/p228/assets/save', {
    packages: [HERO],
    compile: true,
    target: { instance: 'background' },
  })
  assert.equal(saved.state, 'saved', JSON.stringify(saved))
  assert.match(readFileSync(heroFile, 'utf8'), /^saved/)
  assert.deepEqual(await dirtyIn('background'), [])
  assert.deepEqual(await dirtyIn('editor'), [LOCKED], '前台那个进程里的不能跟着动')
  assert.deepEqual(await stop(), { ok: true })
  await bg.gone
  assert.ok(editor.running(), '只关后台那个')
}
