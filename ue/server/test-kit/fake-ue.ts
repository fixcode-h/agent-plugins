import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { PluginServerContext } from '../../../sdk/server.ts'
import type { Card } from '../instances.ts'
import type { OpCtx } from '../ops.ts'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'

/**
 * 单测用的小 UE：临时项目 + 名片 + 只回指定内容的桥接，让 runOp、关后台编辑器这些走真的发现进程、发请求那条路。
 * 整套假桥接（scripts/fake-bridge.mjs）给冒烟测试用，单测只关心一两个操作，用这个
 */
export interface FakeUe {
  card: Card
  /** 收到的请求，按顺序 */
  calls: { op: string; args: Record<string, unknown>; expiresAt?: number }[]
}

/** 回 undefined 是断开连接（游戏线程卡住时排队的连接会被拒）；/info 的内容按 op = 'info' 问 */
export type Reply = (op: string, args: Record<string, unknown>) => unknown

const cleanups: (() => unknown)[] = []

/** 每个测试文件的 after 里调一次 */
export async function cleanupFakes() {
  for (const f of cleanups.reverse()) await f()
  cleanups.length = 0
}

export async function fakeProject(id = 'p1'): Promise<UeProject> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'ue-fake-'))
  cleanups.push(() => rm(tmp, { recursive: true, force: true, maxRetries: 5 }))
  setCtx({
    t: (zh: string, vars?: Record<string, string | number>) =>
      zh.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? '')),
    dataDir: path.join(tmp, 'data'),
    config: () => ({}),
    log: { info() {}, warn() {}, error() {} },
    pages: { push: () => 0 },
    emit: () => undefined,
  } as unknown as PluginServerContext)
  const root = path.join(tmp, 'Game')
  await mkdir(path.join(root, 'Content'), { recursive: true })
  return {
    id,
    name: 'Fake',
    root,
    uproject: path.join(root, 'Game.uproject'),
    engine: { dir: '', version: '5.4' },
    vcs: 'none',
    target: {},
    perms: { runtime: 'write', asset: 'write', struct: 'write', python: 'write' },
  } as unknown as UeProject
}

/** 一个真的子进程：关后台编辑器要看它到底退没退 */
export function fakeProcess(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  child.on('error', () => undefined)
  cleanups.push(() => child.kill('SIGKILL'))
  return child
}

export async function fakeUe(
  p: UeProject,
  o: { kind?: string; bridge?: string; pid?: number; reply: Reply },
): Promise<FakeUe> {
  const calls: FakeUe['calls'] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const isInfo = req.url === '/info'
      const q = isInfo ? { op: 'info', args: {} } : (JSON.parse(body) as FakeUe['calls'][number])
      if (!isInfo) calls.push(q)
      const r = o.reply(q.op, q.args ?? {})
      if (r === undefined) return void req.socket.destroy()
      res.end(JSON.stringify(r))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const card = {
    pid: o.pid ?? process.pid,
    port: (server.address() as AddressInfo).port,
    token: 't',
    kind: o.kind ?? 'editor',
    engine: '5.4',
    bridge: o.bridge ?? '2.29.0',
    project: '',
    startedAt: '',
  } as Card
  const dir = path.join(p.root, 'Saved', 'UELink', 'instances')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, `${card.pid}.json`), JSON.stringify(card))
  return { card, calls }
}

export const userCtx = (project: UeProject): OpCtx => ({ project, actor: { kind: 'user' } })
