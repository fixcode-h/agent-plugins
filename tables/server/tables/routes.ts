/**
 * 表格页的接口：/tables/:id（id 是项目 id）。
 * 列表、打开、内容搜索、结构文件读写；保存、版本、对比、AI 分析在各自的文件里挂到同一组路由上。
 */
import path from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { compress } from 'hono/compress'
import { t } from '../../shared/i18n.ts'
import { TableSchema, TablesConfig, tableKind, tablesOf, tablesOn } from '../../shared/tables.ts'
import type { Project } from '../../shared/schema.ts'
import { resolvePath } from '../fs.ts'
import { revealItem } from '../open.ts'
import { absPath, openTable, safeRel } from './files.ts'
import { PAGE_RESCAN_MS, listTables } from './list-index.ts'
import { MAX_HITS, searchTables } from './search.ts'
import { replaceTables } from './bulk-replace.ts'
import { TableReplaceBody } from '../../shared/table-search.ts'
import { claimTableFile } from './claim.ts'
import { readSchema, schemaDir, writeSchema } from './schema-store.ts'
import { HttpError } from './http-error.ts'
import { backup, saveTable } from './write.ts'
import { shiftReasons } from './xlsx-write.ts'
import { SheetEdit, TableSave } from '../../shared/table-edit.ts'
import { ColumnChange } from '../../shared/table-agent-cols.ts'
import { detectVcs } from '../vcs/detect.ts'
import { p4Runner } from '../p4-split.ts'
import { p4Open, p4WritePlan } from '../vcs/p4-plan.ts'
import { headerValues, sampleOne, tableSample } from './sample.ts'
import { checkTables } from './check.ts'
import { tableAt, tableHistory } from './history.ts'
import { compareProjects } from './compare.ts'
import { checkoutTable } from './checkout.ts'
import { runExport } from './export.ts'
import { enumRename } from './enum-rename.ts'
import { cellHistory } from './cell-history.ts'
import { MAX_SYNC, syncTables, type SyncBody } from './sync.ts'
import { dropProposal, getProposal, putProposal } from './proposals.ts'
import { markResolved, mergeSources, submitTable, vcsStatus } from './vcs-ops.ts'
import type { EnumRename } from '../../shared/table-enum-rename.ts'
import { stream } from 'hono/streaming'
import type { TableWatcher } from './watch.ts'
import { promptLangWord, withPromptLangRules } from '../../shared/prompt-lang.ts'
import { buildHeaderPrompt, headerVerdict } from '../../shared/table-header-ai.ts'
import { SavedAnalysis, buildTablesBody } from '../../shared/tables-assist.ts'
import { readAnalysis, writeAnalysis } from './analysis-store.ts'
import { TableCreate } from '../../shared/table-create.ts'
import { createTable } from './create.ts'
import { runScans, scanOnce } from './enum-scan.ts'
import { readScanResults } from './enum-scan-store.ts'
import type { EnumScanWatcher } from './enum-scan-watch.ts'
import { EnumScan } from '../../shared/table-enum-scan.ts'
import { buildEnumScanPrompt } from '../../shared/table-enum-scan-ai.ts'
import type { ExportEvent } from '../../shared/table-export.ts'

export interface TablesDeps {
  projects: { get(id: string): Promise<Project | null> }
  /** 外部改动检测（fs.watch + 推送，watch.ts）；单测里不给 */
  watcher?: TableWatcher
  /** 枚举扫描「盯着改动」（enum-scan-watch.ts）；单测里不给 */
  scanWatch?: EnumScanWatcher
}

/** 项目、项目目录、表格配置；没开表格功能也给（列表为空） */
export async function projectOf(deps: TablesDeps, id: string) {
  const p = await deps.projects.get(id)
  if (!p) throw new HttpError(t('项目不存在'), 404)
  const dir = p.path ? resolvePath(p.path) : ''
  const ok = dir
    ? await stat(dir)
        .then((x) => x.isDirectory())
        .catch(() => false)
    : false
  if (!ok) throw new HttpError(t('项目目录不存在：{dir}', { dir: p.path || t('（未设置）') }), 404)
  const cfg = tablesOf(p) ?? TablesConfig.parse({})
  return { project: p, dir, cfg, schemaAt: await schemaDir(dir, p.id, cfg) }
}

/** 版本命令在哪个目录跑：项目目录里的表格在项目目录跑，项目目录外的在它所在的目录跑（那边自己的仓库） */
/** P4 项目里写表格前签出：规则在面板（server/vcs/p4-plan.ts，和 Agent 改文件、UE 保存同一份）；不是 P4 项目时返回 false */
const p4Edit = (dir: string) => async (full: string) => {
  if ((await detectVcs(dir)).vcs !== 'p4') return false
  const run = p4Runner(dir)
  const plan = await p4WritePlan(run, [full])
  if (plan.error) return { ok: false, err: plan.error }
  const err = await p4Open(run, 'edit', plan.edit)
  return { ok: !err, err: err ?? '' }
}

const vcsPath = (dir: string, p: { rel: string; full: string }) =>
  absPath(p.rel) ? { cwd: path.dirname(p.full), rel: path.basename(p.full) } : { cwd: dir, rel: p.rel }

/** 页面登记要盯的文件：连接 id 是面板页面事件流给的 */
const WatchBody = z.object({
  conn: z.string().min(1).max(100),
  files: z.array(z.object({ path: z.string().min(1).max(600), mtime: z.string().max(40) })).max(500),
})

export const fail = (c: Context, e: unknown) =>
  c.json({ error: (e as Error).message }, e instanceof HttpError ? e.status : 400)

export function tablesApi(deps: TablesDeps) {
  return (
    new Hono()
      // 表格内容、列表都是大 JSON（一万行的表几 MB）：压缩后传，局域网 / 远程访问时快很多
      // 类型检查时 hono 本体取面板那份、hono/compress 和 hono/streaming 取插件仓库自己的（子路径对不上 tsconfig 的 paths），
      // 两份的类型互不认；运行时都打包进插件，是同一份
      .use(compress() as unknown as MiddlewareHandler)
      // 表格目录里的文件（没开表格功能时是空列表）
      .get('/:id', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          if (!tablesOn(cfg)) return c.json({ dirs: [], missing: [], files: [] })
          return c.json(await listTables(dir, cfg, c.req.query('fresh') === '1', PAGE_RESCAN_MS, c.req.param('id')))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 项目设置里还没确认的表格配置：先按它找一遍，每个目录找到几个表格（不保存任何东西）
      .post('/:id/probe', async (c) => {
        try {
          const { dir: saved } = await projectOf(deps, c.req.param('id'))
          const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; tables?: unknown }
          const cfg = TablesConfig.parse(body.tables ?? {})
          // 设置里改了项目目录还没保存：按新填的找（目录不存在时退回已保存的）
          const want = typeof body.path === 'string' && body.path.trim() ? resolvePath(body.path) : saved
          const dir = await stat(want)
            .then((x) => (x.isDirectory() ? want : saved))
            .catch(() => saved)
          const { roots = [], files, truncated } = await listTables(dir, cfg)
          return c.json({ roots, files: files.length, sample: files.slice(0, 5).map((f) => f.path), truncated })
        } catch (e) {
          return fail(c, e)
        }
      })
      .get('/:id/file', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          return c.json(await openTable(dir, c.req.query('path') ?? '', cfg))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 每张表能不能在中间插删行列（xlsx 有公式、合并单元格、数据验证这些就不能）：页面插列删列前先问
      .get('/:id/shift-check', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const { full, rel } = safeRel(dir, c.req.query('path') ?? '', cfg)
          if (tableKind(rel) !== 'xlsx') return c.json({})
          return c.json(shiftReasons(await readFile(full)))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 面板文件弹窗问：这个文件（本机完整路径）归不归表格页；root 是弹窗读文件的根目录（独立分支时是 worktree）
      .get('/:id/claim', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          return c.json(claimTableFile(dir, cfg, c.req.query('path') ?? '', c.req.query('root')))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 页面登记要盯的文件（这个页面在这个项目里打开着的全部表）：外面改了经推送通知（watch.ts），不再轮询 /stat
      .post('/:id/watch', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const body = WatchBody.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('要盯的文件格式不对'))
          const list = body.data.files.flatMap((f) => {
            try {
              return [{ full: safeRel(dir, f.path, cfg).full, rel: f.path, mtime: f.mtime }]
            } catch {
              // 表格目录外的路径不盯
              return []
            }
          })
          return c.json(deps.watcher?.set(body.data.conn, c.req.param('id'), list) ?? { watching: 0 })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 打开着的文件现在的修改时间：连上推送时、自己保存前后对一下（外面改动平时靠 /watch 的推送）
      .get('/:id/stat', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const { full } = safeRel(dir, c.req.query('path') ?? '', cfg)
          const st = await stat(full).catch(() => null)
          return c.json(st ? { mtime: st.mtime.toISOString(), size: st.size } : { missing: true })
        } catch (e) {
          return fail(c, e)
        }
      })
      .get('/:id/search', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          if (!tablesOn(cfg)) return c.json({ hits: [], files: 0 })
          const { files } = await listTables(dir, cfg)
          const schema = await readSchema(schemaAt).catch(() => undefined)
          const flag = (k: string) => c.req.query(k) === '1'
          const opts = {
            q: c.req.query('q') ?? '',
            caseSensitive: flag('case'),
            whole: flag('whole'),
            regex: flag('regex'),
          }
          const limit = Math.min(5000, Math.max(1, Number(c.req.query('limit')) || MAX_HITS))
          return c.json(await searchTables(dir, files, opts, c.req.raw.signal, schema, limit))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 保存改动：原地改单元格（见 write.ts）
      .post('/:id/save', async (c) => {
        try {
          const { project, dir, cfg } = await projectOf(deps, c.req.param('id'))
          const body = TableSave.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('要保存的改动格式不对'))
          const saved = await saveTable(dir, project.id, cfg, body.data, { p4Edit: p4Edit(dir) })
          // 自己写的不算外面改的：watcher 记下新的修改时间，这次的文件事件不推给页面
          const full = safeRel(dir, body.data.path, cfg).full
          const st = await stat(full).catch(() => null)
          if (st) deps.watcher?.saw(full, st.mtime.toISOString())
          return c.json(saved)
        } catch (e) {
          return fail(c, e)
        }
      })
      // AI 分析表格风格：不带 path 是挑出来的几张表的清单；带 path 是这一张的表头 + 前几行（AI 一张一张读）
      // AI 分析表格风格的第一句话（原来走面板配置助手的 tables 类型，搬成插件后自己出）：样本 + 提示词 + 回复语言的规则
      .get('/:id/analyze-prompt', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          if (!tablesOn(cfg)) throw new HttpError(t('先在项目设置里设好表格目录'))
          const files = (await listTables(dir, cfg)).files
          const sample = await tableSample(dir, files)
          if (!sample.text.trim()) throw new HttpError(t('表格目录里还没有能读的表格'))
          // 多看一些表的表头固定取值；项目里存着上次的结果时带上，AI 在它的基础上补全
          const headerStats = await headerValues(dir, files)
          const saved = await readAnalysis(schemaAt)
          const previous = saved ? JSON.stringify(saved.draft) : ''
          return c.json({
            prompt: withPromptLangRules(buildTablesBody({ sample: sample.text, headerStats, previous }, [])),
          })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 一张表的「AI 识别表头」：这张表开头几行 + 项目现在的表头配置 + 面板核对的结论（shared/table-header-ai.ts）
      .get('/:id/header-prompt', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          const doc = await openTable(dir, c.req.query('path') ?? '', cfg)
          const name = c.req.query('sheet')
          const sheet = (name ? doc.sheets.find((x) => x.name === name) : doc.sheets[0]) ?? doc.sheets[0]
          if (!sheet) throw new HttpError(t('这个表格里没有工作表'))
          const schema = await readSchema(schemaAt)
          const prompt = buildHeaderPrompt({
            file: doc.path,
            sheet: sheet.name,
            rows: sheet.rows,
            schema,
            verdict: headerVerdict(schema, doc.path, sheet.name, sheet.rows),
            langWord: promptLangWord(),
          })
          return c.json({ prompt: withPromptLangRules(prompt) })
        } catch (e) {
          return fail(c, e)
        }
      })
      .get('/:id/sample', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          if (!tablesOn(cfg)) throw new HttpError(t('先在项目设置里设好表格目录'))
          const one = c.req.query('path')
          if (one) {
            const { rel, full } = safeRel(dir, one, cfg)
            return c.json({ text: await sampleOne(full, rel), files: 1 })
          }
          return c.json(await tableSample(dir, (await listTables(dir, cfg)).files))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 全项目检查：每个文件按结构查一遍
      .get('/:id/check', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          if (!tablesOn(cfg)) return c.json({ files: 0, sheets: [], failed: [] })
          const { files } = await listTables(dir, cfg)
          // all=1：导出检查结果，每张表列出全部（最多 10 万处）
          const first = c.req.query('all') === '1' ? 100_000 : 20
          return c.json(await checkTables(dir, files, await readSchema(schemaAt), c.req.raw.signal, first))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 版本记录：这个文件的历次提交
      .get('/:id/history', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const { cwd, rel } = vcsPath(dir, safeRel(dir, c.req.query('path') ?? '', cfg))
          return c.json(await tableHistory(cwd, rel))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 这个文件在版本管理里的状态：改没改、有没有冲突
      .get('/:id/vcs-status', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const { cwd, rel } = vcsPath(dir, safeRel(dir, c.req.query('path') ?? '', cfg))
          return c.json(await vcsStatus(cwd, rel))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 只提交这一个文件
      .post('/:id/vcs-submit', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const b = (await c.req.json()) as { path?: string; message?: string }
          if (cfg.readOnly) throw new HttpError(t('项目设置里把表格设成了只读'), 409)
          const { cwd, rel } = vcsPath(dir, safeRel(dir, String(b.path ?? ''), cfg))
          return c.json(await submitTable(cwd, rel, String(b.message ?? '').slice(0, 2000)))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 开始合并冲突：取共同祖先和对方的内容，工作区里的文件换成干净的「我这边」（换之前备份）
      .post('/:id/merge-start', async (c) => {
        try {
          const { project, dir, cfg } = await projectOf(deps, c.req.param('id'))
          if (cfg.readOnly) throw new HttpError(t('项目设置里把表格设成了只读'), 409)
          const b = (await c.req.json()) as { path?: string }
          const p = safeRel(dir, String(b.path ?? ''), cfg)
          const { cwd, rel } = vcsPath(dir, p)
          return c.json(await mergeSources(cwd, rel, () => backup(project.id, p.rel, p.full)))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 合并保存后标记冲突已解决
      .post('/:id/vcs-resolve', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const b = (await c.req.json()) as { path?: string }
          if (cfg.readOnly) throw new HttpError(t('项目设置里把表格设成了只读'), 409)
          const { cwd, rel } = vcsPath(dir, safeRel(dir, String(b.path ?? ''), cfg))
          return c.json(await markResolved(cwd, rel))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 一格的历史：哪几次提交改过它（按主键找同一行、按字段名找同一列）
      .get('/:id/cell-history', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          const q = c.req.query()
          const p = safeRel(dir, q.path ?? '', cfg)
          const { cwd, rel } = vcsPath(dir, p)
          const at = {
            sheet: q.sheet ?? '',
            field: q.field ?? '',
            keyField: q.keyField || undefined,
            key: q.key || undefined,
            row: Number(q.row) || 0,
          }
          if (!at.field) throw new HttpError(t('这一列没有字段名，看不了历史'))
          return c.json(await cellHistory(cwd, rel, await readSchema(schemaAt), p.rel, at, c.req.raw.signal))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 某一版的内容（解析好的工作表）
      .get('/:id/at', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const { cwd, rel } = vcsPath(dir, safeRel(dir, c.req.query('path') ?? '', cfg))
          return c.json({ sheets: await tableAt(cwd, rel, c.req.query('rev') ?? '') })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 把本地文件切换到某一版（整个文件换成那一版的内容），返回切换后的文件
      .post('/:id/checkout', async (c) => {
        try {
          const { project, dir, cfg } = await projectOf(deps, c.req.param('id'))
          const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; rev?: unknown }
          if (typeof body.path !== 'string' || typeof body.rev !== 'string') throw new HttpError(t('参数不对'))
          const p = safeRel(dir, body.path, cfg)
          const vcs = vcsPath(dir, p)
          return c.json(
            await checkoutTable(dir, project.id, cfg, { path: body.path, rev: body.rev }, vcs, {
              p4Edit: p4Edit(vcs.cwd),
            }),
          )
        } catch (e) {
          return fail(c, e)
        }
      })
      // 执行导表脚本：一行一个 JSON（ExportEvent）边跑边推；页面断开（停止）就停掉命令
      .post('/:id/export', async (c) => {
        let ctx: Awaited<ReturnType<typeof projectOf>>
        let body: { script: number; paths: string[] }
        try {
          ctx = await projectOf(deps, c.req.param('id'))
          const raw = (await c.req.json().catch(() => ({}))) as { script?: unknown; paths?: unknown }
          if (
            typeof raw.script !== 'number' ||
            !Array.isArray(raw.paths) ||
            raw.paths.some((x) => typeof x !== 'string')
          )
            throw new HttpError(t('参数不对'))
          body = { script: raw.script, paths: raw.paths as string[] }
          if (!ctx.cfg.exports[body.script]) throw new HttpError(t('找不到这个导表脚本，可能刚在项目设置里删了'), 404)
        } catch (e) {
          return fail(c, e)
        }
        // no-transform：别让上面的压缩把一行行的输出攒成一块再发
        c.header('Content-Type', 'application/x-ndjson; charset=utf-8')
        c.header('Cache-Control', 'no-cache, no-transform')
        c.header('X-Accel-Buffering', 'no')
        return stream(c as unknown as Parameters<typeof stream>[0], async (s) => {
          const ac = new AbortController()
          s.onAbort(() => ac.abort())
          const send = (e: ExportEvent) => s.write(JSON.stringify(e) + '\n').then(() => undefined)
          try {
            await runExport(ctx.dir, ctx.cfg, body, send, ac.signal)
          } catch (e) {
            await send({ type: 'end', index: -1, code: null, error: (e as Error).message })
            await send({ type: 'done', ok: false })
          }
        })
      })
      // 枚举值改名后替换所有表里的旧值：apply=false 只预览
      .post('/:id/enum-rename', async (c) => {
        try {
          const { project, dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          const body = (await c.req.json().catch(() => ({}))) as { renames?: unknown; apply?: unknown }
          const renames = Array.isArray(body.renames)
            ? body.renames.filter(
                (x): x is EnumRename =>
                  !!x && typeof x.enum === 'string' && typeof x.from === 'string' && typeof x.to === 'string',
              )
            : []
          const { files } = await listTables(dir, cfg)
          const schema = await readSchema(schemaAt)
          return c.json(
            await enumRename(
              { dir, projectId: project.id, cfg, files, schema },
              renames.slice(0, 200),
              body.apply === true,
              { p4Edit: p4Edit(dir) },
              c.req.raw.signal,
            ),
          )
        } catch (e) {
          return fail(c, e)
        }
      })
      // 跨表批量替换：apply=false 只预览（每个文件改几格、会不会被拒绝），apply=true 只写勾选的文件
      .post('/:id/replace', async (c) => {
        try {
          const { project, dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          const body = TableReplaceBody.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('替换的参数格式不对'))
          const { files } = await listTables(dir, cfg)
          const schema = await readSchema(schemaAt)
          return c.json(
            await replaceTables(
              { dir, projectId: project.id, cfg, files, schema },
              body.data,
              { p4Edit: p4Edit(dir) },
              c.req.raw.signal,
            ),
          )
        } catch (e) {
          return fail(c, e)
        }
      })
      // 跨项目对比：按相对路径配对两个项目的表格
      .get('/:id/compare', async (c) => {
        try {
          const left = await projectOf(deps, c.req.param('id'))
          const right = await projectOf(deps, c.req.query('other') ?? '')
          if (!tablesOn(left.cfg) || !tablesOn(right.cfg)) throw new HttpError(t('两个项目都要先设好表格目录'))
          return c.json(await compareProjects(left, right))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 在系统的文件管理器里显示（面板只监听本机，服务端的机器就是用户的电脑）
      .post('/:id/reveal', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const b = (await c.req.json()) as { path?: string }
          const p = safeRel(dir, String(b.path ?? ''), cfg)
          const info = await stat(p.full).catch(() => null)
          if (!info) throw new HttpError(t('文件不存在，可能已删除或路径写错：{path}', { path: p.rel }), 404)
          await revealItem(p.full)
          return c.json({ ok: true })
        } catch (e) {
          return fail(c, e)
        }
      })
      // AI 提的改动（table.propose 存进来，表格页取出来给用户看、放进表格后丢掉）
      .get('/:id/proposal', async (c) => {
        try {
          const { project, dir, cfg } = await projectOf(deps, c.req.param('id'))
          const p = safeRel(dir, c.req.query('path') ?? '', cfg)
          return c.json({ proposal: getProposal(project.id, p.rel) })
        } catch (e) {
          return fail(c, e)
        }
      })
      .post('/:id/proposal', async (c) => {
        try {
          const { project, dir, cfg } = await projectOf(deps, c.req.param('id'))
          const b = (await c.req.json()) as Record<string, unknown>
          const p = safeRel(dir, String(b.path ?? ''), cfg)
          const edit = SheetEdit.parse(b.edit)
          const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)
          const cols = z
            .array(ColumnChange)
            .max(200)
            .safeParse(b.columns ?? [])
          return c.json(
            putProposal(project.id, {
              path: p.rel,
              sheet: edit.name,
              mtime: String(b.mtime ?? ''),
              edit,
              note: String(b.note ?? '').slice(0, 2000),
              cells: num(b.cells),
              added: num(b.added),
              removed: num(b.removed),
              ...(cols.success && cols.data.length ? { columns: cols.data } : {}),
            }),
          )
        } catch (e) {
          return fail(c, e)
        }
      })
      .delete('/:id/proposal', async (c) => {
        try {
          const { project, dir, cfg } = await projectOf(deps, c.req.param('id'))
          const p = safeRel(dir, c.req.query('path') ?? '', cfg)
          dropProposal(project.id, p.rel, c.req.query('pid') || undefined)
          return c.json({ ok: true })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 跨项目批量同步：apply=false 只预览
      .post('/:id/sync', async (c) => {
        try {
          const l = await projectOf(deps, c.req.param('id'))
          const b = (await c.req.json()) as SyncBody & { other?: string }
          const r = await projectOf(deps, String(b.other ?? ''))
          if (!tablesOn(l.cfg) || !tablesOn(r.cfg)) throw new HttpError(t('两个项目都要先设好表格目录'))
          const body: SyncBody = {
            items: Array.isArray(b.items) ? b.items.slice(0, MAX_SYNC) : [],
            mode: b.mode === 'column' ? 'column' : 'file',
            field: typeof b.field === 'string' ? b.field.slice(0, 200) : undefined,
            apply: b.apply === true,
          }
          const side = async (x: typeof l) => ({
            projectId: x.project.id,
            dir: x.dir,
            cfg: x.cfg,
            schema: await readSchema(x.schemaAt),
          })
          return c.json({
            results: await syncTables(await side(l), await side(r), body, { p4Edit: p4Edit(r.dir) }),
          })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 新建表格：按项目表头配置拼好的表头行写成新文件（见 create.ts）
      .post('/:id/create', async (c) => {
        try {
          const { dir, cfg } = await projectOf(deps, c.req.param('id'))
          const body = TableCreate.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('新建表格的内容格式不对'))
          return c.json(await createTable(dir, cfg, body.data))
        } catch (e) {
          return fail(c, e)
        }
      })
      // 存进项目的 AI 分析结果（analysis.json）：别的分支、别的同事直接应用，不用重新分析
      .get('/:id/analysis', async (c) => {
        try {
          const { schemaAt } = await projectOf(deps, c.req.param('id'))
          return c.json({ saved: await readAnalysis(schemaAt) })
        } catch (e) {
          return fail(c, e)
        }
      })
      .put('/:id/analysis', async (c) => {
        try {
          const { schemaAt } = await projectOf(deps, c.req.param('id'))
          const body = SavedAnalysis.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('分析结果格式不对'))
          return c.json({ saved: await writeAnalysis(schemaAt, body.data) })
        } catch (e) {
          return fail(c, e)
        }
      })
      .get('/:id/schema', async (c) => {
        try {
          const { schemaAt } = await projectOf(deps, c.req.param('id'))
          return c.json(await readSchema(schemaAt))
        } catch (e) {
          return fail(c, e)
        }
      })
      .put('/:id/schema', async (c) => {
        try {
          const id = c.req.param('id')
          const { schemaAt } = await projectOf(deps, id)
          const body = TableSchema.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('表格结构格式不对'))
          const saved = await writeSchema(schemaAt, body.data)
          // 扫描规则可能改了「盯着改动」：重新算要盯的目录（不等它，失败只影响后台刷新）
          void deps.scanWatch?.sync(id).catch(() => undefined)
          return c.json(saved)
        } catch (e) {
          return fail(c, e)
        }
      })
      // 枚举扫描：手动按规则 id 扫，或「打开时」自动刷新（只扫源文件变了的）；返回扫了的几条和变化
      .post('/:id/enum-scan', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          const body = ScanBody.safeParse(await c.req.json().catch(() => ({})))
          if (!body.success) throw new HttpError(t('扫描请求格式不对'))
          const schema = await readSchema(schemaAt)
          return c.json({ runs: await runScans({ dir, cfg, schemaAt, schema }, body.data) })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 每条规则上次扫的情况（时间、出错、提醒、扫出几个枚举），设置里规则那行显示
      .get('/:id/enum-scan', async (c) => {
        try {
          const { schemaAt } = await projectOf(deps, c.req.param('id'))
          const all = await readScanResults(schemaAt)
          return c.json(
            Object.fromEntries(
              Object.entries(all).map(([k, r]) => [
                k,
                { at: r.at, error: r.error, warnings: r.warnings, enums: Object.keys(r.enums).length },
              ]),
            ),
          )
        } catch (e) {
          return fail(c, e)
        }
      })
      // AI 总结扫描规则的第一句话（按面板的回复语言拼好）
      .post('/:id/enum-scan/prompt', async (c) => {
        try {
          await projectOf(deps, c.req.param('id'))
          const body = ScanExampleBody.safeParse(await c.req.json().catch(() => null))
          if (!body.success || !body.data.file.trim()) throw new HttpError(t('先填示例文件'))
          return c.json({ prompt: withPromptLangRules(buildEnumScanPrompt(body.data)) })
        } catch (e) {
          return fail(c, e)
        }
      })
      // 试跑一条（可能还没保存的）规则：只读，不写结果
      .post('/:id/enum-scan/try', async (c) => {
        try {
          const { dir, cfg, schemaAt } = await projectOf(deps, c.req.param('id'))
          const body = EnumScan.safeParse(await c.req.json().catch(() => null))
          if (!body.success) throw new HttpError(t('扫描规则格式不对'))
          const schema = await readSchema(schemaAt)
          const prev = (await readScanResults(schemaAt))[body.data.id]
          const { result: _, ...run } = await scanOnce({ dir, cfg, schemaAt, schema }, body.data, prev)
          return c.json(run)
        } catch (e) {
          return fail(c, e)
        }
      })
  )
}

const ScanExampleBody = z.object({
  file: z.string().max(600),
  sheet: z.string().max(200).optional(),
  enumName: z.string().max(200).optional(),
  note: z.string().max(2000).optional(),
  current: EnumScan.optional(),
  problems: z.array(z.string().max(500)).max(20).optional(),
})

const ScanBody = z.object({
  ids: z.array(z.string().max(60)).max(50).optional(),
  auto: z.boolean().optional(),
  file: z.string().max(600).optional(),
})
