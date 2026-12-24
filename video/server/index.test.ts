/**
 * 截帧工具给谁：面板外的 Agent 来问时没有对话（conversation 是 false），要看 origin 才给；
 * 派出的一次性子任务照旧不给。权限行、工具名和清单里登记的对不上时，挂载页勾了也列不出来
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import type { PluginRun, PluginRunSkip, PluginRunTools } from '../../sdk/server.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-video-index-'))
process.env.AGENT_PANEL_DATA = dir
after(() => rmSync(dir, { recursive: true, force: true }))

test('面板外的 Agent 拿得到截帧工具，图存在面板给那个会话的目录', async () => {
  const { default: activate } = await import('./index.ts')
  const plugin = await activate({ t: (s: string) => s } as never)
  const ask = (run: Partial<PluginRun>) => plugin.tools!(run as PluginRun) as PluginRunTools | PluginRunSkip
  assert.ok('skip' in ask({ conversation: false }))
  const got = ask({ conversation: false, origin: { kind: 'external', cli: 'codex', cliName: 'Codex' } })
  assert.ok('servers' in got)
  const [tool] = await got.servers[0].tools()
  const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'))
  assert.ok(manifest.mount.perms.some((p: { id: string }) => p.id === tool.external?.perm))
  assert.deepEqual(manifest.mount.tools[0].tools, [tool.name])
  // 存哪听面板的，不拿会话 id 去拼对话的附件目录（外面的会话没有对话目录，图会写到没人清的地方）
  let asked = 0
  const bad = await tool.call({ path: 'relative.mp4' }, {
    taskId: 'ext-codex-1',
    callId: '1',
    signal: new AbortController().signal,
    outDir: () => (asked++, dir),
  } as never)
  assert.ok(bad.isError)
  assert.equal(asked, 1)
})
