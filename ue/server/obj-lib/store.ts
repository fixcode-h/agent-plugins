import { existsSync } from 'node:fs'
import path from 'node:path'
import { emptyObjLib, OBJ_LIB_VERSION, ObjLib, parseObjLib, type ObjLib as Lib } from '../../shared/obj-lib/schema.ts'
import { docsRoot } from '../doc-root.ts'
import type { UeProject } from '../types.ts'
import { writeDocJson } from '../doc-files/write.ts'
import { badVersion, c, readJson, shaped } from '../util.ts'

type P = Pick<UeProject, 'id' | 'root' | 'gmStore'>

/** 对象库的位置：跟着 gm.json 走（同一个目录；项目设置选「只在本机」时也一起放插件数据目录） */
export const objLibFile = (p: P) =>
  p.gmStore === 'local'
    ? path.join(c().dataDir, 'gm', `${encodeURIComponent(p.id)}.objects.json`)
    : path.join(docsRoot(p), 'AgentPanel', 'UE', 'objects.json')

/**
 * 读对象库。还没有 objects.json、gm.json 里有对象列表时（0.53.0 以前存的）一次性搬过来：写 objects.json，
 * 再把 gm.json 里的 objects / objFolders 删掉（照项目规则写一次性迁移，不在读时两边兼容）。gmRaw 是调用方刚读的 gm.json 原文
 */
export async function readObjLib(p: P, gmFile: string, gmRaw?: unknown): Promise<Lib> {
  const file = objLibFile(p)
  if (existsSync(file)) {
    const cur = await readJson<unknown>(file, null)
    const lib = shaped(file, () => parseObjLib(cur))
    if (!lib) throw badVersion(file, (cur as { version?: unknown }).version)
    return lib
  }
  const raw = (gmRaw === undefined ? await readJson<unknown>(gmFile, null) : gmRaw) as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object' || !('objects' in raw || 'objFolders' in raw)) return emptyObjLib()
  const lib = shaped(gmFile, () =>
    ObjLib.parse({ version: OBJ_LIB_VERSION, objects: raw.objects ?? [], objFolders: raw.objFolders ?? [] }),
  )
  await writeDocJson(file, lib)
  const { objects: _o, objFolders: _f, ...rest } = raw
  await writeDocJson(gmFile, rest)
  c().log?.info('UE：对象列表从 gm.json 搬到 objects.json', { project: p.id, file, objects: lib.objects.length })
  return lib
}

/**
 * 写对象库：和现在的一样就不写（GM 页整份存 gm.json 时也会带上对象列表，没改就别动文件、免得版本管理里多一笔）。
 * 现有的读不通就抛错不写：坏文件（合并冲突）里还有别人存的对象；还没拆出来、gm.json 又坏了的时候也一样，
 * 先写一份新的 objects.json，gm.json 里那份对象列表以后就再也不读了
 */
export async function writeObjLib(p: P, gmFile: string, data: Pick<Lib, 'objects' | 'objFolders'>) {
  const next = ObjLib.parse({ version: OBJ_LIB_VERSION, ...data })
  const cur = await readObjLib(p, gmFile)
  if (JSON.stringify(cur) !== JSON.stringify(next)) await writeDocJson(objLibFile(p), next)
  return next
}
