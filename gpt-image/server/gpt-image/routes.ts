/**
 * 插件页和对话卡片用的接口（挂在 /api/plugins/gpt-image/ 下）：
 * - GET status：状态面板（扩展连没连、页签、任务、额度）；
 * - POST install {browser}：一键安装——浏览器不许替用户装未上架的扩展，所以打开扩展管理页、在文件管理器里选中扩展目录，
 *   用户打开「开发者模式」点「加载已解压的扩展程序」选它即可（复用面板装自带扩展的同一套：openExtensionsPage、revealItem）；
 * - POST reveal：在文件管理器里显示扩展目录；
 * - POST reload：让连着的扩展重新加载自己（扩展代码升级后）；
 * - GET image?path=：卡片缩略图，只给这个插件存下的图片（旁边有生成记录）或对话目录里的图片。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import { openExtensionsPage } from '../bridge.ts'
import { revealItem } from '../open.ts'
import { cliSkillRoot, cliSkillState, installSkillToCli } from '../skills/cli-install.ts'
import { TASK_FILES_DIR } from '../store.ts'
import type { GptImageStatus } from '../../shared/gpt-image/types.ts'
import type { BridgeHost } from './host.ts'

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 能不能给页面看：图片扩展名，并且在对话目录里或旁边有本插件写的生成记录 */
export function servableImage(file: string, extraDirs: string[] = []) {
  const abs = path.resolve(file)
  if (!IMAGE_MIME[path.extname(abs).toLowerCase()] || !existsSync(abs)) return false
  const under = (dir: string) => !!dir && abs.startsWith(path.resolve(dir) + path.sep)
  if ([TASK_FILES_DIR, ...extraDirs].some(under)) return true
  try {
    const meta = JSON.parse(readFileSync(abs.replace(/\.[^.]+$/, '.json'), 'utf8'))
    return typeof meta?.tool === 'string' && typeof meta?.prompt === 'string'
  } catch {
    return false
  }
}

export interface RoutesDeps {
  host: BridgeHost
  status: () => GptImageStatus
  extensionDir: () => string
  /** 包里带的技能目录（skills/art/gpt-image） */
  skillDir: () => string
  outDir: () => string
  t: (zh: string) => string
}

export function gptImageApi(d: RoutesDeps) {
  const app = new Hono()
  app.get('/status', (c) => c.json(d.status()))
  app.post('/install', async (c) => {
    const { browser } = (await c.req.json().catch(() => ({}))) as { browser?: string }
    const dir = d.extensionDir()
    if (!dir) return c.json({ error: d.t('插件包里没有浏览器扩展，重新安装插件试试') }, 500)
    try {
      if (browser) openExtensionsPage(browser)
      await revealItem(dir).catch(() => {})
      return c.json({ ok: true, dir })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  })
  app.post('/reveal', async (c) => {
    const dir = d.extensionDir()
    if (!dir) return c.json({ error: d.t('插件包里没有浏览器扩展，重新安装插件试试') }, 500)
    try {
      await revealItem(dir)
      return c.json({ ok: true, dir })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  })
  app.post('/reload', (c) => {
    if (!d.host.reloadExtension())
      return c.json({ error: d.t('浏览器扩展没连上，到浏览器的扩展管理页手动点「重新加载」') }, 409)
    return c.json({ ok: true })
  })
  // 把插件带的技能装进 Claude Code 的用户级技能目录（~/.claude/skills）：面板外直接用 Claude Code 时也认得这套写法。
  // 面板自己的对话不需要（插件技能按需推送），所以只是插件页上的一个按钮，不自动装
  app.get('/skill', async (c) => {
    const cli = c.req.query('cli') || 'claude'
    try {
      return c.json({ state: await cliSkillState(cli, 'gpt-image', d.skillDir()), root: cliSkillRoot(cli) })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  })
  app.post('/skill/install', async (c) => {
    const { cli } = (await c.req.json().catch(() => ({}))) as { cli?: string }
    try {
      return c.json({ dir: await installSkillToCli(cli || 'claude', 'gpt-image', d.skillDir()) })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  })
  app.get('/image', (c) => {
    const p = c.req.query('path') ?? ''
    if (!p || !path.isAbsolute(p) || !servableImage(p, [d.outDir()])) return c.json({ error: 'not found' }, 404)
    const buf = readFileSync(p)
    return c.body(new Uint8Array(buf), 200, {
      'Content-Type': IMAGE_MIME[path.extname(p).toLowerCase()],
      'Cache-Control': 'private, max-age=300',
    })
  })
  return app
}
