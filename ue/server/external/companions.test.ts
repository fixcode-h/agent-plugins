// 一起用的独立工具（UEToVS、EmmyLua、Epic MCP）：装没装、接没接、替谁写什么。
// 用法（在仓库根）：node scripts/test.mjs ue server/external/companions.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import type { CompanionCtx, CompanionServer } from '../../../sdk/server.ts'
import { ueCompanions } from './companions.ts'

const tmp = await mkdtemp(path.join(os.tmpdir(), 'ue-companions-'))
const env = { ...process.env }
after(async () => {
  process.env = env
  await rm(tmp, { recursive: true, force: true })
})

type Servers = Record<string, CompanionServer>

/** 一台新电脑：用户目录是空的 */
async function home(name: string) {
  const dir = path.join(tmp, name)
  const local = path.join(dir, 'Local')
  await mkdir(local, { recursive: true })
  Object.assign(process.env, { HOME: dir, USERPROFILE: dir, LOCALAPPDATA: local })
  return { dir, local }
}

/** a 只有全局配置，b 还读项目里的 .mcp.json；两个项目 */
const ctx = (all: { a?: Servers; b?: Servers; projects?: Record<string, Servers> } = {}): CompanionCtx => ({
  clis: [
    { id: 'a', name: 'A', projectFiles: [] },
    { id: 'b', name: 'B', projectFiles: ['.mcp.json'] },
  ],
  entries: async (cli) => all[cli as 'a' | 'b'] ?? {},
  projectEntries: async (_cli, root) => {
    if (root === '/bad') throw new Error('读不了')
    return all.projects?.[root] ?? {}
  },
  projects: [
    { id: '1', name: 'One', root: '/one' },
    { id: '2', name: 'Two', root: '/two' },
    { id: '3', name: 'Bad', root: '/bad' },
  ],
})

test('都没装：说怎么装，也不列 Epic 的；卸掉以后留在配置里的那一条还认得出来，撤得掉', async () => {
  await home('empty')
  const left = { uetovs: { command: 'uetovs-mcp.cmd' } }
  const list = await ueCompanions(ctx({ a: left }))
  assert.deepEqual(
    list.map((x) => [x.id, x.installed, x.entry?.name, x.on]),
    [
      ['uetovs', false, 'uetovs', { a: true, b: false }],
      ['emmylua', false, 'emmylua', { a: false, b: false }],
    ],
  )
  for (const x of list) assert.match(x.note!, new RegExp(`没找到 ${x.name}`))
})

test('装好了：写的条目和它们自己的安装器一样，只替没有项目配置的 Agent 写', async () => {
  const { dir, local } = await home('ready')
  const launcher = path.join(local, 'UEToVS', 'Mcp', 'uetovs-mcp.cmd')
  await mkdir(path.dirname(launcher), { recursive: true })
  await writeFile(launcher, '')
  const emmy = path.join(dir, '.emmylua')
  await mkdir(path.join(emmy, 'mcp-instances'), { recursive: true })
  await writeFile(path.join(emmy, 'mcp-plugin.json'), JSON.stringify({ v: 1, port: 9400 }))
  const [uetovs, emmylua] = await ueCompanions(
    ctx({
      a: { emmylua: { url: 'http://127.0.0.1:9400/mcp' } },
      projects: { '/one': { code: { command: 'cmd', args: ['/c', '%LOCALAPPDATA%\\UEToVS\\Mcp\\uetovs-mcp.cmd'] } } },
    }),
  )
  assert.deepEqual(uetovs.entry, {
    name: 'uetovs',
    command: launcher,
    args: [],
    fields: { env_vars: ['AGENT_PANEL_RUN'] },
    clis: ['a'],
  })
  // 改了名字的也认得出来；一个项目的配置读不出来，不影响别的
  assert.deepEqual(uetovs.on, { a: false, b: true })
  assert.match(uetovs.note!, /\.mcp\.json 由 UEToVS 写.*还没接上的项目：Two、Bad$/s)
  assert.deepEqual(emmylua.entry, { name: 'emmylua', url: 'http://127.0.0.1:9400/mcp', clis: ['a'] })
  assert.deepEqual(emmylua.on, { a: true, b: false })
  assert.match(emmylua.note!, /IDEA 没开着/)
  // 开着了就不提
  await writeFile(path.join(emmy, 'mcp-instances', `${process.pid}.json`), '{}')
  assert.doesNotMatch((await ueCompanions(ctx()))[1].note!, /IDEA 没开着/)
})

test('Epic 的只在接着时列出来提醒：按名字或本机 8000 端口的 /mcp 认', async () => {
  await home('epic')
  const epic = async (all: Parameters<typeof ctx>[0]) =>
    (await ueCompanions(ctx(all))).find((x) => x.id === 'unreal-mcp')
  const hit = await epic({ projects: { '/two': { ue: { url: 'http://localhost:8000/mcp' } } } })
  assert.deepEqual(hit?.on, { a: false, b: true })
  assert.ok(hit?.warn && !hit.entry)
  assert.ok(await epic({ a: { 'unreal-mcp': { command: 'x' } } }))
  assert.equal(
    await epic({ a: { other: { url: 'http://example.com:8000/mcp' }, v: { url: 'http://localhost:8000/v1' } } }),
    undefined,
  )
})
