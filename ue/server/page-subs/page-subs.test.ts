// 插件关掉再打开后，页面关闭照样要清掉它的登记（定时算概况、日志监听、扩展事件连接、AssetForge 配置监听）。
// 面板关掉插件时撤掉它登记的回调，再打开时模块还是原来那一份。用法：npm test（不需要 UE）
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import activate from '../index.ts'
import { saveProject } from '../registry.ts'
import type { UeProject } from '../types.ts'
import { forgeWatch } from '../uekit/forge-watch.ts'
import { pushExt } from '../uekit/stream.ts'

let base = ''
before(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'ue-pages-'))
})
after(() => rm(base, { recursive: true, force: true }))

/** 一次激活给的上下文：和面板一样，关掉插件时这次登记的 onClose 全撤掉 */
function context() {
  const closers = new Set<(conn: string) => void>()
  const open = new Set<string>()
  const pushed: { event: string; to: string[] }[] = []
  const ctx = {
    id: 'ue',
    version: '0',
    previousVersion: '',
    dir: '.',
    dataDir: path.join(base, 'data'),
    config: () => ({}),
    log: { info: () => undefined, warn: () => undefined },
    t: (zh: string) => zh,
    projects: { enable: async () => undefined },
    pages: {
      open: (conn: string) => open.has(conn),
      push: (event: string, _d: unknown, to?: Iterable<string>) => pushed.push({ event, to: [...(to ?? [])] }),
      onClose: (fn: (conn: string) => void) => {
        closers.add(fn)
        return () => closers.delete(fn)
      },
    },
  } as unknown as PluginServerContext
  return {
    ctx,
    pushed,
    connect: (conn: string) => open.add(conn),
    disconnect: (conn: string) => {
      open.delete(conn)
      for (const fn of closers) fn(conn)
    },
    revoke: () => closers.clear(),
  }
}

const post = (server: { fetch?: (r: Request) => unknown }, route: string, body: unknown) =>
  Promise.resolve(
    server.fetch!(new Request(`http://x/p/p1/${route}`, { method: 'POST', body: JSON.stringify(body) })),
  ).then((r) => (r as Response).json() as Promise<{ watching?: boolean }>)

test('插件关掉再打开：页面关闭后不再给它算、不再推', async () => {
  const root = path.join(base, 'Game')
  const cfgDir = path.join(root, 'cfg')
  await mkdir(cfgDir, { recursive: true })
  await writeFile(path.join(cfgDir, 'a.json'), '{}')
  // 每次激活都走一遍：登记四种推送 → 都收得到 → 关页面 → 都收不到
  for (const name of ['第一次打开', '关掉再打开']) {
    const s = context()
    const server = (await activate(s.ctx))!
    const p = { id: 'p1', root, name: 'G', uname: 'G', uproject: path.join(root, 'G.uproject') } as unknown as UeProject
    await saveProject({
      ...p,
      engine: { dir: '', version: '5.4', association: '' },
      addedAt: '1',
    } as unknown as UeProject)
    // 断言没过也要停掉：监听还开着，测试进程退不出去，CI 会一直等到超时
    try {
      s.connect('c1')
      const forge: string[] = []
      assert.equal((await post(server, 'state/watch', { conn: 'c1' })).watching, true, name)
      assert.equal((await post(server, 'logs/watch', { conn: 'c1' })).watching, true, name)
      await post(server, 'ext/watch', { conn: 'c1' })
      assert.equal(
        (await forgeWatch('p1', cfgDir, { conn: 'c1', path: 'a.json' }, (_d, to) => forge.push(to))).watching,
        true,
      )
      pushExt('p1', { event: 'probe' })
      assert.ok(
        s.pushed.some((x) => x.event === 'uekit' && x.to.includes('c1')),
        name,
      )

      s.disconnect('c1')
      // 正在算的一次可能还没回来：等它落地再清空计数
      await new Promise((r) => setTimeout(r, 300))
      s.pushed.length = 0
      pushExt('p1', { event: 'probe' })
      await writeFile(path.join(cfgDir, 'a.json'), `{"n":"${name}"}`)
      await mkdir(path.join(root, 'Saved', 'Logs'), { recursive: true })
      await writeFile(path.join(root, 'Saved', 'Logs', 'Game.log'), name)
      // 概况每 3 秒算一次：改一下名字，还在算的话这一拍一定会推
      await saveProject({
        ...p,
        name,
        engine: { dir: '', version: '5.4', association: '' },
        addedAt: '1',
      } as unknown as UeProject)
      await new Promise((r) => setTimeout(r, 800))
      assert.deepEqual(s.pushed, [], `${name}：页面关了还在推`)
      assert.deepEqual(forge, [], `${name}：页面关了还在盯配置`)
    } finally {
      server.stop?.()
      s.revoke()
    }
  }
})
