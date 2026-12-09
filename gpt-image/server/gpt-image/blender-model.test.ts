import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ConvBook } from './convs.ts'
import type { BridgeHost } from './host.ts'
import { createService } from './service.ts'

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

/** 假主机：记下发给扩展的任务，回一张图 + 扩展取回的文件（Dot 回复里的 .blend） */
function fakeHost(reply: Record<string, unknown>) {
  const sent: Record<string, any>[] = []
  const host = {
    generate: async (payload: Record<string, any>) => (sent.push(payload), reply),
  } as unknown as BridgeHost
  return { host, sent }
}

const env = (dir: string) => ({ owner: 't1', cwd: dir, outDir: path.join(dir, 'images') })

test('Blender 模型：一律走 Dot、提示词带一比一还原和贴图要求；.blend 存在图片旁边，结果列出 models', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gi-blend-'))
  const { host, sent } = fakeHost({
    images: [{ mime: 'image/png', base64: PNG_1PX }],
    files: [
      { name: 'RedBrick_TrackKit.blend', base64: Buffer.from('BLENDER-v403').toString('base64') },
      { name: 'notes.py', base64: Buffer.from('print(1)').toString('base64') },
    ],
    conversationUrl: 'https://chatgpt.com/dots/x',
  })
  const svc = createService({
    host,
    convs: new ConvBook(dir),
    bundledVersion: () => '1.3.0',
    config: () => ({ dotMode: 'off', dotUrl: 'https://chatgpt.com/dots/x' }),
  })
  const r = await svc.generate(
    { user_request: '赛道拼接件，要模型', raw: true, prompt: '红砖赛道拼接件', blender_model: true },
    env(dir),
  )
  assert.equal(sent[0].site, 'dot')
  assert.equal(sent[0].expectFiles, true)
  assert.match(sent[0].prompt, /一比一还原/)
  assert.match(sent[0].prompt, /贴图由你自己生成/)
  assert.match(sent[0].prompt, /Principled BSDF/)
  assert.match(sent[0].prompt, /Non-Color/)
  assert.equal(r.models?.length, 1, '脚本这类文件不收')
  const m = r.models![0]
  assert.equal(m.kind, 'blend')
  assert.equal(m.name, 'RedBrick_TrackKit.blend')
  assert.equal(path.dirname(m.path), path.dirname(r.files![0].path))
  assert.equal(readFileSync(m.path, 'utf8'), 'BLENDER-v403')
  assert.ok(r.notes?.some((n) => /blender_python|libraries\.load/.test(n)))
})

test('Blender 模型：没填 Dot 链接直接报错；只回了模型没有图也算成功；扩展给的是下载目录里的路径时复制过来', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gi-blend-'))
  const none = createService({
    host: fakeHost({}).host,
    convs: new ConvBook(dir),
    bundledVersion: () => '1',
    config: () => ({}),
  })
  await assert.rejects(
    none.generate({ user_request: 'x', raw: true, prompt: '做模型', blender_model: true }, env(dir)),
    /Dot 链接/,
  )

  const dl = path.join(dir, 'Downloads-abc123')
  writeFileSync(dl, 'BLEND-FROM-DISK')
  const { host } = fakeHost({ images: [], files: [{ name: 'Kit.blend', diskPath: dl }] })
  const svc = createService({
    host,
    convs: new ConvBook(dir),
    bundledVersion: () => '1',
    config: () => ({ dotUrl: 'https://chatgpt.com/dots/x' }),
  })
  const r = await svc.generate(
    { user_request: '照这张图建模', raw: true, prompt: '把附件这张图做成可编辑的 Blender 模型', blender_model: true },
    env(dir),
  )
  assert.equal(r.files?.length, 0)
  assert.equal(readFileSync(r.models![0].path, 'utf8'), 'BLEND-FROM-DISK')
  assert.ok(existsSync(dl), '下载目录里的原文件不动')
  assert.ok(r.notes?.some((n) => n.includes(dl)))
})
